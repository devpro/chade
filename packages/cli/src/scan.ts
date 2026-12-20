import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix, win32 } from 'node:path'
import { countsOf, findRepositories, SEVERITIES, WINDOWS_UPDATE, type Finding, type Place, type Reread, type Root, type Scan, type Skipped, type ToolUse } from '@chade/daemon'
import { seconds, type Progress } from './activity.js'
import type { Config } from './config.js'
import { docsPointer } from './docs.js'
import { NOT_FOUND, type Run } from './exec.js'
import { GRYPE_OFFLINE, grypeListArgs, readGrype } from './grype.js'
import { scanImages } from './images.js'
import { mergeFindings, packageKey } from './merge.js'
import { cycloneDx, OSV_FOUND, osvArgs, osvFilter, purlOf, readOsvOutput, type OsvSource } from './osv.js'
import { linuxSide, machineTargets, readInstalled, repositoryTargets, windowsSide, type Side, type Target } from './places.js'
import type { Fetch } from './registries.js'
import { folderSize, formatBytes } from './report.js'
import { repositoryRoots } from './roots.js'
import type { Host } from './system.js'
import { aptPlace, cvrfMonths, loadMsrc, readAptUpgradable, readWindowsUpdates, WINDOWS_UPDATE_SCRIPT, windowsPlace } from './systemupdates.js'
import { findTool, SCANNERS, type Scanner, type Tool } from './tools.js'
import { readTrivy, trivyDatabaseArgs, trivyFolderArgs, trivyListArgs } from './trivy.js'

export { countsOf, type Scan }

export interface ScanOptions {
  packages: boolean
  images: boolean
  // reads the security updates that the systems have not installed, left out unless asked
  updates?: boolean
  offline: boolean
  unusedDays: number
  // keeps the lists of the packages of the images in this folder
  lists?: string
  // keeps the advisories of Microsoft in this folder, for an offline scan
  msrc?: string
  fetch?: Fetch
  now?: number
  log?: (line: string) => void
}

// A command line of Windows holds 32,767 characters, so the folders go to osv-scanner a few dozen at a time.
const FOLDERS_PER_CALL = 40
const TOOL_TIMEOUT_MS = 30 * 60_000
// trivy reads one place per call, a few at a time.
const CONCURRENCY = 4

// The last scan, saved beside the configuration, as a scan takes minutes and the report and the interface read it.
export function scanFile(configFile: string): string {
  return join(dirname(configFile), 'scan.json')
}

// The lists of the packages of the images, beside the scan.
export function imageListsFolder(configFile: string): string {
  return join(dirname(configFile), 'image-lists')
}

// keeps the advisories of Microsoft beside the scan, for a scan without a network
export function msrcFolder(configFile: string): string {
  return join(dirname(configFile), 'msrc')
}

export async function readScan(file: string): Promise<Scan | undefined> {
  let value: Scan
  try {
    value = JSON.parse(await readFile(file, 'utf8')) as Scan
  } catch {
    return undefined
  }
  // A scan saved before the scanners were recorded reads as one that names none.
  value.tools ??= []
  for (const place of value.places) {
    place.tools ??= []
    for (const finding of place.findings) finding.tools ??= []
  }
  return value
}

export async function saveScan(file: string, value: Scan): Promise<void> {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`)
}

// The scanners of a system for a part, each said as found with its version or not installed.
async function scannersOf(host: Host, side: Side, part: ToolUse['part'], uses: ToolUse[]): Promise<Tool[]> {
  const found: Tool[] = []
  for (const name of SCANNERS) {
    const tool = await findTool(host, side, name)
    if (tool) found.push(tool)
    uses.push({ system: side.system.id, part, tool: name, ...(tool ? { version: tool.version } : { problem: 'not installed' }) })
  }
  return found
}

function noScanner(side: Side, part: string): Skipped {
  return { system: side.system.id, part, reason: `none of ${SCANNERS.join(', ')} is installed on ${side.windows ? 'Windows' : 'Linux'}`, guide: 'installing-the-scanners' }
}

// Each part of the scan adds its results here.
type Gathered = Pick<Scan, 'places' | 'skipped' | 'tools'>

export async function sidesOf(host: Host, gathered: Gathered): Promise<Side[]> {
  const sides: Side[] = []
  for (const system of host.systems) {
    if (system.kind === 'linux') {
      sides.push(linuxSide(system, host.home, process.env))
      continue
    }
    if (!host.windows) continue
    const side = await windowsSide(system, host.windows)
    if (side) sides.push(side)
    else gathered.skipped.push({ system: system.id, part: 'packages', reason: 'USERPROFILE of Windows cannot be read' })
  }
  return sides
}

async function scanPackages(host: Host, side: Side, roots: Root[], options: ScanOptions, now: number, gathered: Gathered): Promise<void> {
  const tools = await scannersOf(host, side, 'packages', gathered.tools)
  if (tools.length === 0) {
    gathered.skipped.push(noScanner(side, 'packages'))
    return
  }
  const targets = await machineTargets(side, process.version)
  for (const root of roots.filter((known) => known.system === side.system.id)) {
    const relatives = await findRepositories(root.folder).catch(() => [])
    targets.push(...(await repositoryTargets(side, root, relatives, { unusedDays: options.unusedDays, now, run: host.run })))
  }
  options.log?.(`${side.system.id}: reading ${targets.length} place(s) with ${tools.map((tool) => tool.name).join(', ')}`)
  const problems = await readTargets(host.run, tools, side, targets, options.offline, (line) => options.log?.(`${side.system.id}: ${line}`))
  for (const [name, problem] of problems) {
    const use = gathered.tools.find((one) => one.system === side.system.id && one.part === 'packages' && one.tool === name)
    if (use) use.problem = problem
  }
  gathered.places.push(...targets.map((one) => one.place).filter((place) => place.packages > 0 || place.findings.length > 0 || place.unused))
}

async function scanDocker(host: Host, side: Side, options: ScanOptions, gathered: Gathered): Promise<void> {
  const tools = await scannersOf(host, side, 'images', gathered.tools)
  options.log?.(`${side.system.id}: reading the images of Docker with ${tools.map((tool) => tool.name).join(', ') || 'no scanner'}`)
  const result = await scanImages(host.run, {
    system: side.system.id,
    offline: options.offline,
    tools,
    log: options.log,
    lists: options.lists,
  })
  for (const [name, problem] of result.problems) {
    const use = gathered.tools.find((one) => one.system === side.system.id && one.part === 'images' && one.tool === name)
    if (use) use.problem = problem
  }
  gathered.places.push(...result.places)
  if (result.skipped) gathered.skipped.push({ system: side.system.id, part: 'images', reason: result.skipped })
  else if (tools.length === 0) {
    const skip = noScanner(side, 'images')
    gathered.skipped.push({ ...skip, reason: `the images are listed without their vulnerabilities, as ${skip.reason}` })
  }
}

export async function scan(config: Config | undefined, host: Host, options: ScanOptions): Promise<Scan> {
  const now = options.now ?? Date.now()
  const gathered: Gathered = { places: [], tools: [], skipped: [] }
  const sides = await sidesOf(host, gathered)
  if (options.packages) {
    const roots = config ? await repositoryRoots(config, host) : []
    for (const side of sides) await scanPackages(host, side, roots, options, now, gathered)
  }
  // Windows and WSL use the same Docker Desktop engine.
  // Thus, only one system reads the images: Linux if it is available.
  const docker = sides.find((one) => !one.windows) ?? sides[0]
  if (options.images && docker) await scanDocker(host, docker, options, gathered)
  if (options.updates) for (const side of sides) await (side.windows ? scanWindowsUpdate(host, side, options, gathered) : scanApt(host, side, now, gathered))
  options.log?.('measuring what nothing uses')
  await measureUnused(host, sides, gathered.places)
  return { machine: host.machine, date: new Date(now).toISOString(), ...gathered }
}

// ─── Places read again ──────────────────────────────────────────────────────

// What is to be read of a place of an earlier scan, undefined when the place is gone.
async function targetAgain(side: Side, place: Place, machine: () => Promise<Target[]>): Promise<Target | undefined> {
  const local = await side.local(place.path)
  if (!existsSync(local)) return undefined
  const fresh: Place = { ...place, packages: 0, findings: [], notes: [], tools: [] }
  if (place.kind === 'repository') return { place: fresh, ...(await readInstalled(place.path, local)) }
  const known = (await machine()).find((one) => one.place.path === place.path)
  if (!known) throw new Error(`${place.label} is no longer a place that the scan reads`)
  return { ...known, place: fresh }
}

// An image never changes under its ID, so only its removal ends what it raises.
async function imageGone(run: Run, id: string): Promise<boolean> {
  const result = await run('docker', ['image', 'inspect', '--format', '{{.Id}}', id])
  return result.code !== 0 && /no such image/i.test(result.stderr)
}

// Why the new reading of a place cannot replace the old one, as a scanner that did not read would end the alerts it had raised.
function notReadBy(old: Place, fresh: Place, tools: Tool[], problems: Map<Scanner, string>): string | undefined {
  for (const name of old.tools as Scanner[]) {
    if (!tools.some((tool) => tool.name === name)) return `${name} is not installed`
    // grype has nothing to match in a place that holds no package any more, which is no failure
    if (problems.has(name) && !(name === 'grype' && fresh.packages === 0)) return `${name} ${problems.get(name)}`
  }
  return undefined
}

// The places still there to be read again, the others given to gone, or to skip with the reason.
async function targetsAgain(host: Host, side: Side, places: Place[], gone: (place: Place) => void, skip: (place: Place, reason: string) => void): Promise<Map<Place, Target>> {
  let known: Promise<Target[]> | undefined
  const machine = (): Promise<Target[]> => (known ??= machineTargets(side, process.version))
  const targets = new Map<Place, Target>()
  for (const place of places) {
    if (place.kind === 'image') {
      if (await imageGone(host.run, place.path)) gone(place)
      continue
    }
    try {
      const one = await targetAgain(side, place, machine)
      if (one) targets.set(place, one)
      else gone(place)
    } catch (error) {
      skip(place, error instanceof Error ? error.message : String(error))
    }
  }
  return targets
}

async function rereadSide(host: Host, side: Side, places: Place[], now: number, log: Progress, skipped: Skipped[]): Promise<Reread[]> {
  const system = side.system.id
  const done: Reread[] = []
  const add = ({ kind, path }: Place, place?: Place): number => done.push({ system, kind, path, date: new Date(now).toISOString(), ...(place ? { place } : {}) })
  const skip = (place: Place, reason: string): void => {
    skipped.push({ system, part: 'packages', reason: `${place.label} is not read again: ${reason}` })
    log(`${system}: ${place.label} is not read again: ${reason}`)
  }
  const targets = await targetsAgain(host, side, places, add, skip)
  if (targets.size === 0) return done
  const tools = await scannersOf(host, side, 'packages', [])
  log(`${system}: reading again ${targets.size} place(s) that raise an alert`)
  const problems = tools.length > 0 ? await readTargets(host.run, tools, side, [...targets.values()], false, (line) => log(`${system}: ${line}`)) : new Map<Scanner, string>()
  for (const [old, { place }] of targets) {
    const reason = notReadBy(old, place, tools, problems)
    if (reason) skip(old, reason)
    else add(old, place)
  }
  return done
}

// Reads again a few places of a scan, in seconds where the whole scan takes minutes.
export async function rereadPlaces(host: Host, sides: Side[], places: Place[], now: number, log: Progress, skipped: Skipped[]): Promise<Reread[]> {
  const done: Reread[] = []
  for (const side of sides) {
    const own = places.filter((place) => place.system === side.system.id)
    if (own.length > 0) done.push(...(await rereadSide(host, side, own, now, log, skipped)))
  }
  return done
}

// ─── The updates of the systems ────────────────────────────────────────────

// gives the last line a command wrote on its errors, or its exit code when it wrote none
const failureOf = (result: { code: number; stderr: string }): string => result.stderr.trim().split('\n').findLast((line) => line.trim() !== '')?.trim() ?? `exit code ${result.code}`

async function scanWindowsUpdate(host: Host, side: Side, options: ScanOptions, gathered: Gathered): Promise<void> {
  const system = side.system.id
  options.log?.(`${system}: asking Windows Update for the updates not installed`)
  const encoded = Buffer.from(WINDOWS_UPDATE_SCRIPT, 'utf16le').toString('base64')
  const result = await host.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { cwd: host.windows?.cwd(), timeoutMs: TOOL_TIMEOUT_MS })
  if (result.code !== 0) {
    gathered.skipped.push({ system, part: 'updates', reason: `Windows Update cannot be searched: ${failureOf(result)}` })
    return
  }
  const updates = readWindowsUpdates(result.stdout)
  gathered.tools.push({ system, part: 'updates', tool: WINDOWS_UPDATE })
  // reads the advisories only when an update is missing, as a month of them is about 20 MB
  const months = cvrfMonths(updates.map((one) => one.date))
  const folder = options.msrc
  const msrc = folder && months.length > 0 ? await loadMsrc(months, { folder, offline: options.offline, fetch: options.fetch ?? fetch }) : { index: {}, problems: [] }
  if (months.length > 0) gathered.tools.push({ system, part: 'updates', tool: 'MSRC', ...(msrc.problems.length > 0 ? { problem: msrc.problems.join('; ') } : {}) })
  gathered.places.push(windowsPlace(system, updates, msrc.index))
}

// gives the date apt last read its lists, as chade never runs apt update, which needs root
async function aptListsDate(): Promise<number | undefined> {
  const stamp = (await stat('/var/lib/apt/periodic/update-success-stamp').catch(() => undefined)) ?? (await stat('/var/lib/apt/lists').catch(() => undefined))
  return stamp?.mtimeMs
}

async function distributionName(): Promise<string> {
  const text = await readFile('/etc/os-release', 'utf8').catch(() => '')
  return /^NAME="?([^"\n]+)"?$/m.exec(text)?.[1] ?? 'Linux'
}

async function scanApt(host: Host, side: Side, now: number, gathered: Gathered): Promise<void> {
  const system = side.system.id
  const result = await host.run('apt', ['list', '--upgradable'], { env: { LC_ALL: 'C' } })
  if (result.code === NOT_FOUND) {
    gathered.skipped.push({ system, part: 'updates', reason: 'apt is not installed, and it is the one package manager of Linux read' })
    return
  }
  gathered.tools.push({ system, part: 'updates', tool: 'apt', ...(result.code === 0 ? {} : { problem: failureOf(result) }) })
  if (result.code !== 0) return
  gathered.places.push(aptPlace(system, await distributionName(), readAptUpgradable(result.stdout), await aptListsDate(), now))
}

// ─── Reading the places ────────────────────────────────────────────────────

// What the scanners found in one place, before the findings of one advisory are merged.
interface Reading {
  packages: Set<string>
  findings: Finding[]
  tools: Set<Scanner>
}

// A path as a key, the case of Windows aside.
function keyOf(side: Side, path: string): string {
  return side.windows ? path.replaceAll('\\', '/').toLowerCase() : path
}

export async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) await work(items[next++])
  }
  await Promise.all(Array.from({ length: size }, worker))
}

const lastLine = (text: string): string =>
  text
    .trim()
    .split('\n')
    .findLast((line) => !/^(Scanned|Scanning|Starting|End status|Loaded)/.test(line)) ?? ''

// Every place read by each scanner of the system, the problems of a scanner returned by its name.
async function readTargets(run: Run, tools: Tool[], side: Side, targets: Target[], offline: boolean, log: Progress): Promise<Map<Scanner, string>> {
  const problems = new Map<Scanner, string>()
  // The packages of a list are known before any scanner reads them, so grype matches them even alone.
  const readings = new Map<Target, Reading>(targets.map((one) => [one, { packages: new Set((one.list ?? []).map((pkg) => packageKey(purlOf(pkg), '', '', ''))), findings: [], tools: new Set() }]))
  // The lists are written once, where the tools of the system read them, and named by the index of their place.
  const temp = tools[0].temp
  const folder = await mkdtemp(join(temp.local, 'chade-scan-'))
  const systemPath = (name: string) => (side.windows ? win32 : posix).join(temp.system, basename(folder), name)
  try {
    const lists = new Map<string, Target>()
    for (const [index, one] of targets.entries()) {
      if (!one.list || one.list.length === 0) continue
      await writeFile(join(folder, `${index}.cdx.json`), cycloneDx(one.list.map(purlOf)))
      lists.set(systemPath(`${index}.cdx.json`), one)
    }
    for (const tool of tools.filter((one) => one.name !== 'grype')) {
      const start = Date.now()
      const problem = tool.name === 'osv-scanner' ? await readWithOsv(run, tool, side, targets, lists, readings, offline) : await readWithTrivy(run, tool, targets, lists, readings, offline)
      log(`packages, ${tool.name} ${problem ?? 'done'}, ${seconds(start)}`)
      if (problem) problems.set(tool.name, problem)
    }
    // grype matches what the others read against a database of its own, all the packages of the system in one list.
    const grype = tools.find((one) => one.name === 'grype')
    if (grype) {
      const start = Date.now()
      const problem = await matchWithGrype(run, grype, readings, join(folder, 'all.cdx.json'), systemPath('all.cdx.json'), offline)
      log(`packages, grype ${problem ?? 'done'}, ${seconds(start)}`)
      if (problem) problems.set('grype', problem)
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  for (const [one, reading] of readings) {
    one.place.packages = reading.packages.size
    one.place.findings = mergeFindings(reading.findings)
    one.place.tools = SCANNERS.filter((name) => reading.tools.has(name))
  }
  return problems
}

async function readWithOsv(run: Run, tool: Tool, side: Side, targets: Target[], lists: Map<string, Target>, readings: Map<Target, Reading>, offline: boolean): Promise<string | undefined> {
  const folders = targets.filter((one) => one.folder !== undefined)
  const calls: { folders: string[]; lists: string[] }[] = []
  for (let start = 0; start < folders.length; start += FOLDERS_PER_CALL) calls.push({ folders: folders.slice(start, start + FOLDERS_PER_CALL).map((one) => one.folder ?? ''), lists: [] })
  if (lists.size > 0) calls.push({ folders: [], lists: [...lists.keys()] })
  const listKeys = new Map([...lists].map(([path, one]) => [keyOf(side, path), one]))
  for (const call of calls) {
    const result = await run(tool.command, osvArgs({ ...call, offline }), { filter: osvFilter(), cwd: tool.cwd, timeoutMs: TOOL_TIMEOUT_MS })
    if (result.code !== 0 && result.code !== OSV_FOUND) return `exited with ${result.code}: ${lastLine(result.stderr)}`
    for (const source of readOsvOutput(result.stdout)) {
      const owner = listKeys.get(keyOf(side, source.path)) ?? ownerOf(side, source, folders)
      const reading = owner && readings.get(owner)
      if (!reading) continue
      for (const pkg of source.packages) reading.packages.add(pkg)
      reading.findings.push(...source.findings)
      reading.tools.add('osv-scanner')
    }
  }
  return undefined
}

// The folder a file osv-scanner read lies under, the deepest when two hold it.
function ownerOf(side: Side, source: OsvSource, folders: Target[]): Target | undefined {
  const key = keyOf(side, source.path)
  return folders
    .filter((one) => {
      const prefix = keyOf(side, one.folder ?? '')
      return key === prefix || key.startsWith(`${prefix}/`)
    })
    .sort((a, b) => (b.folder?.length ?? 0) - (a.folder?.length ?? 0))[0]
}

function trivyArgs(one: Target, list: string | undefined, offline: boolean): string[] | undefined {
  if (one.folder !== undefined) return trivyFolderArgs(one.folder, offline)
  return list ? trivyListArgs(list, offline) : undefined
}

async function readWithTrivy(run: Run, tool: Tool, targets: Target[], lists: Map<string, Target>, readings: Map<Target, Reading>, offline: boolean): Promise<string | undefined> {
  // A database that cannot be updated still reads, as it was.
  if (!offline) await run(tool.command, trivyDatabaseArgs(), { cwd: tool.cwd, timeoutMs: 90_000 })
  const listOf = new Map([...lists].map(([path, one]) => [one, path]))
  const failures: string[] = []
  await pool(targets, CONCURRENCY, async (one) => {
    const args = trivyArgs(one, listOf.get(one), offline)
    if (!args) return
    const result = await run(tool.command, args, { cwd: tool.cwd, timeoutMs: TOOL_TIMEOUT_MS })
    if (result.code !== 0) {
      failures.push(lastLine(result.stderr || result.stdout))
      return
    }
    const read = readTrivy(result.stdout)
    const reading = readings.get(one)
    if (!reading) return
    for (const pkg of read.packages) reading.packages.add(pkg)
    reading.findings.push(...read.findings)
    reading.tools.add('trivy')
  })
  return failures.length > 0 ? `${failures.length} place(s) not read: ${failures[0]}` : undefined
}

async function matchWithGrype(run: Run, tool: Tool, readings: Map<Target, Reading>, local: string, system: string, offline: boolean): Promise<string | undefined> {
  // A package lies in every place that holds it, and a list holds it once.
  const holders = new Map<string, Reading[]>()
  for (const reading of readings.values()) {
    for (const pkg of reading.packages) holders.set(pkg, [...(holders.get(pkg) ?? []), reading])
  }
  const purls = [...holders.keys()].filter((key) => key.startsWith('pkg:'))
  if (purls.length === 0) return 'nothing to match, as it matches the packages osv-scanner and trivy read'
  await writeFile(local, cycloneDx(purls))
  const result = await run(tool.command, grypeListArgs(system), { cwd: tool.cwd, timeoutMs: TOOL_TIMEOUT_MS, env: offline ? GRYPE_OFFLINE : undefined })
  if (result.code !== 0) return `exited with ${result.code}: ${lastLine(result.stderr || result.stdout)}`
  for (const { key, finding } of readGrype(result.stdout)) {
    for (const reading of holders.get(key) ?? []) reading.findings.push(finding)
  }
  for (const reading of readings.values()) if ([...reading.packages].some((pkg) => pkg.startsWith('pkg:'))) reading.tools.add('grype')
  return undefined
}

// ─── Sizes ─────────────────────────────────────────────────────────────────

// PowerShell measures a folder of Windows where du through /mnt/c would take minutes, and is given the paths as JSON so that no quoting is needed.
export function sizeScript(paths: string[]): string {
  const json = JSON.stringify(paths).replaceAll("'", "''")
  return [
    `$paths = '${json}' | ConvertFrom-Json`,
    '$sizes = @{}',
    'foreach ($path in $paths) { $sizes[$path] = [int64](Get-ChildItem -LiteralPath $path -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum }',
    '$sizes | ConvertTo-Json -Compress',
  ].join('\n')
}

async function measureWindows(host: Host, places: Place[]): Promise<void> {
  for (let start = 0; start < places.length; start += FOLDERS_PER_CALL) {
    const batch = places.slice(start, start + FOLDERS_PER_CALL)
    const encoded = Buffer.from(sizeScript(batch.map((place) => place.path)), 'utf16le').toString('base64')
    const result = await host.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { cwd: host.windows?.cwd(), timeoutMs: 600_000 })
    if (result.code !== 0) continue
    const sizes = JSON.parse(result.stdout.trim() || '{}') as Record<string, number>
    for (const place of batch) place.bytes = sizes[place.path]
  }
}

async function measureUnused(host: Host, sides: Side[], places: Place[]): Promise<void> {
  const unmeasured = places.filter((place) => place.unused && place.bytes === undefined)
  for (const side of sides) {
    const own = unmeasured.filter((place) => place.system === side.system.id)
    if (side.windows) await measureWindows(host, own)
    else for (const place of own) place.bytes = await folderSize(host, place.path)
  }
}

// ─── Reading ───────────────────────────────────────────────────────────────

// The terminal gives the gist, and --json and the Security page of chade ui list every finding.
const PLACES_SHOWN = 10

function levelsOf(findings: Finding[]): string {
  const levels = SEVERITIES.map((level) => [level, findings.filter((finding) => !finding.malicious && finding.severity === level).length] as const)
  return levels
    .filter(([, count]) => count > 0)
    .map(([level, count]) => `${count} ${level}`)
    .join(', ')
}

// The places with the most severe findings first, then the most of them.
function exposure(a: Place, b: Place): number {
  for (const level of SEVERITIES) {
    const difference = b.findings.filter((one) => one.severity === level).length - a.findings.filter((one) => one.severity === level).length
    if (difference !== 0) return difference
  }
  return 0
}

// A section without lines does not show its title.
function section(title: string, lines: string[]): string[] {
  return lines.length > 0 ? ['', title, ...lines] : []
}

function maliciousLines(places: Place[]): string[] {
  return places.flatMap((place) =>
    place.findings
      .filter((finding) => finding.malicious)
      .flatMap((finding) => [`  ${finding.package} ${finding.version}  ${finding.ids[0]}  ${finding.summary}`.trimEnd(), `    in ${place.label} (${place.system})`]),
  )
}

// gives one line for each update, as one update fixes every CVE it names
function updateLines(places: Place[]): string[] {
  return places
    .filter((place) => place.kind === 'system')
    .flatMap((place) => {
      const byUpdate = new Map<string, Finding[]>()
      for (const finding of place.findings) {
        const key = `${finding.fixed ?? ''} ${finding.package}`
        byUpdate.set(key, [...(byUpdate.get(key) ?? []), finding])
      }
      return [...byUpdate].map(([update, findings]) => {
        const levels = levelsOf(findings.filter((finding) => finding.severity !== 'unknown'))
        const name = place.label === WINDOWS_UPDATE ? update : `${findings[0].package} ${findings[0].fixed ?? ''}`
        return `  ${name.trim()} (${place.system}): ${levels || findings[0].summary}`
      })
    })
}

function exposedLines(places: Place[]): string[] {
  const exposed = places.filter((place) => place.kind !== 'system' && place.findings.some((finding) => !finding.malicious)).toSorted(exposure)
  const lines = exposed.slice(0, PLACES_SHOWN).map((place) => {
    const packages = place.packages > 0 ? ` in ${place.packages} package(s)` : ''
    return `  ${place.label} (${place.system}): ${levelsOf(place.findings)}${packages}`
  })
  if (exposed.length > PLACES_SHOWN) lines.push(`  and ${exposed.length - PLACES_SHOWN} more place(s) with a known vulnerability`)
  return lines
}

function unusedLines(places: Place[]): string[] {
  const unused = places.filter((place) => place.unused).toSorted((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
  const lines = unused.slice(0, PLACES_SHOWN).flatMap((place) => {
    const size = place.bytes === undefined ? '' : `, ${formatBytes(place.bytes)}`
    return [`  ${place.label} (${place.system})${size}, ${place.unused?.reason}`, `    ${place.unused?.command}`]
  })
  const rest = unused.slice(PLACES_SHOWN)
  if (rest.length > 0) lines.push(`  and ${rest.length} more, ${formatBytes(rest.reduce((sum, place) => sum + (place.bytes ?? 0), 0))}`)
  return lines
}

function useText(use: ToolUse): string {
  const name = [use.tool, use.version].filter(Boolean).join(' ')
  return use.problem ? `${name} (${use.problem})` : name
}

// The scanners find different problems.
// Thus, the user must know which scanners ran, and which are not installed or failed.
function scannerLines(uses: ToolUse[]): string[] {
  const keyOfUse = (use: ToolUse): string => `${use.system} ${use.part}`
  const keys = [...new Set(uses.map(keyOfUse))]
  return keys.map((key) => {
    const group = uses.filter((use) => keyOfUse(use) === key)
    return `  ${key}: ${group.map(useText).join(', ')}`
  })
}

export function renderScan(value: Scan): string {
  const { places } = value
  const counts = countsOf(value)
  const notes = places.flatMap((place) => place.notes.map((note) => `  ${place.label} (${place.system}): ${note}`))
  const skipped = value.skipped.flatMap((skip) => {
    const line = `  ${skip.system} ${skip.part}: ${skip.reason}`
    return skip.guide ? [line, `    ${docsPointer('scan', skip.guide)}`] : [line]
  })
  return [
    `${value.machine}, ${value.date.slice(0, 16).replace('T', ' ')} UTC`,
    `${places.length} place(s), ${counts.malicious} malicious package(s), ${levelsOf(places.flatMap((place) => place.findings)) || 'no known vulnerability'}`,
    ...section('Malicious, removed rather than updated, as they may have run at their install', maliciousLines(places)),
    ...section('Security updates not installed', updateLines(places)),
    ...section('Most exposed', exposedLines(places)),
    ...section('Notes', notes),
    ...section(`Unused, ${formatBytes(counts.unusedBytes)}`, unusedLines(places)),
    ...section('Scanners', scannerLines(value.tools ?? [])),
    ...section('Skipped', skipped),
    '',
    'Every finding: chade scan --json, or the Security page of chade ui',
  ].join('\n')
}
