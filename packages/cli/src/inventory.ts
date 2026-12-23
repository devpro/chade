import { lstat, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  copiesOf,
  dependencyOutdated,
  findRepositories,
  isNewer,
  profilesDiffer,
  repositoryPath,
  toolDrift,
  toolOutdated,
  toolProposal,
  toolRefused,
  trackedFiles,
  updatesOf,
  type Dependency,
  type InstalledTool,
  type Inventory,
  type Problem,
  type Provisioning,
  type ProvisioningRun,
  type Root,
  type Scan,
} from '@chade/daemon'
import type { Config } from './config.js'
import { markRemovals } from './copies.js'
import { environmentOf, linuxTools, windowsManaged, windowsTools, type Environment, type ExtraTools, type ToolResult } from './installed.js'
import { accepts, dependenciesOf, npmRegistries, usesNugetOrg, type Declared, type ReadText } from './manifests.js'
import { expandHome } from './paths.js'
import { newestTag, parseImage, Registries, VERSION, type Fetch, type ImageReference } from './registries.js'
import { repositoryRoots } from './roots.js'
import { markManaged, MODULE_REPOSITORY, readPuppet, releaseLines, runLines } from './puppet.js'
import { pool } from './scan.js'
import type { Host, System } from './system.js'

export interface InventoryOptions {
  scan?: Scan
  fetch?: Fetch
  environment?: Environment
  now?: number
  log?: (line: string) => void
}

// caps manifest size at 20 MB to skip generated blobs while still covering large lock files
const MAX_FILE = 20 * 1024 * 1024
// limits concurrent registry lookups because npm spawns a child process per query
const CONCURRENCY = 6

export function inventoryFile(configFile: string): string {
  return join(dirname(configFile), 'inventory.json')
}

export async function readInventory(file: string): Promise<Inventory | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Inventory
  } catch {
    return undefined
  }
}

export async function saveInventory(file: string, value: Inventory): Promise<void> {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`)
}

interface Job {
  root: Root
  path: string
  name: string
  declared: Declared
}

// reads regular files only so symlinks inside a repository cannot escape to external files
export function reader(folder: string): ReadText {
  return async (file) => {
    const path = join(folder, file)
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isFile() || info.size > MAX_FILE) return undefined
    return readFile(path, 'utf8').catch(() => undefined)
  }
}

const trimmed = (address: string): string => address.replace(/\/$/, '')

// refuses querying npm packages whose repository .npmrc sets a registry absent from user settings, keeping private names local
async function npmRefused(tracked: string[], read: ReadText, registries: Registries): Promise<(name: string) => boolean> {
  const other = new Set<string>()
  for (const file of tracked.filter((one) => /(?:^|\/)\.npmrc$/.test(one))) {
    for (const [key, address] of npmRegistries((await read(file)) ?? '')) {
      const own = await registries.npmSetting(key)
      if (own === undefined || trimmed(own) !== trimmed(address)) other.add(key)
    }
  }
  return (name) => other.has(name.startsWith('@') ? `${name.split('/')[0]}:registry` : 'registry')
}

// collects queryable dependency lookup jobs for one repository
async function repositoryJobs(root: Root, relative: string[], host: Host, registries: Registries, problems: Problem[]): Promise<Job[]> {
  const path = repositoryPath(root, relative)
  const name = relative.length > 0 ? relative.join('/') : path
  const tracked = await trackedFiles(root, relative, host.run)
  if (!tracked) {
    problems.push({ system: root.system, subject: path, reason: 'git cannot list the files' })
    return []
  }
  const read = reader(join(root.folder, ...relative))
  const declared = await dependenciesOf(tracked, read)
  const refused = await npmRefused(tracked, read, registries)
  const configs = await Promise.all(tracked.filter((file) => /(?:^|\/)nuget\.config$/i.test(file)).map(read))
  const nugetOrg = configs.every((text) => text === undefined || usesNugetOrg(text))
  const kept = declared.filter((one) => (one.kind === 'npm' ? !refused(one.name) : one.kind !== 'nuget' || nugetOrg))
  if (kept.length < declared.length) {
    problems.push({ system: root.system, subject: path, reason: `${declared.length - kept.length} package(s) not read, as the repository has a registry of its own that the settings of the user do not have` })
  }
  return kept.map((one) => ({ root, path, name, declared: one }))
}

// reads local Docker RepoDigests for an image, returning undefined when absent locally
async function localDigests(host: Host, reference: string): Promise<string[] | undefined> {
  const result = await host.run('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', reference], { timeoutMs: 30_000 })
  if (result.code !== 0) return undefined
  const digests = JSON.parse(result.stdout) as string[] | null
  return (digests ?? []).map((one) => one.split('@')[1])
}

const withTag = (image: ImageReference, tag: string): string => `${image.name}:${tag}`

async function readImage(job: Job, host: Host, registries: Registries, dependency: Dependency): Promise<boolean> {
  const image = parseImage(job.declared.name)
  if (!image) return false
  Object.assign(dependency, { name: image.name, current: image.tag })
  const tags = await registries.imageTags(image)
  const newer = newestTag(image.tag, tags)
  if (newer) {
    Object.assign(dependency, { latest: newer, replace: withTag(image, newer) })
    return true
  }
  dependency.latest = image.tag
  // compares registry digest against the local image when unpinned to catch rebuilt tags carrying security fixes
  const held = image.digest ? [image.digest] : await localDigests(host, job.declared.name)
  if (!held || held.length === 0) return true
  const digest = await registries.imageDigest(image)
  if (digest === undefined || held.includes(digest)) return true
  dependency.rebuilt = true
  if (image.digest) dependency.replace = `${withTag(image, image.tag)}@${digest}`
  else dependency.command = `docker pull ${withTag(image, image.tag)}`
  return true
}

async function readPackage(job: Job, registries: Registries, dependency: Dependency): Promise<void> {
  const { kind, name, range, current, command, replace } = job.declared
  const ask = { npm: () => registries.npm(name), nuget: () => registries.nuget(name), terraform: () => registries.terraform(name) }
  if (kind === 'image') return
  const latest = await ask[kind]()
  if (!VERSION.test(latest.version)) throw new Error('the registry gave no version')
  // skips reporting an update when no lock file exists and the declared range already accepts the newest version
  if (!isNewer(latest.version, current) || (range !== undefined && accepts(range, latest.version))) {
    dependency.latest = current
    return
  }
  Object.assign(dependency, { latest: latest.version, url: latest.url, ...(latest.date ? { date: latest.date } : {}) })
  const line = command?.(latest.version)
  const text = replace?.(latest.version)
  if (line !== undefined) dependency.command = line
  if (text !== undefined) dependency.replace = text
}

// maps dependency kinds to the ecosystem names used by security scanners
const ECOSYSTEMS: Partial<Record<Dependency['kind'], string>> = { npm: 'npm', nuget: 'nuget' }

// counts vulnerabilities from the last scan in this repository fixed by the newest version
function fixesOf(dependency: Dependency, scan: Scan | undefined): number {
  const ecosystem = ECOSYSTEMS[dependency.kind]
  const { latest } = dependency
  if (!scan || !ecosystem || latest === undefined || latest === dependency.current) return 0
  const inside = (path: string): boolean => path.startsWith(`${dependency.repository}/`) || path.startsWith(`${dependency.repository}\\`)
  const findings = scan.places.filter((place) => place.system === dependency.system && place.kind === 'repository' && inside(place.path)).flatMap((place) => place.findings)
  const fixed = findings.filter(
    (finding) =>
      finding.ecosystem.toLowerCase() === ecosystem &&
      finding.package.toLowerCase() === dependency.name.toLowerCase() &&
      finding.version === dependency.current &&
      !finding.malicious &&
      finding.fixed !== undefined &&
      !isNewer(finding.fixed, latest),
  )
  return new Set(fixed.map((finding) => finding.ids[0])).size
}

async function readDependency(job: Job, host: Host, registries: Registries, scan: Scan | undefined): Promise<{ dependency?: Dependency; problem?: Problem }> {
  const { root, path, name, declared } = job
  const dependency: Dependency = { system: root.system, repository: path, repositoryName: name, file: declared.file, kind: declared.kind, name: declared.name, current: declared.current }
  try {
    if (declared.kind === 'image') {
      if (!(await readImage(job, host, registries, dependency))) return {}
    } else await readPackage(job, registries, dependency)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { dependency, problem: { system: root.system, subject: `${declared.name} in ${path}`, reason } }
  }
  const fixes = fixesOf(dependency, scan)
  if (fixes > 0) dependency.fixes = fixes
  return { dependency }
}

async function readLinux(host: Host, system: System, environment: Environment, provisioning: Provisioning | undefined, extra: ExtraTools, registries: Registries): Promise<ToolResult> {
  // reads the folder of the module too, because its data can move it out of the usual folders
  const direct = provisioning?.bin && !environment.direct.includes(provisioning.bin) ? [...environment.direct, provisioning.bin] : environment.direct
  const found = await linuxTools(host, system, { ...environment, direct }, extra, registries)
  await markRemovals(host, found.tools)
  return found
}

async function readTools(config: Config | undefined, host: Host, options: InventoryOptions, registries: Registries, result: Inventory): Promise<void> {
  const extra: ExtraTools = Object.fromEntries((config?.inventory?.tools ?? []).map((tool) => [tool.name, { github: tool.github }]))
  for (const system of host.systems) {
    options.log?.(`${system.id}: reading the tools`)
    const newest = async () => (await registries.github(MODULE_REPOSITORY)).version
    // reads the data of provisioning from the store, so that a configuration without one finds no engine
    const provisioning = config?.store ? await readPuppet(host, system, config.store, config.provisioning?.[system.kind]?.profiles, newest).catch(() => undefined) : undefined
    const environment = options.environment ?? environmentOf(host.home, process.env)
    const found = system.kind === 'linux' ? await readLinux(host, system, environment, provisioning, extra, registries) : await windowsTools(host, system)
    if (provisioning) {
      if (system.kind === 'windows') found.tools.push(...(await windowsManaged(host, system, provisioning, extra, registries)))
      markManaged(found.tools, provisioning)
      result.provisioning = [...(result.provisioning ?? []), provisioning]
    }
    result.tools.push(...found.tools)
    result.problems.push(...found.problems)
    result.held = [...(result.held ?? []), ...found.held]
    if (found.apt) result.apt.push(found.apt)
  }
}

// collects dependency lookup jobs across all configured repositories not skipped
async function allJobs(config: Config, host: Host, registries: Registries, problems: Problem[]): Promise<Job[]> {
  const skipped = (config.inventory?.skip ?? []).map((path) => trimmed(expandHome(path, host.home)))
  const isSkipped = (path: string, separator: string): boolean => skipped.some((one) => path === one || path.startsWith(one + separator))
  const jobs: Job[] = []
  for (const root of await repositoryRoots(config, host)) {
    for (const relative of await findRepositories(root.folder)) {
      if (!isSkipped(repositoryPath(root, relative), root.separator)) jobs.push(...(await repositoryJobs(root, relative, host, registries, problems)))
    }
  }
  return jobs
}

export async function inventory(config: Config | undefined, host: Host, options: InventoryOptions = {}): Promise<Inventory> {
  const registries = new Registries(host, options.fetch)
  const result: Inventory = { machine: host.machine, date: new Date(options.now ?? Date.now()).toISOString(), tools: [], dependencies: [], apt: [], problems: [] }
  await readTools(config, host, options, registries, result)
  const jobs = config ? await allJobs(config, host, registries, result.problems) : []
  options.log?.(`asking the registries for ${jobs.length} dependencies`)
  let asked = 0
  const read = new Array<Awaited<ReturnType<typeof readDependency>>>(jobs.length)
  await pool([...jobs.entries()], CONCURRENCY, async ([index, job]) => {
    read[index] = await readDependency(job, host, registries, options.scan)
    asked++
    if (asked % 100 === 0) options.log?.(`${asked} of ${jobs.length} dependencies`)
  })
  result.dependencies.push(...read.flatMap(({ dependency }) => dependency ?? []))
  result.problems.push(...read.flatMap(({ problem }) => problem ?? []))
  // fails when every registry lookup failed so the previously saved inventory stays intact offline
  if (jobs.length > 0 && result.dependencies.every((dependency) => dependency.latest === undefined)) throw new Error(`no registry answered: ${result.problems.at(-1)?.reason ?? 'no version was given'}`)
  return result
}

const ENGINES = { puppet: 'Puppet' }

function runLine(run: ProvisioningRun | undefined): string {
  if (!run) return 'no run yet'
  const mode = run.noop ? 'dry run' : 'run'
  return `last ${mode} ${run.date}, ${run.status}, ${run.changed} changed, ${run.failed} failed`
}

// tells which copy runs and where it keeps its files, because a gem of the user, a package and a run as root each use other folders
function installLines(one: Provisioning): string[] {
  const { install } = one
  if (!install) return []
  const lines = [`  command: ${install.command}, version ${install.version}`, `  module: ${install.module}`, `  last run: ${install.report}`]
  // tells how to type puppet in a terminal, because a terminal of the user does not find it
  if (install.command !== 'puppet') lines.push(`  the PATH does not have puppet: add ${install.command.replace(/[\\/][^\\/]+$/, '')} to the PATH, as docs/provisioning.md says in Install`)
  return lines
}

function versionLines(tool: InstalledTool): string[] {
  const lines: string[] = []
  const known = tool.managed?.known
  const proposal = toolProposal(tool)
  if (proposal) lines.push(`  ${tool.name} ${proposal} is ${known ? 'the newest version that the module knows' : 'released'}: chade provision writes it into the data`)
  // explains a newer release that the module does not know yet, because chade provision cannot write it
  else if (known && toolOutdated(tool)) lines.push(`  ${tool.name} ${tool.latest} is released, the module knows ${known.join(', ') || 'no version for this system'}: a newer release of the module brings it`)
  if (toolRefused(tool)) lines.push(`  ${tool.name} ${tool.managed?.desired} has no sha256 in the module, and Puppet refuses it: the module knows ${known?.join(', ') || 'no version for this system'}`)
  return lines
}

function engineLines(one: Provisioning, tools: InstalledTool[]): string[] {
  const managed = tools.filter((tool) => tool.system === one.system && tool.managed)
  const lines = ['', `${ENGINES[one.engine]} on ${one.system}: module ${one.module ?? 'without a version'}, ${runLine(one.run)}`]
  lines.push(...installLines(one), `  data: ${one.data}`, ...releaseLines(one.release).map((line) => `  ${line}`))
  for (const tool of managed.filter(toolDrift)) lines.push(`  ${tool.name} is ${tool.version ?? 'of an unknown version'}, the data asks for ${tool.managed?.desired}`)
  for (const tool of managed) lines.push(...versionLines(tool))
  const profiles = profilesDiffer(one)
  if (profiles) lines.push(`  the configuration asks for the profiles ${one.wanted?.join(', ')}, the data gives ${one.profiles.join(', ') || 'none'}: chade provision writes them into the data`)
  if (one.unread) lines.push(`  ${ENGINES[one.engine]} does not read the data, as hiera.yaml is missing beside it: chade provision writes it`)
  if (profiles || one.unread || managed.some((tool) => toolDrift(tool) || toolProposal(tool))) lines.push(...runLines(one.commands).map((line) => `  ${line}`))
  if (one.istarci?.notes.length === 0) lines.push(`  IstarCI: no warning on ${one.istarci.config}`)
  for (const note of one.istarci?.notes ?? []) lines.push(`  IstarCI ${note.level}: ${note.text}`)
  return lines
}

function sourceOf(tool: InstalledTool): string {
  return tool.managed ? `managed by ${ENGINES[tool.managed.engine]}, the data asks for ${tool.managed.desired}` : tool.source
}

function heldLines(value: Inventory): string[] {
  const held = value.held ?? []
  if (held.length === 0) return []
  const lines = ['', `On hold: ${held.length}, left out of the upgrades`]
  for (const one of held) {
    const version = one.version ? ` ${one.version}` : ''
    const latest = one.latest ? `, ${one.latest} is available` : ''
    lines.push(`  ${one.name}${version}${latest} (${one.manager}, ${one.system}): ${one.command}`)
  }
  return lines
}

function copyLines(value: Inventory): string[] {
  const copies = copiesOf(value.tools)
  if (copies.length === 0) return []
  const lines = ['', `Tools with several copies: ${copies.length}, keep one copy of each`]
  for (const { system, name, tools } of copies) {
    lines.push(`  ${name} on ${system}`)
    for (const tool of tools) {
      const copy = [tool.version ?? 'unknown version', tool.path, ...(tool.shadowed ? [] : ['runs'])].join(', ')
      const removal = tool.remove ?? tool.kept
      lines.push(removal ? `    ${copy}: ${removal}` : `    ${copy}`)
    }
  }
  return lines
}

export function renderInventory(value: Inventory): string {
  const lines = [`Inventory of ${value.machine}`]
  const tools = value.tools.filter(toolOutdated)
  lines.push('', `Tools: ${value.tools.length}, ${tools.length} with a newer version`)
  // gives the path of a copy that does not run, because the name alone points to the copy that runs
  for (const tool of tools) {
    const copy = tool.shadowed ? `, ${tool.path}: another copy runs` : ''
    lines.push(`  ${tool.name} ${tool.version} -> ${tool.latest} (${sourceOf(tool)}, ${tool.system}${copy})`)
  }
  for (const apt of value.apt) if (apt.upgradable > 0) lines.push(`  ${apt.upgradable} apt package(s) to upgrade on ${apt.system}`)
  lines.push(...heldLines(value), ...copyLines(value))
  for (const one of value.provisioning ?? []) lines.push(...engineLines(one, value.tools))
  const updates = updatesOf(value.dependencies)
  lines.push('', `Dependencies: ${value.dependencies.length}, ${value.dependencies.filter(dependencyOutdated).length} with a newer version`)
  for (const update of updates) {
    const from = [...new Set(update.uses.map((use) => use.current))].join(', ')
    const to = update.change === 'rebuilt' ? 'a new image under the same tag' : update.latest
    const fixes = update.fixes > 0 ? `, fixes ${update.fixes} known vulnerabilities` : ''
    const repositories = [...new Set(update.uses.map((use) => use.repositoryName))].join(', ')
    lines.push(`  ${update.kind} ${update.name} ${from} -> ${to}${fixes}, in ${repositories}`)
  }
  if (value.problems.length > 0) lines.push('', 'Unknown:', ...value.problems.map((problem) => `  ${problem.subject}: ${problem.reason}`))
  return lines.join('\n')
}
