import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { isNewer, VERSION_FORM, type DataChange, type InstalledTool, type Inventory, type Provisioning, type ProvisioningRun } from '@chade/daemon'
import { isMap, isScalar, parse, parseDocument, Scalar, type Document } from 'yaml'
import type { Result } from './exec.js'
import { checkIstarci, reviewedBinaries } from './istarci-pins.js'
import type { Host, System } from './system.js'

// reads the module, the data and the report of Puppet, and writes only the data of the machine, because chade never changes the system

// keeps this folder through each snapshot, because chade and the user write it, and the system does not
export const PROVISIONING = 'provisioning'

// keeps only the facts of the module, because the other facts hold network addresses and keys
export const FACTS = ['user_home', 'workstation_sha256']

const HIERA = ['---', '# written by chade: the data of this machine is puppet.yaml, next to this file', 'version: 5', 'hierarchy:', '  - name: Machine', '    datadir: .', '    path: puppet.yaml', ''].join('\n')

const VERSIONS = 'workstation::versions'
const PROFILES = 'workstation::profiles'
const CHECKSUMS = 'workstation::checksums'
const MODULE_NAME = 'devpro-workstation'
export const MODULE_REPOSITORY = 'devpro/puppet-workstation'

// gives the line that installs or updates the modules of a release: the script of bash on Linux, and the script of Ruby in the Command Prompt, which has no bash
export function installLine(version: string, kind: System['kind']): string {
  const script = kind === 'windows' ? 'install.rb | ruby' : 'install.sh | bash'
  return `curl -fsSL https://raw.githubusercontent.com/${MODULE_REPOSITORY}/v${version}/scripts/${script}`
}

// gives the release only when it is newer than the installed module
export function moduleRelease(installed: string | undefined, newest: string | undefined, kind: System['kind']): Provisioning['release'] {
  if (installed === undefined || newest === undefined || !isNewer(newest, installed)) return undefined
  return { version: newest, command: installLine(newest, kind) }
}

// gives the line of the latest release, for an install as for an update, with the module of each system that the last inventory found
export function moduleLines(latest: string, found: Provisioning[]): string[] {
  const installed = found.map((one) => `${one.system} ${one.module ?? 'without a version'}`)
  return [
    `${MODULE_NAME} ${latest} is the latest release, and one line installs or updates it`,
    'On Linux and in WSL:',
    `  ${installLine(latest, 'linux')}`,
    'On Windows, in the Command Prompt:',
    `  ${installLine(latest, 'windows')}`,
    ...(installed.length > 0 ? [`The last inventory found the module on ${installed.join(', ')}`] : []),
  ]
}

export function releaseLines(release: Provisioning['release']): string[] {
  return release ? [`The module ${release.version} is released, and this line installs it:`, `  ${release.command}`] : []
}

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

export function puppetCommands(hiera: string, kind: System['kind'], puppet = 'puppet'): string[] {
  const code = kind === 'windows' ? '"include workstation"' : "'include workstation'"
  const command = quoted(puppet, kind)
  return [`${command} apply --noop`, `${command} apply`].map((line) => `${line} --hiera_config ${quoted(hiera, kind)} -e ${code}`)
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

// gives each path as the system writes it and as chade reads it, because WSL reads the files of Windows through /mnt
async function bothPaths(host: Host, system: System, path: string): Promise<Home> {
  return { path, read: system.kind === 'windows' && host.windows ? await host.windows.linuxPath(path) : path }
}

// describes the copy of Puppet that runs, as Puppet and Ruby give it, because a gem of the user, a package, a run as root and puppet.conf each change the folders
export interface PuppetInstall {
  // gives puppet when a new terminal of the user finds it, else the full path, so that each command that chade prints runs as it is
  command: string
  // gives the file that chade runs
  path: string
  version: string
  modules: Home[]
  report: Home
  userHome?: string
  // holds the JSON of the facts of the module, so that a snapshot does not ask Puppet for them again
  facts?: string
}

const runPuppet = (host: Host, system: System, command: string, args: string[]) =>
  system.kind === 'windows' && host.windows ? host.windows.exec([command, ...args], { timeoutMs: 60_000 }) : host.run(command, args, { cwd: host.home, timeoutMs: 60_000 })

// takes the last line, because Ruby can write a warning before the value
const lastLine = (result: Result): string | undefined => (result.code === 0 ? result.stdout.trim().split(/\r?\n/).at(-1)?.trim() || undefined : undefined)

interface FoundPuppet {
  command: string
  path: string
  version: string
}

async function versionOf(host: Host, system: System, path: string): Promise<string | undefined> {
  const line = lastLine(await runPuppet(host, system, path, ['--version']))
  return line && /^\d+\.\d+/.test(line) ? line : undefined
}

// takes the command that a new terminal of the user runs, because the user types puppet there: bash reads ~/.bashrc only when it is interactive
// then tries the PATH of chade with a bash that is not interactive, and gives the full path, because a terminal of the user does not find it
async function terminalPuppet(host: Host, system: System): Promise<FoundPuppet | undefined> {
  if (system.kind === 'windows') {
    // runs puppet through cmd.exe, which finds it on the Path as a new Command Prompt does
    const version = await versionOf(host, system, 'puppet')
    return version ? { command: 'puppet', path: 'puppet', version } : undefined
  }
  for (const flags of ['-ic', '-c']) {
    const path = lastLine(await host.run('bash', [flags, 'command -v puppet'], { cwd: host.home, timeoutMs: 60_000 }))
    const version = path?.startsWith('/') ? await versionOf(host, system, path) : undefined
    if (path && version) return { command: flags === '-ic' ? 'puppet' : path, path, version }
  }
  return undefined
}

// looks in the folders of the gems that Ruby gives, so that chade still finds a copy that the user has not put on the PATH
async function gemPuppet(host: Host, system: System): Promise<FoundPuppet | undefined> {
  // writes the Ruby code without spaces, because cmd.exe takes it as one argument then
  const gems = await runPuppet(host, system, 'ruby', ['-e', 'puts(Gem.bindir(Gem.user_dir),Gem.bindir)'])
  if (gems.code !== 0) return undefined
  for (const folder of new Set(gems.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))) {
    const path = system.kind === 'windows' ? String.raw`${folder.replaceAll('/', '\\')}\puppet.bat` : posix.join(folder, 'puppet')
    const version = await versionOf(host, system, path)
    if (version) return { command: path, path, version }
  }
  return undefined
}

async function puppetCommand(host: Host, system: System): Promise<FoundPuppet | undefined> {
  return (await terminalPuppet(host, system)) ?? (await gemPuppet(host, system))
}

// asks Puppet for each folder, and returns nothing without Puppet, so that chade works as it does without it
export async function puppetInstall(host: Host, system: System): Promise<PuppetInstall | undefined> {
  if (system.kind === 'windows' && !host.windows) return undefined
  const found = await puppetCommand(host, system)
  if (!found) return undefined
  const print = async (setting: string) => lastLine(await runPuppet(host, system, found.path, ['config', 'print', setting]))
  // asks one setting at a time, because Puppet gives an empty module path when it prints several settings without an environment
  const [modulepath, report, facts] = await Promise.all([print('modulepath'), print('lastrunreport'), runPuppet(host, system, found.path, ['facts', 'show', ...FACTS, '--render-as', 'json'])])
  if (!modulepath || !report) return undefined
  const folders = modulepath.split(system.kind === 'windows' ? ';' : ':').filter(Boolean)
  const kept = facts.code === 0 ? keptFacts(facts.stdout) : undefined
  const userHome = (JSON.parse(kept ?? '{}') as { user_home?: unknown }).user_home
  return {
    ...found,
    modules: await Promise.all(folders.map((folder) => bothPaths(host, system, folder))),
    report: await bothPaths(host, system, report),
    ...(typeof userHome === 'string' ? { userHome } : {}),
    ...(kept ? { facts: kept } : {}),
  }
}

// checks the name in metadata.json, because another module can have the same folder name
// tells a module of a clone of puppet-workstation, in .vendor/modules beside modules.lock.yaml, because a release does not update it
async function installedModule(install: PuppetInstall): Promise<{ data: string; version?: string; folder: string; clone: boolean } | undefined> {
  for (const folder of install.modules) {
    const data = await readText(join(folder.read, 'workstation', 'data', 'common.yaml'))
    if (data === undefined) continue
    const metadata = mapping(JSON.parse((await readText(join(folder.read, 'workstation', 'metadata.json'))) ?? '{}'))
    if (metadata.name !== MODULE_NAME) continue
    const clone = (await readText(join(folder.read, '..', '..', 'modules.lock.yaml'))) !== undefined
    return { data, folder: folder.path, clone, ...(typeof metadata.version === 'string' ? { version: metadata.version } : {}) }
  }
  return undefined
}

// reads the folder of the tools as the module gives it, with the fact that Puppet gives, so that data that moves it counts
export function binDir(module: string, machine: string | undefined, userHome: string | undefined, kind: System['kind']): string | undefined {
  const key = 'workstation::bin_dir'
  const raw = mapping(machine === undefined ? {} : parse(machine))[key] ?? mapping(parse(module))[key]
  if (typeof raw !== 'string') return undefined
  const value = userHome === undefined ? raw : raw.replaceAll('%{facts.user_home}', userHome)
  if (value.includes('%{')) return undefined
  return kind === 'windows' ? value.replaceAll('/', '\\') : value
}

// asks for the newest release of the module only with a module of a release, and goes on without it when GitHub does not answer
// gives the part of the engine to spread, so that an engine without a newer release has no key release
async function releaseOf(module: { version?: string; clone: boolean }, kind: System['kind'], newest?: () => Promise<string>): Promise<Pick<Provisioning, 'release'>> {
  if (module.clone || !newest) return {}
  const release = moduleRelease(module.version, await newest().catch(() => undefined), kind)
  return release ? { release } : {}
}

export async function readPuppet(host: Host, system: System, store: string, wanted?: string[], newest?: () => Promise<string>): Promise<Provisioning | undefined> {
  const install = await puppetInstall(host, system)
  const module = install ? await installedModule(install).catch(() => undefined) : undefined
  if (!install || !module) return undefined
  const files = puppetFiles(store, host.machine, system.id)
  const machine = await readText(files.data)
  const hiera = system.kind === 'windows' && host.windows ? await host.windows.windowsPath(files.hiera) : files.hiera
  const report = await readText(install.report.read)
  const run = report === undefined ? undefined : parseReport(report)
  const bin = binDir(module.data, machine, install.userHome, system.kind)
  const desired = desiredVersions(module.data, machine)
  const windows = system.kind === 'windows' ? host.windows : undefined
  const home = await homeOf(host, system)
  const separator = system.kind === 'windows' ? '\\' : '/'
  const istarci =
    home === undefined || bin === undefined
      ? undefined
      : await checkIstarci({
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
    install: { command: install.command, path: install.path, version: install.version, module: module.folder, report: install.report.path },
    data: files.data,
    ...(bin ? { bin } : {}),
    commands: puppetCommands(hiera, system.kind, install.command),
    desired,
    known: knownVersions(module.data, platformOf(system.kind)),
    profiles: profilesOf(machine),
    ...(wanted ? { wanted } : {}),
    // flags unread data because Puppet ignores a missing --hiera_config silently and applies module defaults
    ...(machine !== undefined && (await readText(files.hiera)) === undefined ? { unread: true } : {}),
    ...(run ? { run } : {}),
    ...(istarci ? { istarci } : {}),
    ...(await releaseOf(module, system.kind, newest)),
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
  const install = await puppetInstall(host, system)
  if (!install || !(await installedModule(install).catch(() => undefined))) return {}
  const report = await readText(install.report.read)
  const run = report === undefined ? undefined : parseReport(report)
  return { ...(run ? { run: JSON.stringify(run, null, 2) } : {}), ...(install.facts ? { facts: install.facts } : {}) }
}

export function managedPath(provisioning: Provisioning, name: string): string | undefined {
  const { bin } = provisioning
  if (bin === undefined) return undefined
  return bin.includes('\\') ? `${bin}\\${name}.exe` : posix.join(bin, name)
}

// marks only the copy in the folder of the module, because another copy belongs to its own source
export function markManaged(tools: InstalledTool[], provisioning: Provisioning): void {
  for (const tool of tools) {
    const desired = provisioning.desired[tool.name]
    if (tool.system !== provisioning.system || desired === undefined || tool.path === undefined || tool.path !== managedPath(provisioning, tool.name)) continue
    const known = provisioning.known?.[tool.name]
    tool.managed = { engine: provisioning.engine, desired, ...(known ? { known } : {}) }
    // removes the command of the source, because a newer version goes into the data through the interface
    delete tool.command
    // gives no command for this copy, because the next run of the engine installs it again
    if (tool.remove !== undefined) {
      delete tool.remove
      tool.kept = 'Puppet installs it'
    }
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
