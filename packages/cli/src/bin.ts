import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { checkDataChange, createActions, createApi, fetchReport, fetchRepositories, selectRepositories, startServer, type DataChange, type Inventory } from '@chade/daemon'
import { Command } from 'commander'
import { activityFile, logged, readActivity, type Progress } from './activity.js'
import { planCleanup, renderPlan, runCleanup } from './clean.js'
import { DEFAULT_PORT, removeState, runningDaemon, signInUrl, startDaemon, stopDaemon, writeState, type DaemonState } from './daemon.js'
import { configPath, DEFAULT_SCAN, initialConfig, parseConfig, type Config } from './config.js'
import { single, startDaily } from './daily.js'
import { diff } from './diff.js'
import { addToConfig, getFromConfig, normalizePath, removeFromConfig, setInConfig, unsetInConfig, CONFIG_KEYS, type EditContext } from './config-edit.js'
import { discover, type Discovery } from './discover.js'
import { run, runInherit } from './exec.js'
import { inventory, inventoryFile, readInventory, renderInventory, saveInventory } from './inventory.js'
import { istarciServer } from './istarci.js'
import { openBrowser } from './open.js'
import { expandHome } from './paths.js'
import { diskUsage, formatBytes, readReport, renderReport, report, reportFile, type Report } from './report.js'
import { applyData, installLine, moduleLines, MODULE_REPOSITORY, puppetFiles, releaseLines, runLines, writePuppetData } from './puppet.js'
import { Registries } from './registries.js'
import { repositoryRoots } from './roots.js'
import { countsOf, imageListsFolder, readScan, renderScan, saveScan, scan, scanFile, type Scan } from './scan.js'
import { snapshot, type Logger } from './snapshot.js'
import { git, repositoryRoot } from './store.js'
import { detectHost, systemKinds, type Host } from './system.js'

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

const NEXT_STEPS = [
  'Next:',
  '  chade snapshot   commits the first snapshot of this machine into the store',
  '  chade ui         opens the web interface',
  'chade config show prints the configuration, and chade config add adds a file or a folder to it.',
].join('\n')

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

program
  .command('init')
  .description('Create the store, a git repository, find the configuration files and the folders of git repositories of this machine, and write the configuration')
  .requiredOption('--store <path>', 'folder the snapshots are written to, a git repository or a folder in one')
  .option('--yes', 'add what is found to the configuration without asking')
  .option('--force', 'overwrite an existing configuration')
  .action(async (options: { store: string; yes?: boolean; force?: boolean }) => {
    const file = configFile()
    // This check prevents damage to other files when the path is incorrect.
    if (!/\.ya?ml$/i.test(file)) throw new Error(`${file} is not a .yml or .yaml file`)
    if (existsSync(file) && !options.force) throw new Error(`${file} already exists, chade config show prints it, and --force writes a new one`)
    const store = resolve(expandHome(options.store, home))
    const root = await repositoryRoot(run, store)
    if (root) {
      await mkdir(store, { recursive: true })
      log.info(root === store ? `Using the git repository ${root} as the store` : `Using ${store} as the store, in the git repository ${root}`)
    } else {
      if (existsSync(store) && readdirSync(store).length > 0) throw new Error(`${store} is neither empty nor in a git repository, --store chooses another folder`)
      await mkdir(store, { recursive: true })
      await git(run, store, ['init', '--quiet', '--initial-branch=main'])
      log.info(`Created the store ${store}, a new git repository, where each snapshot is a commit`)
    }
    const text = await withDiscoveries(initialConfig(normalizePath(store, editContext()), systemKinds()), Boolean(options.yes))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
    log.info(`Wrote ${file}`)
    log.info('The store keeps details of the system: its remote, if any, stays private.')
    log.info(NEXT_STEPS)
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
    log.info(result.commit ? `Committed ${result.commit} in ${config.store}` : 'No change since the last snapshot')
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
  // a path of the other system, or one with a variable of Windows, is not read here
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
  .option('--command <command>', 'command of a custom inventory or of a custom cleanup step, with its name as the value')
  .option('--github <repository>', 'repository on GitHub, owner/name, of a tool of inventory.tools')
  .action(async (key: string, values: string[], options: { command?: string; github?: string }) => {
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
    if (key === 'store') {
      if (values.length !== 1) throw new Error('store takes one value')
      const store = resolve(expandHome(values[0], home))
      // keeps chade snapshot working, which commits into the store
      if (!(await repositoryRoot(run, store))) throw new Error(`${store} is in no git repository, chade init --force --store ${values[0]} creates a new store`)
    }
    await writeConfigText(setInConfig(await readConfigText(), key, values, editContext()))
    const shown = values.length > 0 ? values.join(', ') : 'an empty list'
    log.info(`Set ${key} to ${shown}`)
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
    // The report needs no store, so it also runs before chade init.
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = await measureReport(config, host)
    log.info(options.json ? JSON.stringify(result, null, 2) : renderReport(result))
  })

// Measures the report and saves it, for the interface to show the last one at once.
async function measureReport(config: Config | undefined, host: Host): Promise<Report> {
  return logged(activityFile(configFile()), 'report', () => saveReport(config, host))
}

async function saveReport(config: Config | undefined, host: Host): Promise<Report> {
  const result = await report(config, host, await readScan(scanFile(configFile())))
  const file = reportFile(configFile())
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(result, null, 2)}\n`)
  return result
}

interface ScanFlags {
  json?: boolean
  packages?: boolean
  images?: boolean
  offline?: boolean
}

// Scans the disk and saves what it found, for chade report and the interface to read.
async function scanMachine(config: Config | undefined, host: Host, flags: ScanFlags, terminal?: Progress): Promise<Scan> {
  return logged(activityFile(configFile()), 'scan', (progress) => scanAndSave(config, host, flags, progress), terminal)
}

async function scanAndSave(config: Config | undefined, host: Host, flags: ScanFlags, progress: Progress): Promise<Scan> {
  const settings = config?.scan ?? DEFAULT_SCAN
  // Naming a part reads that part alone, whatever the configuration skips.
  const named = flags.packages || flags.images
  const file = scanFile(configFile())
  const previous = await readScan(file)
  const packages = named ? Boolean(flags.packages) : !settings.skip.includes('packages')
  const images = named ? Boolean(flags.images) : !settings.skip.includes('images')
  const result = await scan(config, host, { packages, images, offline: Boolean(flags.offline), unusedDays: settings.unusedDays, lists: imageListsFolder(file), log: progress })
  // A part left out keeps what the last scan found of it.
  const kept = (previous?.places ?? []).filter((place) => (place.kind === 'image' ? !images : !packages))
  result.places.push(...kept)
  await mkdir(dirname(file), { recursive: true })
  await saveScan(file, result)
  return result
}

program
  .command('scan')
  .description('Read what is installed on the disk, packages and container images, for vulnerabilities, malicious packages and what nothing uses, without changing anything')
  .option('--json', 'print the scan as JSON')
  .option('--packages', 'read the packages only')
  .option('--images', 'read the container images only')
  .option('--offline', 'download no database, and read those already on the machine')
  .action(async (options: ScanFlags) => {
    // The scan needs no store, so it also runs before chade init.
    const config = existsSync(configFile()) ? await loadConfig() : undefined
    const host = await detectHost({ machine: config?.machine })
    const result = await scanMachine(config, host, options, options.json ? undefined : (line) => console.error(`${new Date().toLocaleTimeString()} ${line}`))
    log.info(options.json ? JSON.stringify(result, null, 2) : renderScan(result))
    // A malicious package may have run at its install already, which a script running the scan must not miss.
    if (countsOf(result).malicious > 0) process.exitCode = 1
  })

// Makes the inventory and saves it, for the interface to show it.
async function makeInventory(config: Config | undefined, host: Host, terminal?: Progress): Promise<Inventory> {
  return logged(activityFile(configFile()), 'inventory', (progress) => listAndSave(config, host, progress), terminal)
}

async function listAndSave(config: Config | undefined, host: Host, progress: Progress): Promise<Inventory> {
  const result = await inventory(config, host, { scan: await readScan(scanFile(configFile())), log: progress })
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

program
  .command('clean')
  .description('Run the clean-up steps the configuration lists, after showing them and a confirmation')
  .option('--dry-run', 'show the steps and their commands, without running them')
  .option('--yes', 'run without asking, for a timer or a script')
  .action(async (options: { dryRun?: boolean; yes?: boolean }) => {
    const config = await loadConfig()
    if (config.cleanup.length === 0) throw new Error('cleanup lists no step, chade report says which ones are worth it, and chade config add cleanup <step> adds one')
    const host = await detectHost({ machine: config.machine })
    const planned = await planCleanup(config.cleanup, host, process.getuid?.() === 0)
    log.info(`Clean-up of ${host.machine}:\n${renderPlan(planned)}`)
    const runnable = planned.filter((step) => !step.skipped)
    if (options.dryRun || runnable.length === 0) return
    if (!options.yes) {
      // A script without a terminal cannot answer, and a step that removes data never runs on a guess.
      if (!process.stdin.isTTY) throw new Error('no terminal to confirm the clean-up, --yes runs it without asking')
      if (!(await confirm(`Run ${runnable.length} step(s)?`, false))) return log.info('Nothing was run')
    }
    const disk = process.platform === 'win32' ? 'C:\\' : '/'
    const before = await diskUsage(disk)
    const result = await runCleanup(planned, runInherit, log.info)
    const after = await diskUsage(disk)
    const failures = result.failed.length > 0 ? `, ${result.failed.join(', ')} failed` : ''
    log.info(`\n${result.ran.length} step(s) ran${failures}`)
    if (before && after) log.info(`Free space on ${disk}: ${formatBytes(before.available)} before, ${formatBytes(after.available)} after`)
    if (result.failed.length > 0) process.exitCode = 1
  })

// The report, the scan and the inventory of the server, one run of each at a time, which the page and the daily run share.
function work(host: Host): { report: () => Promise<Report>; scan: () => Promise<Scan>; inventory: () => Promise<Inventory> } {
  return {
    report: single(async () => measureReport(await loadConfig(), host)),
    scan: single(async () => scanMachine(await loadConfig(), host, {})),
    inventory: single(async () => makeInventory(await loadConfig(), host)),
  }
}

// updates the saved inventory too, so that the page shows the new data before the next inventory
async function provision(config: Config, host: Host, change: DataChange): Promise<string> {
  const system = host.systems.find((one) => one.id === change.provisioning.system)
  if (!system) throw new Error(`${change.provisioning.system} is not a system of this machine`)
  const output = await writePuppetData(puppetFiles(config.store, host.machine, system.id), change)
  const file = inventoryFile(configFile())
  const saved = await readInventory(file)
  if (saved) await saveInventory(file, applyData(saved, change))
  return output
}

// The routes of the server over the repositories and the store of the configuration.
function routes(host: Host, runs: ReturnType<typeof work>): { api: ReturnType<typeof createApi>; actions: ReturnType<typeof createActions> } {
  const options = {
    version,
    machine: host.machine,
    roots: async () => repositoryRoots(await loadConfig(), host),
    store: async () => (await loadConfig()).store,
    report: runs.report,
    savedReport: async () => readReport(reportFile(configFile())),
    scan: {
      read: async () => readScan(scanFile(configFile())),
      run: runs.scan,
    },
    inventory: {
      read: async () => readInventory(inventoryFile(configFile())),
      run: runs.inventory,
    },
    logs: async () => readActivity(activityFile(configFile())),
    istarci: async () => istarciServer(homedir()),
    provision: async (change: DataChange) => provision(await loadConfig(), host, change),
    run,
  }
  return { api: createApi(options), actions: createActions(options) }
}

// A port the option names, or the usual one.
function portOf(value: string | undefined): number {
  const port = value === undefined ? DEFAULT_PORT : Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port ${value} is not a port number`)
  return port
}

// The running server, started when there is none, and replaced when another version of chade started it.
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
    // The address holds the token, which the terminal of the user is the place for, and no log file.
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
    // A git command that would ask for a password in a terminal fails instead, as the server has none to ask in.
    process.env.GIT_TERMINAL_PROMPT = '0'
    // The interface is built beside the bundle, which a run from the sources reaches the same way.
    const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'ui')
    const runs = work(host)
    if (!existsSync(join(uiDir, 'index.html'))) throw new Error(`the web interface is not built in ${uiDir}, npm run build builds it`)
    const server = await startServer({
      port: portOf(options.port),
      uiDir,
      // The configuration is read at each call, so a folder added to repos shows without a restart.
      ...routes(host, runs),
    })
    await writeState(file, { pid: process.pid, address: server.address, token: server.token, version, startedAt: new Date().toISOString() })
    const stop = () => {
      void removeState(file).then(() => process.exit(0))
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    log.info(`chade serves ${host.machine} on ${server.address}`)
    // The daily runs follow the configuration read at start, as a change of daily applies with the next server.
    if ((await loadConfig()).daily !== false) {
      startDaily(
        [
          { name: 'scan', last: async () => (await readScan(scanFile(file)))?.date, run: runs.scan },
          // After the scan, as it uses what the scan found.
          { name: 'inventory', last: async () => (await readInventory(inventoryFile(file)))?.date, run: runs.inventory },
          { name: 'report', last: async () => (await readReport(reportFile(file)))?.date, run: runs.report },
        ],
        (line) => log.info(`${new Date().toISOString()} ${line}`),
      )
    }
  })

try {
  await program.parseAsync()
} catch (error) {
  console.error(`chade: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
