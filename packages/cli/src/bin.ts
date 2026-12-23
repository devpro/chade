import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { checkDataChange, createActions, createApi, fetchReport, fetchRepositories, selectRepositories, startServer, withWatch, type Alert, type Compliance, type DataChange, type Inventory } from '@chade/daemon'
import { Command } from 'commander'
import { activityFile, logged, readActivity, type Progress } from './activity.js'
import { DEFAULT_PORT, removeState, runningDaemon, signInUrl, startDaemon, stopDaemon, writeState, type DaemonState } from './daemon.js'
import { configPath, DEFAULT_SCAN, initialConfig, parseConfig, requireStore, type Config } from './config.js'
import { compliance, renderCompliance } from './compliance.js'
import { HOURLY_MS, single, startDaily } from './daily.js'
import { diff } from './diff.js'
import { diskFile, measureDisk, measureFolder, readDisk, renderDisk, type Disk } from './disk.js'
import { addToConfig, getFromConfig, normalizePath, removeFromConfig, setInConfig, unsetInConfig, CONFIG_KEYS, type AddOptions, type EditContext } from './config-edit.js'
import { discover, type Discovery } from './discover.js'
import { run } from './exec.js'
import { inventory, inventoryFile, readInventory, renderInventory, saveInventory } from './inventory.js'
import { istarciServer } from './istarci.js'
import { inBackground, readLoads, waitUntilFree } from './load.js'
import { openBrowser } from './open.js'
import { acceptFindings, loadOrganization, organizationFile, savedOrganization, withOrganization, type Loaded, type Organization } from './organization.js'
import { expandHome } from './paths.js'
import { readReport, renderReport, report, reportFile, type Report } from './report.js'
import { applyData, installLine, moduleLines, MODULE_REPOSITORY, puppetFiles, releaseLines, runLines, writePuppetData } from './puppet.js'
import { Registries } from './registries.js'
import { repositoryRoots } from './roots.js'
import { countsOf, imageListsFolder, msrcFolder, readScan, renderScan, saveScan, scan, scanFile, type Scan } from './scan.js'
import { snapshot, type Logger } from './snapshot.js'
import { exitOnSignals, exitWith } from './stopping.js'
import { prepareStore } from './store.js'
import { detectHost, systemKinds, type Host } from './system.js'
import { alertsFrom, readWatch, renderAlerts, saveWatch, watch, watchFile, type SavedWatch } from './watch.js'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

const home = process.env.HOME ?? homedir()

const log: Logger = {
  info: (message) => console.log(message),
  warn: (message) => console.error(`warning: ${message}`),
}

const program = new Command()
  .name('chade')
  .description('Snapshot the configuration of this system into a git repository, one folder per machine')
  .version(version)
  .option('--config <path>', 'configuration file, CHADE_CONFIG or ~/.chade/config.yml otherwise')

function configFile(): string {
  const option = program.opts<{ config?: string }>().config
  return option ? resolve(option) : configPath(process.env, home)
}

async function loadConfig(): Promise<Config> {
  const file = configFile()
  if (!existsSync(file)) throw new Error(`no configuration at ${file}, chade init creates it`)
  try {
    return parseConfig(await readFile(file, 'utf8'), home)
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`)
  }
}

const editContext = (): EditContext => ({ home, cwd: process.cwd() })

// asks a question in the terminal, and gives the default answer to an empty line
async function confirm(question: string, byDefault: boolean): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await prompt.question(`${question} ${byDefault ? '[Y/n]' : '[y/N]'} `)).trim()
  prompt.close()
  return answer === '' ? byDefault : /^y(es)?$/i.test(answer)
}

function found(discoveries: Discovery[]): number {
  return discoveries.reduce((sum, one) => sum + one.files.length + one.repos.length, 0)
}

// lists what discover found under the keys that the configuration gives it
function renderDiscoveries(discoveries: Discovery[]): string {
  const lines: string[] = []
  for (const { system, files, repos } of discoveries) {
    if (files.length > 0) lines.push(`  ${system.kind}.files, configuration files:`, ...files.map((file) => `    ${file}`))
    if (repos.length > 0) lines.push(`  ${system.kind}.repos, folders of git repositories:`, ...repos.map((repo) => `    ${repo.path}, ${repo.repositories} ${repo.repositories === 1 ? 'repository' : 'repositories'}`))
  }
  return lines.join('\n')
}

function addDiscoveries(text: string, discoveries: Discovery[]): string {
  let result = text
  for (const { system, files, repos } of discoveries) {
    if (files.length > 0) result = addToConfig(result, `${system.kind}.files`, files, {}, editContext()).text
    if (repos.length > 0) result = addToConfig(result, `${system.kind}.repos`, repos.map((repo) => repo.path), {}, editContext()).text
  }
  return result
}

// names the store only when there is one, as chade snapshot is the one command that needs it
function nextSteps(store: boolean): string {
  return [
    'Next:',
    store ? '  chade snapshot   commits the first snapshot of this machine into the store' : '  chade config set store <path>   names the git repository that chade snapshot commits into, when snapshots are wanted',
    '  chade ui         opens the web interface',
    'chade config show prints the configuration, and chade config add adds a file or a folder to it.',
  ].join('\n')
}

// adds what discover finds to a new configuration, after a confirmation, or at once with --yes
async function withDiscoveries(text: string, yes: boolean): Promise<string> {
  // asks only where someone can answer, so that a script gets the same configuration at each run
  if (!yes && !process.stdin.isTTY) {
    log.info('chade discover lists the configuration files and the folders of git repositories of this machine, and --add adds them')
    return text
  }
  const config = parseConfig(text, home)
  const discoveries = await discover(config, await detectHost({ machine: config.machine }))
  if (found(discoveries) === 0) {
    log.info('Found no known configuration file nor folder of git repositories, chade config add adds them')
    return text
  }
  log.info(`Found on this machine:\n${renderDiscoveries(discoveries)}`)
  if (!yes && !(await confirm('Add them to the configuration?', true))) {
    log.info('Added nothing, chade discover --add adds them later')
    return text
  }
  log.info(`Added ${found(discoveries)} files and folders`)
  return addDiscoveries(text, discoveries)
}

const STORE_PRIVATE = 'The store keeps details of the system: its remote, if any, stays private.'

program
  .command('init')
  .description('Find the configuration files and the folders of git repositories of this machine, write the configuration, and create the store when --store names one')
  .option('--store <path>', 'folder the snapshots are written to, a git repository or a folder in one, created as a git repository when it is in none')
  .option('--yes', 'add what is found to the configuration without asking')
  .option('--force', 'overwrite an existing configuration')
  .action(async (options: { store?: string; yes?: boolean; force?: boolean }) => {
    const file = configFile()
    // restricts init output to .yml/.yaml files so a mistyped --config path cannot overwrite another file
    if (!/\.ya?ml$/i.test(file)) throw new Error(`${file} is not a .yml or .yaml file`)
    if (existsSync(file) && !options.force) throw new Error(`${file} already exists, chade config show prints it, and --force writes a new one`)
    const store = options.store === undefined ? undefined : resolve(expandHome(options.store, home))
    if (store !== undefined) log.info(await prepareStore(run, store))
    const text = await withDiscoveries(initialConfig(store === undefined ? undefined : normalizePath(store, editContext()), systemKinds()), Boolean(options.yes))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
    log.info(`Wrote ${file}`)
    if (store !== undefined) log.info(STORE_PRIVATE)
    log.info(nextSteps(store !== undefined))
  })

program
  .command('snapshot')
  .description('Collect the files and inventories of the configuration into the store, and commit them')
  .option('--dry-run', 'list what would be written, without writing or committing')
  .option('--push', 'push the store once the snapshot is committed')
  .option('--no-secret-scan', 'commit without the gitleaks scan')
  .action(async (options: { dryRun?: boolean; push?: boolean; secretScan: boolean }) => {
    const config = await loadConfig()
    const host = await detectHost({ machine: config.machine })
    const result = await snapshot(config, host, log, options)
    for (const [system, entries] of result.entries) {
      const files = entries.filter((entry) => entry.path.startsWith('files/')).length
      log.info(`${host.machine}/${system.id}: ${files} file(s), ${entries.length - files} inventory(ies)`)
      if (options.dryRun) for (const entry of entries) log.info(`  ${entry.path}`)
    }
    if (options.dryRun) return
    log.info(result.commit ? `Committed ${result.commit} in ${requireStore(config)}` : 'No change since the last snapshot')
  })

program
  .command('diff')
  .description('Show what changed on this machine between two snapshots, the last two by default')
  .argument('[rev]', 'snapshot commit to compare the last one with')
  .option('--since <date>', 'compare with the last snapshot before this date, "2 weeks ago" or 2026-10-01 for instance')
  .option('--stat', 'list the changed files only')
  .option('--machine <name>', 'machine folder to compare, this machine by default')
  .action(async (rev: string | undefined, options: { since?: string; stat?: boolean; machine?: string }) => {
    const config = await loadConfig()
    const machine = options.machine ?? (await detectHost({ machine: config.machine })).machine
    process.exitCode = await diff(config, machine, run, rev, options)
  })

program
  .command('discover')
  .description('List the configuration files and the folders of git repositories of this system that are not in the configuration yet')
  .option('--add', 'add them to the configuration')
  .action(async (options: { add?: boolean }) => {
    const config = await loadConfig()
    const host = await detectHost({ machine: config.machine })
    const discoveries = await discover(config, host)
    if (found(discoveries) === 0) {
      log.info('Nothing to add, every known file and folder is already in the configuration')
      return
    }
    log.info(`${options.add ? 'Adding' : 'Not in the configuration yet'}:\n${renderDiscoveries(discoveries)}`)
    if (!options.add) {
      log.info('chade discover --add adds them all, chade config add <key> <value> adds one of them')
      return
    }
    await writeFile(configFile(), addDiscoveries(await readConfigText(), discoveries))
    log.info(`Wrote ${configFile()}`)
  })

// tells a path that is not there, a mistake in its name for instance, where this process can read it without the help of Windows
function isMissing(key: string, value: string): boolean {
  if (!/\.(files|repos)$/.test(key) && key !== 'inventory.skip') return false
  const native = process.platform === 'win32'
  // skips paths belonging to the other system or containing Windows variables
  const readable = native ? /^[A-Za-z]:/.test(value) : /^[/~]/.test(value)
  if (!readable || key.startsWith(native ? 'linux.' : 'windows.')) return false
  return !existsSync(expandHome(value, home))
}

async function readConfigText(): Promise<string> {
  const file = configFile()
  if (!existsSync(file)) throw new Error(`no configuration at ${file}, chade init creates it`)
  return readFile(file, 'utf8')
}

// writes a change of the configuration, which the edit checked with the parser of every command
async function writeConfigText(text: string): Promise<void> {
  await writeFile(configFile(), text)
}

const configCommand = program
  .command('config')
  .description('Show or change the configuration, without editing the file')
  .addHelpText('after', `\nKeys: ${CONFIG_KEYS.join(', ')}\nThe Docs page of chade ui, Configuration, tells what each key does.`)

configCommand
  .command('show', { isDefault: true })
  .description('Print the path and the content of the configuration')
  .action(async () => {
    const text = await readConfigText()
    log.info(`# ${configFile()}\n${text.trimEnd()}`)
  })

configCommand
  .command('get')
  .description('Print the value of a key, one line per value of a list, exit code 1 when it is not set')
  .argument('<key>', 'key to read, store or linux.repos for instance')
  .action(async (key: string) => {
    const value = getFromConfig(await readConfigText(), key)
    if (value === undefined) process.exitCode = 1
    else if (value !== '') log.info(value)
  })

configCommand
  .command('add')
  .description('Add values to a list of the configuration, such as linux.files or linux.repos')
  .argument('<key>', 'list to add to, linux.files for instance')
  .argument('<values...>', 'values to add, paths for files and repos, names for the others')
  .option('--command <command>', 'command of a custom inventory, with its name as the value')
  .option('--github <repository>', 'repository on GitHub, owner/name, of a tool of inventory.tools')
  .option('--publisher <name...>', 'publishers of an incident, hashicorp or registry.terraform.io/hashicorp for instance, with its id as the value')
  .option('--from <day>', 'first day of an incident, YYYY-MM-DD')
  .option('--to <day>', 'last day of an incident, YYYY-MM-DD, left out while it is open')
  .option('--reference <address>', 'web page that describes an incident')
  .action(async (key: string, values: string[], options: AddOptions) => {
    const change = addToConfig(await readConfigText(), key, values, options, editContext())
    if (change.changed.length > 0) await writeConfigText(change.text)
    for (const value of change.changed) {
      log.info(`Added ${value} to ${key}`)
      if (isMissing(key, value)) log.warn(`${value} does not exist on this system, chade reads it once it does`)
    }
    for (const value of change.unchanged) log.info(`${value} is already in ${key}`)
  })

configCommand
  .command('remove')
  .description('Remove values from a list of the configuration, a custom entry by its name')
  .argument('<key>', 'list to remove from, linux.files for instance')
  .argument('<values...>', 'values to remove')
  .action(async (key: string, values: string[]) => {
    const change = removeFromConfig(await readConfigText(), key, values, editContext())
    if (change.changed.length > 0) await writeConfigText(change.text)
    for (const value of change.changed) log.info(`Removed ${value} from ${key}`)
    for (const value of change.unchanged) log.info(`${value} is not in ${key}`)
    if (change.unchanged.length > 0) process.exitCode = 1
  })

configCommand
  .command('set')
  .description('Give a value to a key, or replace a whole list with the values given, none for an empty list')
  .argument('<key>', 'key to set, machine or linux.inventories for instance')
  .argument('[values...]', 'value of the key, or the values of the list')
  .action(async (key: string, values: string[]) => {
    // checks the change before the store is created, so that a refused value leaves no folder behind
    const text = setInConfig(await readConfigText(), key, values, editContext())
    // keeps chade snapshot working, which commits into the store
    const prepared = key === 'store' ? await prepareStore(run, resolve(expandHome(values[0], home))) : undefined
    await writeConfigText(text)
    if (prepared !== undefined) log.info(prepared)
    const shown = values.length > 0 ? values.join(', ') : 'an empty list'
    log.info(`Set ${key} to ${shown}`)
    if (prepared !== undefined) log.info(STORE_PRIVATE)
  })

configCommand
  .command('unset')
  .description('Remove a key, or a whole section such as windows, to go back to the default')
  .argument('<key>', 'key or section to remove')
  .action(async (key: string) => {
    const change = unsetInConfig(await readConfigText(), key, editContext())
    if (!change.removed) return log.info(`${key} is not set`)
    await writeConfigText(change.text)
    log.info(`Removed ${key}`)
  })

program
  .command('report')
  .description('Measure what takes disk and memory on this system, and suggest how to get it back, without changing anything')
  .option('--json', 'print the report as JSON')
  .action(async (options: { json?: boolean }) => {
    // loads config if present, because report needs no store and works before chade init
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = await measureReport(config, host)
    log.info(options.json ? JSON.stringify(result, null, 2) : renderReport(result))
  })

// measures the report and saves it so the web interface opens on the latest result immediately
async function measureReport(config: Config | undefined, host: Host): Promise<Report> {
  return logged(activityFile(configFile()), 'report', () => saveReport(config, host))
}

async function saveReport(config: Config | undefined, host: Host): Promise<Report> {
  const result = await report(config, host, await readWholeScan())
  const file = reportFile(configFile())
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(result, null, 2)}\n`)
  return result
}

program
  .command('disk')
  .description('Measure what takes the disk of this system, folder by folder, without changing anything')
  .argument('[folder]', 'a folder to measure alone, printed and not saved, the whole disk of each system otherwise')
  .option('--depth <levels>', 'levels of folders printed under the folder measured', '3')
  .option('--json', 'print the measure as JSON')
  .action(async (folder: string | undefined, options: { depth: string; json?: boolean }) => {
    const depth = Number(options.depth)
    if (!Number.isInteger(depth) || depth < 0) throw new Error('--depth is a number of levels, 0 or more')
    // loads config if present, because disk needs no store and works before chade init
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = folder === undefined ? await measureWholeDisk(host) : await diskOfFolder(host, folder)
    log.info(options.json ? JSON.stringify(result, null, 2) : renderDisk(result, depth))
  })

// measures the whole disk of each system and saves it so the web interface opens on it immediately
async function measureWholeDisk(host: Host): Promise<Disk> {
  return logged(activityFile(configFile()), 'disk', async () => {
    const result = await measureDisk(host)
    const file = diskFile(configFile())
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, `${JSON.stringify(result)}\n`)
    return result
  })
}

// keeps a path of Windows as it is, from WSL too, where resolve would read it as a relative path of Linux
async function diskOfFolder(host: Host, folder: string): Promise<Disk> {
  const path = /^[A-Za-z]:/.test(folder) ? folder : resolve(folder)
  return { machine: host.machine, date: new Date().toISOString(), measures: [await measureFolder(host, path)] }
}

interface ScanFlags {
  json?: boolean
  packages?: boolean
  images?: boolean
  updates?: boolean
  offline?: boolean
  now?: boolean
}

// scans the disk and saves findings for chade report and the web interface
async function scanMachine(config: Config | undefined, host: Host, flags: ScanFlags, terminal?: Progress): Promise<Scan> {
  return logged(
    activityFile(configFile()),
    'scan',
    async (progress) => {
      if (!flags.now) await waitUntilFree(() => readLoads(host), progress)
      return scanAndSave(config, inBackground(host), flags, progress)
    },
    terminal,
  )
}

// gives the configuration with what the organization shares, from its API or from the copy of its last answers
async function askOrganization(config: Config | undefined, offline: boolean, progress: Progress): Promise<Loaded & { config: Config | undefined }> {
  const loaded = await loadOrganization(config, { file: organizationFile(configFile()), home, env: process.env, offline, log: progress })
  return { ...loaded, config: config && withOrganization(config, loaded.organization) }
}

async function scanAndSave(local: Config | undefined, host: Host, flags: ScanFlags, progress: Progress): Promise<Scan> {
  const { config, organization, use } = await askOrganization(local, Boolean(flags.offline), progress)
  const accept = (value: Scan): Scan => ({ ...value, places: acceptFindings(value.places, organization) })
  const settings = { ...DEFAULT_SCAN, ...config?.scan }
  // reads a named part alone, whatever the configuration skips
  const named = flags.packages || flags.images || flags.updates
  const file = scanFile(configFile())
  // takes the places as the last check read them, as the new date of the scan makes that check the older one
  const previous = await readRawScan()
  const packages = named ? Boolean(flags.packages) : !settings.skip.includes('packages')
  const images = named ? Boolean(flags.images) : !settings.skip.includes('images')
  const updates = named ? Boolean(flags.updates) : !settings.skip.includes('updates')
  const folders = { lists: imageListsFolder(file), msrc: msrcFolder(file) }
  const result = await scan(config, host, { packages, images, updates, offline: Boolean(flags.offline), unusedDays: settings.unusedDays, ...folders, log: progress })
  // keeps what the last scan found of a part left out
  const read = { image: images, system: updates }
  const kept = (previous?.places ?? []).filter((place) => !(place.kind in read ? read[place.kind as keyof typeof read] : packages))
  result.places.push(...kept)
  if (use) result.tools.push({ system: (host.systems.find((one) => one.kind === 'linux') ?? host.systems[0]).id, part: 'organization', ...use })
  await mkdir(dirname(file), { recursive: true })
  await saveScan(file, result)
  // reads the runtimes with the packages, and not the updates, which the scan has just read
  if (packages) return accept(withWatch(result, await checkAndSave(host, false, progress)))
  return accept(withWatch(result, await readWatch(watchFile(configFile()))))
}

// reads the last scan with what the organization accepts set apart
async function readWholeScan(): Promise<Scan | undefined> {
  const scanned = await readRawScan()
  return scanned && { ...scanned, places: acceptFindings(scanned.places, await currentOrganization()) }
}

async function currentOrganization(): Promise<Organization | undefined> {
  return existsSync(configFile()) ? savedOrganization(await loadConfig(), organizationFile(configFile())) : undefined
}

// merges the last saved scan with newer watch findings from chade alerts, every finding included, as a new scan keeps them
async function readRawScan(): Promise<Scan | undefined> {
  const scanned = await readScan(scanFile(configFile()))
  return scanned && withWatch(scanned, await readWatch(watchFile(configFile())))
}

async function checkAndSave(host: Host, updates: boolean, progress: Progress): Promise<SavedWatch> {
  const file = watchFile(configFile())
  const result = await watch(host, await readWatch(file), { updates, scanned: await readScan(scanFile(configFile())), msrc: msrcFolder(configFile()), log: progress })
  await saveWatch(file, result)
  return result
}

// caches computed alerts by file timestamps because every page polls twice a minute and scans can be tens of megabytes
let kept: { stamp: string; alerts: Alert[] } | undefined

async function readAlerts(): Promise<Alert[]> {
  const files = [scanFile(configFile()), watchFile(configFile()), organizationFile(configFile()), configFile()]
  const stamps = await Promise.all(files.map(async (file) => (await stat(file).catch(() => undefined))?.mtimeMs ?? 0))
  // adds the day, because an exception ends without a change of any file
  const stamp = [new Date().toISOString().slice(0, 10), ...stamps].join(' ')
  if (kept?.stamp !== stamp) kept = { stamp, alerts: alertsFrom(await readScan(files[0]), await readWatch(files[1]), await currentOrganization()) }
  return kept.alerts
}

const UPDATES_MS = 6 * 3_600_000

// reads system updates only after several hours on hourly checks, or always when explicitly asked in case an update was installed
async function check(host: Host, asked: boolean): Promise<Alert[]> {
  const last = (await readWatch(watchFile(configFile())))?.updatesDate
  const updates = asked || last === undefined || Date.now() - Date.parse(last) >= UPDATES_MS
  await logged(activityFile(configFile()), 'alerts', async (progress) => {
    await askOrganization(await loadConfig(), false, progress)
    return checkAndSave(inBackground(host), updates, progress)
  })
  return readAlerts()
}

program
  .command('alerts')
  .description('Check what needs an action now: malicious packages, vulnerabilities that attackers use, and critical ones of Node.js and of the updates not installed, without changing anything')
  .option('--json', 'print the alerts as JSON')
  .action(async (options: { json?: boolean }) => {
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = await logged(activityFile(configFile()), 'alerts', async (progress) => {
      await askOrganization(config, false, progress)
      return checkAndSave(inBackground(host), true, progress)
    }, options.json ? undefined : (line) => console.error(`${new Date().toLocaleTimeString()} ${line}`))
    const alerts = await readAlerts()
    log.info(options.json ? JSON.stringify(alerts, null, 2) : renderAlerts(alerts, result))
    // lets a script act on an alert
    if (alerts.length > 0) process.exitCode = 1
  })

program
  .command('scan')
  .description('Read what is installed on the disk, packages, container images and the updates of the systems, for vulnerabilities, malicious packages and what nothing uses, without changing anything')
  .option('--json', 'print the scan as JSON')
  .option('--packages', 'read the packages only')
  .option('--images', 'read the container images only')
  .option('--updates', 'read the security updates that the systems have not installed only')
  .option('--offline', 'download no database, and read those already on the machine')
  .option('--now', 'start at once, without waiting for a busy machine')
  .action(async (options: ScanFlags) => {
    exitOnSignals()
    // loads config if present, because scan needs no store and works before chade init
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = await scanMachine(config, host, options, options.json ? undefined : (line) => console.error(`${new Date().toLocaleTimeString()} ${line}`))
    log.info(options.json ? JSON.stringify(result, null, 2) : renderScan(result))
    // exits with 1 on malicious packages because they may have run at install and scripts must not miss them
    if (countsOf(result).malicious > 0) process.exitCode = 1
  })

// runs the inventory and saves it for the web interface
async function makeInventory(config: Config | undefined, host: Host, terminal?: Progress): Promise<Inventory> {
  return logged(activityFile(configFile()), 'inventory', (progress) => listAndSave(config, host, progress), terminal)
}

async function listAndSave(local: Config | undefined, host: Host, progress: Progress): Promise<Inventory> {
  const { config } = await askOrganization(local, false, progress)
  const result = await inventory(config, host, { scan: await readWholeScan(), log: progress })
  const file = inventoryFile(configFile())
  await mkdir(dirname(file), { recursive: true })
  await saveInventory(file, result)
  return result
}

program
  .command('inventory')
  .description('List the tools of the machine and the dependencies of the repositories, and ask the registries for their newest versions, without changing anything')
  .option('--json', 'print the inventory as JSON')
  .action(async (options: { json?: boolean }) => {
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = await makeInventory(config, host, options.json ? undefined : (line) => console.error(`${new Date().toLocaleTimeString()} ${line}`))
    log.info(options.json ? JSON.stringify(result, null, 2) : renderInventory(result))
  })

// takes the last scan and inventory as they are, because a new one takes minutes
async function checkCompliance(config: Config | undefined, host: Host): Promise<Compliance> {
  return compliance(config, host, { scan: await readWholeScan(), inventory: await readInventory(inventoryFile(configFile())), disk: await readDisk(diskFile(configFile())) })
}

program
  .command('compliance')
  .description('Compare the systems and the repositories with a set of rules, on pipelines, container images, packages and security settings, with a score for the machine and each repository, without changing anything')
  .option('--json', 'print the result as JSON')
  .action(async (options: { json?: boolean }) => {
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = await checkCompliance(config, host)
    log.info(options.json ? JSON.stringify(result, null, 2) : renderCompliance(result))
  })

program
  .command('setup')
  .description('Print the lines that install or update the Puppet module devpro-workstation, from its latest release, without running them')
  .option('--system <id>', 'print only the line of this system, so that a script can run it')
  // asks GitHub only, so that the line comes before any install of the module, and without a configuration
  .action(async (options: { system?: string }) => {
    const host = await detectHost({})
    const latest = await new Registries(host).github(MODULE_REPOSITORY)
    if (options.system !== undefined) {
      const system = host.systems.find((one) => one.id === options.system)
      if (!system) throw new Error(`${options.system} is not a system of this machine: ${host.systems.map((one) => one.id).join(', ')}`)
      log.info(installLine(latest.version, system.kind))
      return
    }
    const saved = existsSync(configFile()) ? await readInventory(inventoryFile(configFile())) : undefined
    log.info(moduleLines(latest.version, saved?.provisioning ?? []).join('\n'))
  })

program
  .command('provision')
  .description('Write the newer versions of the tools of Puppet and the profiles of the configuration into the data of the store, from the last inventory, without running Puppet')
  .option('--system <id>', 'write the data of this system only')
  .action(async (options: { system?: string }) => {
    const config = await loadConfig()
    const host = await detectHost({ machine: config.machine })
    const saved = await readInventory(inventoryFile(configFile()))
    if (!saved) throw new Error('no inventory yet, chade inventory makes one')
    const systems = (saved.provisioning ?? []).map((one) => one.system).filter((one) => options.system === undefined || one === options.system)
    // names the cause and the next step, because a new inventory alone does not install Puppet
    if (systems.length === 0) throw new Error(`the last inventory found no Puppet with the module devpro-workstation on ${options.system ?? 'any system'}: chade setup gives the line that installs the module, then chade inventory finds it`)
    for (const system of systems) {
      // reads the inventory again for each system, because the write of one system updates the saved inventory
      const inventory = await readInventory(inventoryFile(configFile()))
      const engine = inventory?.provisioning?.find((one) => one.system === system)
      const commands = engine?.commands ?? []
      // gives the newer module first, because its versions change what the data can take
      const release = releaseLines(engine?.release)
      let change: DataChange
      try {
        change = checkDataChange(inventory, { system })
      } catch (error) {
        // tells why without a failure, and still gives the commands, because data written before may not be applied yet
        log.info([`${system}: ${(error as Error).message}`, ...release, ...runLines(commands)].join('\n'))
        continue
      }
      log.info([`${system}: ${await provision(config, host, change)}`, ...release, ...runLines(change.provisioning.commands)].join('\n'))
    }
  })

program
  .command('fetch')
  .description('Fetch the git repositories of the repos folders, the first ones one at a time until one is fetched, then side by side, and stop at Ctrl+C')
  .argument('[paths...]', 'paths of repositories, as the web interface lists them, all of them when none is given')
  .option('--system <id>', 'fetch the repositories of this system only')
  .action(async (paths: string[], options: { system?: string }) => {
    const config = await loadConfig()
    const host = await detectHost({ machine: config.machine })
    const { jobs, unknown } = await selectRepositories(await repositoryRoots(config, host), options.system, paths.length > 0 ? paths : undefined)
    if (unknown.length > 0) throw new Error(`${unknown.join(', ')} ${unknown.length === 1 ? 'is not a repository' : 'are not repositories'} under the repos folders`)
    // stops the fetches at the first Ctrl+C and still gives the report, and lets a second Ctrl+C end chade at once
    const controller = new AbortController()
    const cancel = (): void => controller.abort()
    process.once('SIGINT', cancel)
    const results = await fetchRepositories(jobs, run, { signal: controller.signal, onResult: (result) => console.error(`${result.outcome.padEnd(11)} ${result.system} ${result.name}`) })
    process.off('SIGINT', cancel)
    log.info(fetchReport(results))
    if (results.some((result) => result.outcome !== 'fetched')) process.exitCode = 1
  })

// deduplicates server background jobs so manual page triggers and daily schedules share one run at a time
function work(host: Host): { report: () => Promise<Report>; disk: () => Promise<Disk>; scan: () => Promise<Scan>; alerts: () => Promise<Alert[]>; hourly: () => Promise<Alert[]>; inventory: () => Promise<Inventory> } {
  return {
    report: single(async () => measureReport(await loadConfig(), host)),
    disk: single(async () => measureWholeDisk(host)),
    scan: single(async () => scanMachine(await loadConfig(), host, {})),
    alerts: single(async () => check(host, true)),
    hourly: single(async () => check(host, false)),
    inventory: single(async () => makeInventory(await loadConfig(), host)),
  }
}

// updates the saved inventory too, so that the page shows the new data before the next inventory
async function provision(config: Config, host: Host, change: DataChange): Promise<string> {
  const system = host.systems.find((one) => one.id === change.provisioning.system)
  if (!system) throw new Error(`${change.provisioning.system} is not a system of this machine`)
  const output = await writePuppetData(puppetFiles(requireStore(config), host.machine, system.id), change)
  const file = inventoryFile(configFile())
  const saved = await readInventory(file)
  if (saved) await saveInventory(file, applyData(saved, change))
  return output
}

// wires API and action routes for the configured repositories and store
function routes(host: Host, runs: ReturnType<typeof work>): { api: ReturnType<typeof createApi>; actions: ReturnType<typeof createActions> } {
  const options = {
    version,
    machine: host.machine,
    roots: async () => repositoryRoots(await loadConfig(), host),
    store: async () => (await loadConfig()).store,
    report: runs.report,
    savedReport: async () => readReport(reportFile(configFile())),
    disk: runs.disk,
    savedDisk: async () => readDisk(diskFile(configFile())),
    scan: {
      read: readWholeScan,
      run: runs.scan,
    },
    alerts: { read: readAlerts, run: runs.alerts },
    inventory: {
      read: async () => readInventory(inventoryFile(configFile())),
      run: runs.inventory,
    },
    compliance: async () => checkCompliance(await loadConfig(), host),
    logs: async () => readActivity(activityFile(configFile())),
    istarci: async () => istarciServer(homedir()),
    provision: async (change: DataChange) => provision(await loadConfig(), host, change),
    run,
  }
  return { api: createApi(options), actions: createActions(options) }
}

// parses the --port option or falls back to the default port
function portOf(value: string | undefined): number {
  const port = value === undefined ? DEFAULT_PORT : Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port ${value} is not a port number`)
  return port
}

// returns the running daemon, starting one if absent or replacing one started by another chade version
async function ensureDaemon(port: string | undefined): Promise<{ state: DaemonState; started: boolean }> {
  const file = configFile()
  await loadConfig()
  const running = await runningDaemon(file)
  if (running?.version === version) return { state: running, started: false }
  if (running) await stopDaemon(file)
  return { state: await startDaemon(file, portOf(port)), started: true }
}

program
  .command('ui')
  .description('Open the web interface in the browser, starting its server in the background when it is not running')
  .option('--port <number>', `port a server started by this command listens on, ${DEFAULT_PORT} by default`)
  .option('--no-open', 'print the address without opening the browser')
  .action(async (options: { port?: string; open: boolean }) => {
    const { state, started } = await ensureDaemon(options.port)
    log.info(`${started ? 'Started the server' : 'The server is running'} on ${state.address}, chade daemon stop stops it`)
    // prints the sign-in URL only to the user's terminal and never to a log file because it carries the bearer token
    log.info(`Address that signs in: ${signInUrl(state)}`)
    if (!options.open) return
    const host = await detectHost({ machine: (await loadConfig()).machine })
    if (!(await openBrowser(signInUrl(state), host, run))) log.warn('no browser could be opened, the address above opens the interface')
  })

const daemon = program.command('daemon').description('The server of the web interface, a background process of this user')

daemon
  .command('start')
  .description('Start the server in the background, when it is not running')
  .option('--port <number>', `port to listen on, ${DEFAULT_PORT} by default`)
  .action(async (options: { port?: string }) => {
    const { state, started } = await ensureDaemon(options.port)
    log.info(`${started ? 'Started the server' : 'The server is already running'} on ${state.address}, chade ui opens it`)
  })

daemon
  .command('stop')
  .description('Stop the server')
  .action(async () => {
    const state = await stopDaemon(configFile())
    log.info(state ? `Stopped the server of ${state.address}` : 'The server is not running')
  })

daemon
  .command('status')
  .description('Tell whether the server is running, exit code 1 when it is not')
  .action(async () => {
    const state = await runningDaemon(configFile())
    log.info(state ? `The server is running on ${state.address} since ${state.startedAt}, version ${state.version}, process ${state.pid}` : 'The server is not running')
    if (!state) process.exitCode = 1
  })

daemon
  .command('run')
  .description('Run the server in this terminal, until Ctrl+C, which is what start runs in the background')
  .option('--port <number>', `port to listen on, ${DEFAULT_PORT} by default`)
  .action(async (options: { port?: string }) => {
    const file = configFile()
    const host = await detectHost({ machine: (await loadConfig()).machine })
    // disables interactive git terminal prompts because the background server has no terminal
    process.env.GIT_TERMINAL_PROMPT = '0'
    // resolves dist/ui relative to the CLI entry point so source runs and bundled installs find the same UI files
    const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'ui')
    const runs = work(host)
    if (!existsSync(join(uiDir, 'index.html'))) throw new Error(`the web interface is not built in ${uiDir}, npm run build builds it`)
    const server = await startServer({
      port: portOf(options.port),
      uiDir,
      // reads config on each request so newly added repos folders appear without restarting the daemon
      ...routes(host, runs),
    })
    await writeState(file, { pid: process.pid, address: server.address, token: server.token, version, startedAt: new Date().toISOString() })
    const stop = () => {
      void removeState(file).then(() => exitWith(0))
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    log.info(`chade serves ${host.machine} on ${server.address}`)
    // reads daily at server startup because changing daily takes effect on the next server start
    if ((await loadConfig()).daily !== false) {
      const say = (line: string): void => log.info(`${new Date().toISOString()} ${line}`)
      // schedules alerts separately so urgent checks do not wait behind a long scan
      startDaily([{ name: 'alerts', every: HOURLY_MS, last: async () => (await readWatch(watchFile(file)))?.date, run: runs.hourly }], say)
      startDaily(
        [
          { name: 'scan', last: async () => (await readScan(scanFile(file)))?.date, run: runs.scan },
          // runs inventory after scan so updates reflect newly found vulnerabilities
          { name: 'inventory', last: async () => (await readInventory(inventoryFile(file)))?.date, run: runs.inventory },
          { name: 'report', last: async () => (await readReport(reportFile(file)))?.date, run: runs.report },
          { name: 'disk', last: async () => (await readDisk(diskFile(file)))?.date, run: runs.disk },
        ],
        say,
      )
    }
  })

try {
  await program.parseAsync()
} catch (error) {
  console.error(`chade: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
