import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { isNewer, VERSION_FORM, type DataChange, type InstalledTool, type Inventory, type Provisioning, type ProvisioningRun } from '@chade/daemon'
import { isMap, isScalar, parse, parseDocument, Scalar, type Document } from 'yaml'
import { checkIstarci, reviewedBinaries } from './istarci-pins.js'
import type { Host, System } from './system.js'

// reads the module, the data and the report of Puppet, and writes only the data of the machine, because chade never changes the system

// keeps this folder through each snapshot, because chade and the user write it, and the system does not
export const PROVISIONING = 'provisioning'

// lists the environment first, because Puppet run as the user looks in this order
const MODULE_FOLDERS = [
  ['.puppetlabs', 'etc', 'code', 'environments', 'production', 'modules'],
  ['.puppetlabs', 'etc', 'code', 'modules'],
]

const REPORT = ['.puppetlabs', 'opt', 'puppet', 'cache', 'state', 'last_run_report.yaml']

// keeps only the facts of the module, because the other facts hold network addresses and keys
export const FACTS = ['user_home', 'workstation_sha256']

const HIERA = ['---', '# written by chade: the data of this machine is puppet.yaml, next to this file', 'version: 5', 'hierarchy:', '  - name: Machine', '    datadir: .', '    path: puppet.yaml', ''].join('\n')

const VERSIONS = 'workstation::versions'
const PROFILES = 'workstation::profiles'
const CHECKSUMS = 'workstation::checksums'
const MODULE_NAME = 'devpro-workstation'

export interface PuppetFiles {
  hiera: string
  data: string
}

export function puppetFiles(store: string, machine: string, system: string): PuppetFiles {
  const folder = join(store, machine, system, PROVISIONING)
  return { hiera: join(folder, 'hiera.yaml'), data: join(folder, 'puppet.yaml') }
}

const mapping = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

function versionsOf(raw: unknown): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [name, version] of Object.entries(mapping(raw))) if (typeof version === 'string' && VERSION_FORM.test(version)) found[name] = version
  return found
}

// merges the versions, because the module merges the data of the machine as a hash
export function desiredVersions(module: string, machine: string | undefined): Record<string, string> {
  const data = mapping(parse(module))
  const cosign = data['workstation::cosign::version']
  return {
    ...versionsOf(data[VERSIONS]),
    ...(typeof cosign === 'string' && VERSION_FORM.test(cosign) ? { cosign } : {}),
    ...versionsOf(mapping(machine === undefined ? {} : parse(machine))[VERSIONS]),
  }
}

// gives the platform as the module names it, and Windows as amd64, because the module has no other Windows binary
export function platformOf(kind: System['kind'], arch: string = process.arch): string {
  if (kind === 'windows') return 'windows-amd64'
  return arch === 'arm64' ? 'linux-arm64' : 'linux-amd64'
}

// lists the versions that the module has a sha256 of, because Puppet refuses another version of a pinned tool before any download
export function knownVersions(module: string, platform: string): Record<string, string[]> {
  const data = mapping(parse(module))
  // gives cosign only the version of the module, because the module pins it with its own sha256 and ignores workstation::versions
  const cosign = data['workstation::cosign::version']
  const known: Record<string, string[]> = typeof cosign === 'string' && VERSION_FORM.test(cosign) ? { cosign: [cosign] } : {}
  for (const [tool, versions] of Object.entries(mapping(data[CHECKSUMS]))) {
    known[tool] = Object.entries(mapping(versions))
      .filter(([version, assets]) => VERSION_FORM.test(version) && platform in mapping(assets))
      .map(([version]) => version)
  }
  return known
}

// ignores the tags of the Ruby objects, because the report is a YAML that only Ruby reads in full
export function parseReport(text: string): ProvisioningRun | undefined {
  const raw = mapping(parse(text, { logLevel: 'silent' }))
  if (typeof raw.time !== 'string' || typeof raw.status !== 'string' || Number.isNaN(Date.parse(raw.time))) return undefined
  const values = mapping(mapping(raw.metrics).resources).values
  const count = (name: string): number => {
    const line: unknown = Array.isArray(values) ? values.find((one: unknown) => Array.isArray(one) && one[0] === name) : undefined
    return Array.isArray(line) && typeof line[2] === 'number' ? line[2] : 0
  }
  return {
    date: new Date(raw.time).toISOString(),
    status: raw.status,
    noop: raw.noop === true,
    total: count('total'),
    changed: count('changed'),
    failed: count('failed'),
    ...(typeof raw.puppet_version === 'string' ? { engineVersion: raw.puppet_version } : {}),
  }
}

// quotes a path only when the shell of the system needs it, so that a command stays easy to read
function quoted(value: string, kind: System['kind']): string {
  if (/^[\w@%+=:,./\\-]+$/.test(value)) return value
  if (kind === 'windows') return `"${value}"`
  const escaped = value.replaceAll("'", String.raw`'\''`)
  return `'${escaped}'`
}

export function puppetCommands(hiera: string, kind: System['kind']): string[] {
  const code = kind === 'windows' ? '"include workstation"' : "'include workstation'"
  return ['puppet apply --noop', 'puppet apply'].map((command) => `${command} --hiera_config ${quoted(hiera, kind)} -e ${code}`)
}

// gives each command its own label, so that a copy of the dry run does not also take the run that changes the system
export function runLines(commands: string[]): string[] {
  const [dry, apply] = commands
  if (dry === undefined || apply === undefined) return []
  return ['Dry run, which changes nothing:', `  ${dry}`, 'Then the run, which changes the system:', `  ${apply}`]
}

const readText = (path: string): Promise<string | undefined> => readFile(path, 'utf8').catch(() => undefined)

// gives two paths, because WSL reads the files of Windows through /mnt
export interface Home {
  path: string
  read: string
}

export async function homeOf(host: Host, system: System): Promise<Home | undefined> {
  if (system.kind === 'linux') return { path: host.home, read: host.home }
  if (!host.windows) return undefined
  const path = await host.windows.env('USERPROFILE')
  return path === undefined ? undefined : { path, read: await host.windows.linuxPath(path) }
}

const puppet = (host: Host, system: System, args: string[]) =>
  system.kind === 'windows' && host.windows ? host.windows.exec(['puppet', ...args], { timeoutMs: 60_000 }) : host.run('puppet', args, { cwd: host.home, timeoutMs: 60_000 })

// asks Puppet for the module path, so that a basemodulepath of puppet.conf counts, a working copy of the module for instance
async function modulePath(host: Host, system: System, home: Home): Promise<string[]> {
  const result = await puppet(host, system, ['config', 'print', 'modulepath'])
  const line = result.code === 0 ? result.stdout.trim().split(/\r?\n/).at(-1) : undefined
  if (!line) return MODULE_FOLDERS.map((folder) => join(home.read, ...folder))
  const folders = line.split(system.kind === 'windows' ? ';' : ':').filter(Boolean)
  return system.kind === 'windows' && host.windows ? Promise.all(folders.map((folder) => (host.windows as NonNullable<Host['windows']>).linuxPath(folder))) : folders
}

// checks the name in metadata.json, because another module can have the same folder name
async function installedModule(host: Host, system: System, home: Home): Promise<{ data: string; version?: string } | undefined> {
  for (const folder of await modulePath(host, system, home)) {
    const data = await readText(join(folder, 'workstation', 'data', 'common.yaml'))
    if (data === undefined) continue
    const metadata = mapping(JSON.parse((await readText(join(folder, 'workstation', 'metadata.json'))) ?? '{}'))
    if (metadata.name !== MODULE_NAME) continue
    return { data, ...(typeof metadata.version === 'string' ? { version: metadata.version } : {}) }
  }
  return undefined
}

// returns nothing without the module, so that chade works as it does without Puppet
export async function readPuppet(host: Host, system: System, store: string, wanted?: string[]): Promise<Provisioning | undefined> {
  const home = await homeOf(host, system)
  const module = home ? await installedModule(host, system, home).catch(() => undefined) : undefined
  if (!home || !module) return undefined
  const files = puppetFiles(store, host.machine, system.id)
  const machine = await readText(files.data)
  const hiera = system.kind === 'windows' && host.windows ? await host.windows.windowsPath(files.hiera) : files.hiera
  const report = await readText(join(home.read, ...REPORT))
  const run = report === undefined ? undefined : parseReport(report)
  const separator = system.kind === 'windows' ? '\\' : '/'
  const bin = [home.path, '.local', 'bin'].join(separator)
  const desired = desiredVersions(module.data, machine)
  const windows = system.kind === 'windows' ? host.windows : undefined
  const istarci = await checkIstarci({
    config: [home.path, '.istarci', 'config.yml'].join(separator),
    read: async (path) => (windows ? windows.linuxPath(path) : path),
    windows: system.kind === 'windows',
    bin,
    reviewed: reviewedBinaries(module.data, platformOf(system.kind)),
    managed: new Set(Object.keys(desired)),
  })
  return {
    system: system.id,
    engine: 'puppet',
    ...(module.version ? { module: module.version } : {}),
    data: files.data,
    bin,
    commands: puppetCommands(hiera, system.kind),
    desired,
    known: knownVersions(module.data, platformOf(system.kind)),
    profiles: profilesOf(machine),
    ...(wanted ? { wanted } : {}),
    // Puppet ignores a missing --hiera_config without a warning, and installs the versions of the module
    ...(machine !== undefined && (await readText(files.hiera)) === undefined ? { unread: true } : {}),
    ...(run ? { run } : {}),
    ...(istarci ? { istarci } : {}),
  }
}

function profilesOf(machine: string | undefined): string[] {
  const raw = mapping(machine === undefined ? {} : parse(machine))[PROFILES]
  return Array.isArray(raw) ? raw.filter((one): one is string => typeof one === 'string') : []
}

// edits the YAML document, so that the comments and the other keys of the user stay
export async function writePuppetData(files: PuppetFiles, change: DataChange): Promise<string> {
  for (const { tool, version, current } of change.versions) {
    if (!/^[\w.-]+$/.test(tool)) throw new Error(`${tool} is not the name of a tool`)
    if (!VERSION_FORM.test(version) || !isNewer(version, current)) throw new Error(`${version} is not a version of ${tool} newer than ${current}`)
  }
  await mkdir(dirname(files.data), { recursive: true })
  if ((await readText(files.hiera)) === undefined) await writeFile(files.hiera, HIERA)
  if (change.versions.length === 0 && !change.profiles) return `${files.hiera} written, so that Puppet reads ${files.data}`
  const document: Document = parseDocument((await readText(files.data)) ?? '---\n')
  if (document.errors.length > 0) throw new Error(`${files.data} is not valid YAML: ${document.errors[0].message}`)
  // starts a mapping in a new or empty file, because a document without content takes no key
  if (document.contents === null || (isScalar(document.contents) && document.contents.value === null)) document.contents = document.createNode({})
  if (!isMap(document.contents)) throw new Error(`${files.data} is not a mapping of Hiera keys`)
  for (const { tool, version } of change.versions) {
    // quotes the version, because Hiera reads 1.10 without quotes as the number 1.1
    const value = new Scalar(version)
    value.type = Scalar.QUOTE_DOUBLE
    document.setIn([VERSIONS, tool], value)
  }
  if (change.profiles) document.set(PROFILES, document.createNode(change.profiles, { flow: true }))
  await writeFile(files.data, document.toString())
  const written = [...change.versions.map(({ tool, version }) => `${tool} ${version}`), ...(change.profiles ? [`the profiles ${change.profiles.join(', ')}`] : [])]
  return `${written.join(', ')} written to ${files.data}`
}

export function keptFacts(text: string): string | undefined {
  try {
    const all = mapping(JSON.parse(text))
    const kept = FACTS.filter((name) => name in all)
    return kept.length === 0 ? undefined : JSON.stringify(Object.fromEntries(kept.map((name) => [name, all[name]])), null, 2)
  } catch {
    return undefined
  }
}

export async function puppetSnapshot(host: Host, system: System): Promise<{ run?: string; facts?: string }> {
  const home = await homeOf(host, system)
  if (!home || !(await installedModule(host, system, home).catch(() => undefined))) return {}
  const report = await readText(join(home.read, ...REPORT))
  const run = report === undefined ? undefined : parseReport(report)
  const args = ['facts', 'show', ...FACTS, '--render-as', 'json']
  const facts = await puppet(host, system, args)
  const kept = facts.code === 0 ? keptFacts(facts.stdout) : undefined
  return { ...(run ? { run: JSON.stringify(run, null, 2) } : {}), ...(kept ? { facts: kept } : {}) }
}

export function managedPath(provisioning: Provisioning, name: string): string {
  return provisioning.bin.includes('\\') ? `${provisioning.bin}\\${name}.exe` : posix.join(provisioning.bin, name)
}

// marks only the copy in the folder of the module, because another copy belongs to its own source
export function markManaged(tools: InstalledTool[], provisioning: Provisioning): void {
  for (const tool of tools) {
    const desired = provisioning.desired[tool.name]
    if (tool.system !== provisioning.system || desired === undefined || tool.path !== managedPath(provisioning, tool.name)) continue
    const known = provisioning.known?.[tool.name]
    tool.managed = { engine: provisioning.engine, desired, ...(known ? { known } : {}) }
    // removes the command of the source, because a newer version goes into the data through the interface
    delete tool.command
    if (tool.version !== desired) tool.command = provisioning.commands.join(' && ')
  }
}

// gives the commands again, because the installed copies are no longer the versions of the data
export function applyData(inventory: Inventory, change: DataChange): Inventory {
  const provisioning = inventory.provisioning?.find((one) => one.system === change.provisioning.system)
  if (provisioning && change.profiles) provisioning.profiles = [...change.profiles]
  if (provisioning) delete provisioning.unread
  for (const { tool: name, version } of change.versions) {
    if (provisioning) provisioning.desired[name] = version
    for (const tool of inventory.tools) {
      if (tool.system !== change.provisioning.system || tool.name !== name || !tool.managed) continue
      tool.managed.desired = version
      if (tool.version === version) delete tool.command
      else tool.command = change.provisioning.commands.join(' && ')
    }
  }
  return inventory
}
