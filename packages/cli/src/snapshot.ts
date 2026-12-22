import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { requireStore, type Config, type SystemConfig } from './config.js'
import { NOT_FOUND } from './exec.js'
import { customInventory, gitReposInventory, INVENTORIES, Unavailable, type Context, type Inventory } from './inventories.js'
import { expandHome, linuxStorePath, windowsStorePath } from './paths.js'
import { PROVISIONING, puppetSnapshot } from './puppet.js'
import { redact } from './redact.js'
import { git, requireRepository } from './store.js'
import type { Host, System } from './system.js'

export interface Logger {
  info: (message: string) => void
  warn: (message: string) => void
}

export interface Entry {
  // holds the relative path under the system folder (files/... or inventories/...)
  path: string
  content: string
}

export interface SnapshotOptions {
  dryRun?: boolean
  push?: boolean
  secretScan?: boolean
}

export interface SnapshotResult {
  commit?: string
  entries: Map<System, Entry[]>
}

export function configuredSystems(config: Config, host: Host): System[] {
  return host.systems.filter((system) => config[system.kind] !== undefined)
}

export async function snapshot(config: Config, host: Host, log: Logger, options: SnapshotOptions = {}): Promise<SnapshotResult> {
  const store = requireStore(config)
  const repository = await requireRepository(host.run, store)
  const systems = configuredSystems(config, host)
  if (systems.length === 0) throw new Error(`the configuration has no section for ${host.systems.map((system) => system.kind).join(' or ')}`)
  // collects the systems at the same time, because most of a snapshot is the wait for commands that do not depend on each other
  const entries = new Map(
    await Promise.all(systems.map(async (system): Promise<[System, Entry[]]> => [system, await collectSystem(system, config[system.kind] as SystemConfig, config, host, log)])),
  )
  if (options.dryRun) return { entries }

  for (const [system, systemEntries] of entries) {
    const folder = join(store, host.machine, system.id)
    await clearSystem(folder)
    for (const entry of systemEntries) {
      const target = join(folder, entry.path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, entry.content.endsWith('\n') || entry.content === '' ? entry.content : `${entry.content}\n`)
    }
  }

  // stages and commits only this machine's folder so unrelated store changes stay untouched
  await git(host.run, store, ['add', '--all', '--', host.machine])
  const staged = await host.run('git', ['-C', store, 'diff', '--cached', '--quiet', '--', host.machine])
  if (staged.code === 0) return { entries }
  if (options.secretScan !== false) await scanSecrets(repository, store, host, log)
  const message = `${host.machine}: snapshot of ${systems.map((system) => system.id).join(', ')}, ${timestamp(new Date())}`
  await git(host.run, store, ['commit', '--quiet', '--message', message, '--', host.machine])
  const commit = (await git(host.run, store, ['rev-parse', '--short', 'HEAD'])).trim()
  if (options.push) await git(host.run, store, ['push', '--quiet'])
  return { commit, entries }
}

// writes the folder from scratch, so that a file left out of the configuration leaves the snapshot too, and keeps the data of provisioning, which the system does not hold
async function clearSystem(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) if (name !== PROVISIONING) await rm(join(folder, name), { recursive: true, force: true })
}

async function scanSecrets(repository: string, store: string, host: Host, log: Logger): Promise<void> {
  const result = await host.run('gitleaks', ['git', '--staged', '--no-banner', '--redact', '--report-format', 'json', '--report-path', '-', repository])
  if (result.code === NOT_FOUND) {
    log.warn('gitleaks is not installed, the snapshot is committed without a secret scan')
    return
  }
  if (result.code === 0) return
  await git(host.run, store, ['reset', '--quiet', '--', host.machine])
  const found = findings(result.stdout)
  if (found.length === 0) throw new Error(`the secret scan of gitleaks failed, nothing was committed.\n${(result.stdout + result.stderr).trim()}`)
  throw new Error(
    [
      'gitleaks found a secret in the snapshot, nothing was committed:',
      ...found.map((line) => `  ${line}`),
      'A redact key in the configuration masks it, or the file or the inventory comes out of the configuration.',
    ].join('\n'),
  )
}

// gives the place and the rule of each finding, and nothing when gitleaks fails before its report, because it exits with 1 in both cases
function findings(report: string): string[] {
  try {
    const found = JSON.parse(report) as { File: string; StartLine: number; RuleID: string }[]
    return found.map(({ File, StartLine, RuleID }) => `${File}:${StartLine}, ${RuleID}`)
  } catch {
    return []
  }
}

async function collectSystem(system: System, systemConfig: SystemConfig, config: Config, host: Host, log: Logger): Promise<Entry[]> {
  const warn = (message: string) => log.warn(`${system.id}: ${message}`)
  const parts = await Promise.all([
    collectFiles(system, systemConfig, config, host, log, warn),
    collectInventories(system, systemConfig, config, host, log, warn),
    collectPuppet(system, host, warn),
  ])
  return parts.flat()
}

// saves the state of Puppet next to the inventories, because a snapshot is the state of the system
async function collectPuppet(system: System, host: Host, warn: (message: string) => void): Promise<Entry[]> {
  try {
    const { run, facts } = await puppetSnapshot(host, system)
    return [...(run ? [{ path: 'inventories/puppet-last-run.json', content: run }] : []), ...(facts ? [{ path: 'inventories/puppet-facts.json', content: facts }] : [])]
  } catch (error) {
    warn(`puppet: ${describe(error)}`)
    return []
  }
}

async function collectFiles(system: System, systemConfig: SystemConfig, config: Config, host: Host, log: Logger, warn: (message: string) => void): Promise<Entry[]> {
  const entries: Entry[] = []
  for (const file of systemConfig.files) {
    try {
      for (const found of await resolveFile(system, file, host)) {
        const content = await readText(found.source)
        if (content === undefined) {
          warn(`${found.display} is binary, it is left out`)
          continue
        }
        const redacted = redact(content, config.redact)
        if (redacted.count > 0) log.info(`${system.id}: ${found.display}, ${redacted.count} line(s) redacted`)
        entries.push({ path: `files/${found.storePath}`, content: redacted.text })
      }
    } catch (error) {
      warn(`${file}: ${describe(error)}`)
    }
  }
  return entries
}

async function collectInventories(system: System, systemConfig: SystemConfig, config: Config, host: Host, log: Logger, warn: (message: string) => void): Promise<Entry[]> {
  const inventories: Inventory[] = systemConfig.inventories.map((entry) =>
    typeof entry === 'string'
      ? (INVENTORIES[system.kind].find((inventory) => inventory.name === entry) as Inventory)
      : customInventory(system.kind, entry.name, entry.command),
  )
  if (systemConfig.repos.length > 0) inventories.push(gitReposInventory(system.kind))
  const context: Context = { run: host.run, home: host.home, windows: host.windows, repos: systemConfig.repos, warn }
  const collect = async (inventory: Inventory): Promise<Entry[]> => {
    try {
      const content = redact((await inventory.collect(context)).replaceAll('\r', ''), config.redact).text
      return [{ path: `inventories/${inventory.file}`, content }]
    } catch (error) {
      if (error instanceof Unavailable) log.info(`${system.id}: ${inventory.name} skipped, ${error.message}`)
      else warn(`${inventory.name}: ${describe(error)}`)
      return []
    }
  }
  return (await Promise.all(inventories.map(collect))).flat()
}

interface FoundFile {
  source: string
  display: string
  storePath: string
}

async function resolveFile(system: System, file: string, host: Host): Promise<FoundFile[]> {
  if (system.kind === 'linux') {
    const source = expandHome(file, host.home)
    return (await walk(source)).map((path) => ({ source: path, display: path, storePath: linuxStorePath(path, host.home) }))
  }
  if (!host.windows) throw new Error('Windows is not reachable from this system')
  const windowsPath = await host.windows.expand(file)
  const root = await host.windows.linuxPath(windowsPath)
  return (await walk(root)).map((path) => {
    const display = windowsPath + path.slice(root.length).replaceAll('/', '\\')
    return { source: path, display, storePath: windowsStorePath(display) }
  })
}

const UNREADABLE: Record<string, string> = { ENOENT: 'does not exist', EACCES: 'is not readable by this user' }

// walks configured directories recursively because a folder entry represents every file under it
async function walk(path: string): Promise<string[]> {
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    throw new Error(UNREADABLE[error.code ?? ''] ?? error.message)
  })
  if (!info.isDirectory()) return [path]
  const files: string[] = []
  for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory() || entry.isFile()) files.push(...(await walk(join(path, entry.name))))
  }
  return files
}

async function readText(path: string): Promise<string | undefined> {
  const buffer = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'EACCES' ? `${path} is not readable by this user` : error.message)
  })
  return buffer.includes(0) ? undefined : buffer.toString('utf8')
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// formats local snapshot date and minute so commit subjects distinguish snapshots in git log
export function timestamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}
