import { compareVersions } from './scan.js'

// The tools of the machine and the dependencies of its repositories, with the newest version of each one.

export type ToolSource = 'apt' | 'direct' | 'nvm' | 'npm' | 'winget' | 'repository'

export interface InstalledTool {
  system: string
  name: string
  // Absent when neither the file nor its command gives a version.
  version?: string
  source: ToolSource
  // The path of the file, or the name of the package when a package manager owns it.
  path?: string
  package?: string
  latest?: string
  // The page of the release.
  url?: string
  command?: string
  // Another copy comes first on the PATH, so this one does not run.
  shadowed?: boolean
  // Why the newest version is not known, or what to know before an update.
  note?: string
  // known gives the versions that the engine accepts for this tool, and stays absent when the engine accepts any version
  managed?: { engine: Engine; desired: string; known?: string[] }
}

export type Engine = 'puppet'

export interface ProvisioningRun {
  date: string
  status: string
  // keeps the mode, because the counts of a dry run are the changes still to do
  noop: boolean
  total: number
  changed: number
  failed: number
  engineVersion?: string
}

export interface Provisioning {
  system: string
  engine: Engine
  module?: string
  // tells which copy of the engine chade reads, as the engine itself gives it, with each path as the system writes it
  install?: { command: string; path: string; version: string; module: string; report: string }
  data: string
  // uses the separator of the system, because the inventory compares it with the paths of the tools
  // stays absent when the module does not give the folder of its tools
  bin?: string
  // gives the dry run first, and chade never runs them, because chade never changes the system
  commands: string[]
  desired: Record<string, string>
  // gives the versions that the module has a sha256 of for the platform of the system
  known?: Record<string, string[]>
  // keeps the profiles of the data and of the configuration apart, so that the page shows a difference before a write
  profiles: string[]
  wanted?: string[]
  // tells that the engine does not read the data, a file written by hand without the configuration that chade writes beside it
  unread?: boolean
  run?: ProvisioningRun
  istarci?: IstarciCheck
  // gives the newer release of the module and the line that installs it, which chade never runs, because chade never changes the system
  release?: { version: string; command: string }
}

// compares the binaries that IstarCI pins with the sha256 of the module, because a sha256 taken from the disk trusts whatever is there
export interface IstarciCheck {
  config: string
  notes: { level: 'warning' | 'tip'; text: string }[]
}

export type DependencyKind = 'npm' | 'nuget' | 'image' | 'terraform'

export interface Dependency {
  system: string
  // The path of the repository, as its system writes it.
  repository: string
  repositoryName: string
  // The file that names the dependency, with / on all systems.
  file: string
  kind: DependencyKind
  name: string
  current: string
  latest?: string
  // The date of the newest version.
  date?: string
  // The registry has another image under the same tag.
  rebuilt?: boolean
  url?: string
  // How to update: a command, or a text to put in the file.
  command?: string
  replace?: string
  // The vulnerabilities of the last scan that the newest version fixes.
  fixes?: number
}

// Something that the inventory could not read.
export interface Problem {
  system?: string
  subject: string
  reason: string
}

export interface Inventory {
  machine: string
  date: string
  tools: InstalledTool[]
  dependencies: Dependency[]
  // The packages that apt can upgrade, and the date of the package lists.
  apt: { system: string; upgradable: number; date?: string }[]
  problems: Problem[]
  // stays absent without an engine, so that an inventory without Puppet does not change
  provisioning?: Provisioning[]
}

const CORE = /^v?(\d+(?:\.\d+)*)/

// True when the candidate is newer. A pre-release comes before its release.
export function isNewer(candidate: string, current: string): boolean {
  const left = CORE.exec(candidate)?.[1]
  const right = CORE.exec(current)?.[1]
  if (left === undefined || right === undefined) return false
  const order = compareVersions(left, right)
  return order !== 0 ? order > 0 : preRelease(current) && !preRelease(candidate)
}

export function preRelease(version: string): boolean {
  return /^v?\d+(?:\.\d+)*-/.test(version.split('+')[0])
}

export type Change = 'major' | 'minor' | 'patch' | 'rebuilt'

export function changeOf(current: string, latest: string): Change {
  // The number before the colon is the epoch of a Debian package, and not a part of the version.
  const parts = (version: string): string[] => (CORE.exec(version.replace(/^\d+:/, ''))?.[1] ?? '').split('.')
  const [left, right] = [parts(current), parts(latest)]
  if (left[0] !== right[0]) return 'major'
  return (left[1] ?? '0') === (right[1] ?? '0') ? 'patch' : 'minor'
}

export function toolOutdated(tool: InstalledTool): boolean {
  if (tool.version === undefined || tool.latest === undefined) return false
  // apt and winget have their own order of versions, and give a newest version only when it differs.
  return tool.source === 'apt' || tool.source === 'winget' ? tool.latest !== tool.version : isNewer(tool.latest, tool.version)
}

export function toolDrift(tool: InstalledTool): boolean {
  return tool.managed !== undefined && tool.version !== tool.managed.desired
}

// compares with the data and not with the installed copy, because the data can already ask for the newest version before a run
// offers only a version that the engine accepts, because the run of the engine fails on another one
export function toolProposal(tool: InstalledTool): string | undefined {
  if (!tool.managed) return undefined
  const { desired, known } = tool.managed
  const candidates = known ?? (tool.latest === undefined ? [] : [tool.latest])
  let proposal: string | undefined
  for (const one of candidates) if (VERSION_FORM.test(one) && isNewer(one, desired) && (proposal === undefined || isNewer(one, proposal))) proposal = one
  return proposal
}

// tells that the data asks for a version that the engine refuses, a version written by hand for instance
export function toolRefused(tool: InstalledTool): boolean {
  return tool.managed?.known !== undefined && !tool.managed.known.includes(tool.managed.desired)
}

// accepts only digits and dots, because the version goes into a file that Puppet reads
export const VERSION_FORM = /^\d+(?:\.\d+){1,3}$/

// compares as sets, because the order of the profiles does not change what the engine installs
export function profilesDiffer(provisioning: Provisioning): boolean {
  const { profiles, wanted } = provisioning
  return wanted !== undefined && (wanted.length !== profiles.length || wanted.some((one) => !profiles.includes(one)))
}

export function dependencyOutdated(dependency: Dependency): boolean {
  return dependency.rebuilt === true || (dependency.latest !== undefined && dependency.latest !== dependency.current)
}

// The number of updates of one repository, and how many of them fix a known vulnerability.
export interface UpdateCount {
  system: string
  path: string
  count: number
  fixes: number
}

export function updateCounts(dependencies: Dependency[]): UpdateCount[] {
  const counts = new Map<string, UpdateCount>()
  for (const { system, repository: path, fixes } of dependencies.filter(dependencyOutdated)) {
    const known = counts.get(`${system}\n${path}`) ?? { system, path, count: 0, fixes: 0 }
    known.count++
    if (fixes) known.fixes++
    counts.set(`${system}\n${path}`, known)
  }
  return [...counts.values()]
}

// One package or image with a newer version, and each place that uses it.
export interface Update {
  kind: DependencyKind
  name: string
  latest?: string
  date?: string
  fixes: number
  change: Change
  uses: Dependency[]
}

const CHANGES: Change[] = ['major', 'minor', 'patch', 'rebuilt']

// The updates that fix a vulnerability come first, then the smallest changes, which are the easiest to take.
export function updatesOf(dependencies: Dependency[]): Update[] {
  const grouped = new Map<string, Update>()
  for (const use of dependencies.filter(dependencyOutdated)) {
    const key = `${use.kind}\n${use.name}\n${use.latest ?? ''}`
    const change = use.rebuilt || use.latest === undefined ? 'rebuilt' : changeOf(use.current, use.latest)
    const group = grouped.get(key) ?? { kind: use.kind, name: use.name, latest: use.latest, date: use.date, fixes: 0, change, uses: [] }
    group.uses.push(use)
    group.fixes = Math.max(group.fixes, use.fixes ?? 0)
    if (CHANGES.indexOf(change) < CHANGES.indexOf(group.change)) group.change = change
    grouped.set(key, group)
  }
  return [...grouped.values()].sort(
    (a, b) => b.fixes - a.fixes || CHANGES.indexOf(b.change) - CHANGES.indexOf(a.change) || a.name.localeCompare(b.name),
  )
}
