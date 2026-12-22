import { compareVersions } from './scan.js'

// defines the inventory model for machine tools, repository dependencies and newest versions

export type ToolSource = 'apt' | 'direct' | 'nvm' | 'npm' | 'winget' | 'repository'

export interface InstalledTool {
  system: string
  name: string
  // stays absent when neither the file nor its command reports a version
  version?: string
  source: ToolSource
  // holds the binary path or owning package name
  path?: string
  package?: string
  latest?: string
  // links to the release page
  url?: string
  command?: string
  // marks a copy hidden behind another binary earlier on the PATH
  shadowed?: boolean
  // gives the command that removes this copy, or why chade gives none, and both stay absent for a tool with one copy
  remove?: string
  kept?: string
  // explains why the newest version is unknown or what to check before updating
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
  // holds the repository path formatted for its system
  repository: string
  repositoryName: string
  // holds the manifest path using / on all systems
  file: string
  kind: DependencyKind
  name: string
  current: string
  latest?: string
  // holds the release date of the newest version
  date?: string
  // flags an image tag whose digest changed in the registry
  rebuilt?: boolean
  url?: string
  // gives the update command or file edit text
  command?: string
  replace?: string
  // counts vulnerabilities from the last scan fixed by the newest version
  fixes?: number
}

// records a package that its manager does not upgrade, because the user put it on hold
export interface HeldPackage {
  system: string
  manager: 'apt' | 'winget'
  name: string
  version?: string
  // stays absent when no newer version is known
  latest?: string
  // lets the manager upgrade the package again
  command: string
}

// records an inventory item that could not be read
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
  // holds the upgradable apt package count and package-list date per Linux system
  apt: { system: string; upgradable: number; date?: string }[]
  problems: Problem[]
  // stays absent in an inventory saved by an older version of chade
  held?: HeldPackage[]
  // stays absent without an engine, so that an inventory without Puppet does not change
  provisioning?: Provisioning[]
}

const CORE = /^v?(\d+(?:\.\d+)*)/

// returns true when candidate is newer than current, sorting pre-releases before their release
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
  // strips the Debian epoch prefix before splitting version numbers
  const parts = (version: string): string[] => (CORE.exec(version.replace(/^\d+:/, ''))?.[1] ?? '').split('.')
  const [left, right] = [parts(current), parts(latest)]
  if (left[0] !== right[0]) return 'major'
  return (left[1] ?? '0') === (right[1] ?? '0') ? 'patch' : 'minor'
}

export function toolOutdated(tool: InstalledTool): boolean {
  if (tool.version === undefined || tool.latest === undefined) return false
  // trusts inequality for apt and winget, because they use their own version ordering and report latest only when different
  return tool.source === 'apt' || tool.source === 'winget' ? tool.latest !== tool.version : isNewer(tool.latest, tool.version)
}

// groups the copies of one tool on one system, the one that runs first
export interface ToolCopies {
  system: string
  name: string
  tools: InstalledTool[]
}

// reads only the tools with a path, because npm and winget list a package that can be the same copy
export function copiesOf(tools: InstalledTool[]): ToolCopies[] {
  const grouped = new Map<string, ToolCopies>()
  for (const tool of tools.filter((one) => one.path !== undefined)) {
    const key = `${tool.system}\n${tool.name}`
    const group = grouped.get(key) ?? { system: tool.system, name: tool.name, tools: [] }
    group.tools.push(tool)
    grouped.set(key, group)
  }
  const copies = [...grouped.values()].filter((one) => one.tools.length > 1)
  for (const one of copies) one.tools.sort((a, b) => Number(a.shadowed ?? false) - Number(b.shadowed ?? false))
  return copies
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

// holds the update and vulnerability-fix counts for one repository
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

// groups one outdated package or image with every file that uses it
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

// orders updates with vulnerability fixes first, then smallest version bumps as the easiest to apply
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
