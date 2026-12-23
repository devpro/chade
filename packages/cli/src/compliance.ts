import { basename, join, posix } from 'node:path'
import {
  copiesOf,
  findRepositories,
  isCompose,
  isDockerfile,
  mainRemote,
  parseRemoteUrls,
  repositoryCounts,
  repositoryPath,
  overviewOf,
  repositoriesOf,
  resultsOf,
  severityRank,
  toolDrift,
  trackedFiles,
  updateCounts,
  webAddress,
  type CheckState,
  type Disk,
  type Compliance,
  type FindingCount,
  type Inventory,
  type Note,
  type Place,
  type PlaceKind,
  type Root,
  type RuleCheck,
  type Scan,
  type Score,
  type UpdateCount,
} from '@chade/daemon'
import { isObject, type ComplianceConfig, type Config } from './config.js'
import { dockerfileStages, resolved, userOf, type Stage } from './dockerfiles.js'
import { reader } from './inventory.js'
import { composeImages, ownFiles, type ReadText } from './manifests.js'
import { globMatches } from './organization.js'
import { outcome, type Outcome, type Outcomes } from './outcome.js'
import { expandHome } from './paths.js'
import { readPipelines, type PipelineFile } from './pipelines.js'
import { parseImage } from './registries.js'
import { repositoryRoots } from './roots.js'
import { pool } from './scan.js'
import type { Host } from './system.js'
import { workstationRules } from './workstation.js'

// compares the systems and the repositories with a set of rules, from the files that git tracks and from the last scan and inventory,
// so that it asks no registry and runs no scanner

export interface ComplianceOptions {
  scan?: Scan
  inventory?: Inventory
  disk?: Disk
  now?: number
}

// lists the images that their registry or their vendor maintains
export const OFFICIAL_IMAGES = [
  'docker.io/library/*',
  'mcr.microsoft.com/*',
  'registry.access.redhat.com/*',
  'registry.suse.com/*',
  'registry.k8s.io/*',
  'gcr.io/distroless/*',
  'cgr.dev/chainguard/*',
]

// reads repositories concurrently, because starting Windows git from WSL takes about 100 ms each
const CONCURRENCY = 8

// ─── Repositories ──────────────────────────────────────────────────────────

interface Used {
  file: string
  image: string
}

// holds what the rules read in the files of one repository
interface Content {
  pipelines: PipelineFile[]
  images: Used[]
  dockerfiles: { file: string; stages: Stage[] }[]
  // names the manifests with dependencies, and whether a lock file goes with each
  manifests: { file: string; locked: boolean }[]
  secrets: Note[]
}

// gives the lock files of each manifest
const LOCKS: Record<string, string[]> = {
  'package.json': ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'],
  'composer.json': ['composer.lock'],
  Gemfile: ['Gemfile.lock'],
}

function hasDependencies(name: string, text: string): boolean {
  if (name === 'Gemfile') return text.split('\n').some((line) => /^gem\s/.test(line.trimStart()))
  try {
    const manifest = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown
    return isObject(manifest) && ['dependencies', 'devDependencies', 'require', 'require-dev'].some((key) => isObject(manifest[key]) && Object.keys(manifest[key]).length > 0)
  } catch {
    return false
  }
}

// looks in the folders above too, because a workspace has one lock file at its root
function isLocked(file: string, tracked: Set<string>): boolean {
  let folder = posix.dirname(file)
  for (;;) {
    if (LOCKS[posix.basename(file)].some((lock) => tracked.has(posix.join(folder, lock)))) return true
    if (folder === '.') return false
    folder = posix.dirname(folder)
  }
}

async function addManifest(content: Content, file: string, read: ReadText, tracked: Set<string>): Promise<void> {
  const name = posix.basename(file)
  if (Object.hasOwn(LOCKS, name)) {
    if (hasDependencies(name, (await read(file)) ?? '')) content.manifests.push({ file, locked: isLocked(file, tracked) })
  } else if (/\.tfstate(?:\.backup)?$/.test(name)) content.secrets.push({ file, text: 'a state of Terraform, which holds secrets in clear' })
  // reads the content, because the same endings are those of public certificates and of presentations
  else if (/^id_[a-z0-9]+$|\.(?:pem|key)$/.test(name) && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test((await read(file)) ?? '')) content.secrets.push({ file, text: 'a private key' })
}

async function readContent(files: string[], read: ReadText, owner: string | undefined): Promise<Content> {
  const pipelines = await readPipelines(files, read, owner)
  const images = pipelines.flatMap(({ file, pipeline }) => (pipeline?.images ?? []).map((image) => ({ file, image })))
  const content: Content = { pipelines, images, dockerfiles: [], manifests: [], secrets: [] }
  const tracked = new Set(files)
  for (const file of files) {
    const name = posix.basename(file)
    await addManifest(content, file, read, tracked)
    if (!isCompose(name) && !isDockerfile(name)) continue
    const text = await read(file)
    if (text === undefined) continue
    if (isCompose(name)) content.images.push(...composeImages(text).map((image) => ({ file, image: resolved(image) })))
    else content.dockerfiles.push({ file, stages: dockerfileStages(text) })
  }
  return content
}

function unreadPipelines({ pipelines }: Content): Note[] {
  return pipelines.filter((one) => !one.pipeline).map(({ file }) => ({ file, text: 'not a pipeline that chade can read' }))
}

// asks each platform to share something, because a shared pipeline on one says nothing about the other
function sharedPipelines(content: Content): Outcome | undefined {
  const unread = unreadPipelines(content)
  const read = content.pipelines.flatMap(({ platform, file, pipeline }) => (pipeline ? [{ platform, file, ...pipeline }] : []))
  const raw = read.flatMap(({ file, raw: jobs }) => jobs.map((job) => ({ file, text: `the job ${job} has steps of its own only` })))
  if (raw.length === 0 && unread.length === 0 && !read.some((one) => one.shared)) return undefined
  const sharing = new Set(read.filter((one) => one.shared).map((one) => one.platform))
  if (read.some((one) => one.raw.length > 0 && !sharing.has(one.platform))) return outcome(raw)
  // keeps the jobs of its own in a compliant repository too, because they are the ones left to share
  return unread.length > 0 ? outcome([], unread) : { state: 'pass', notes: raw }
}

function pinnedReferences(content: Content): Outcome | undefined {
  const unread = unreadPipelines(content)
  const references = content.pipelines.flatMap(({ file, pipeline }) => (pipeline?.references ?? []).map((one) => ({ file, ...one })))
  if (references.length === 0 && unread.length === 0) return undefined
  return outcome(unique(references.filter((one) => !one.pinned).map(({ file, text }) => ({ file, text }))), unread)
}

// applies a rule to the platforms that have the setting it reads
function settingRule({ pipelines }: Content, setting: 'tokens' | 'scripts'): Outcome | undefined {
  const read = pipelines.flatMap(({ file, pipeline }) => (pipeline?.[setting] ? [pipeline[setting].map((text) => ({ file, text }))] : []))
  return read.length > 0 ? outcome(read.flat()) : undefined
}

function lockedDependencies({ manifests }: Content): Outcome | undefined {
  if (manifests.length === 0) return undefined
  return outcome(manifests.filter((one) => !one.locked).map(({ file }) => ({ file, text: 'has no lock file' })))
}

function unique(notes: Note[]): Note[] {
  return [...new Map(notes.map((note) => [`${note.file}\n${note.text}`, note])).values()]
}

// matches a pattern with the name as people write it, node, and with its registry, docker.io/library/node
function isAccepted(image: string, patterns: string[]): boolean {
  const parsed = parseImage(image)
  return parsed !== undefined && patterns.some((pattern) => globMatches(pattern, parsed.name) || globMatches(pattern, `${parsed.registry}/${parsed.path}`))
}

const UNREAD_IMAGE = 'depends on a variable without a default value'

// applies a rule to the images that can be read, scratch being no image
function imageRule(used: Used[], accepts: (image: string) => boolean): Outcome | undefined {
  const images = used.filter(({ image }) => image !== 'scratch')
  if (images.length === 0) return undefined
  const known = images.filter(({ image }) => parseImage(image) !== undefined)
  const failures = known.filter(({ image }) => !accepts(image)).map(({ file, image }) => ({ file, text: image }))
  const unread = images.filter((one) => !known.includes(one)).map(({ file, image }) => ({ file, text: `${image} ${UNREAD_IMAGE}` }))
  return outcome(unique(failures), unique(unread))
}

function isVersioned(image: string): boolean {
  const parsed = parseImage(image)
  return parsed !== undefined && (parsed.digest !== undefined || parsed.tag !== 'latest')
}

function isRoot(user: string): boolean {
  const name = user.split(':')[0].toLowerCase()
  return name === 'root' || name === 'containeradministrator' || /^0+$/.test(name)
}

function nonRootImages({ dockerfiles }: Content): Outcome | undefined {
  const failures: Note[] = []
  const unread: Note[] = []
  const built = dockerfiles.flatMap(({ file, stages }) => stages.slice(-1).map((last) => ({ file, last })))
  if (built.length === 0) return undefined
  for (const { file, last } of built) {
    const user = userOf(last)
    if (user === undefined) failures.push({ file, text: 'sets no user' })
    else if (user.includes('$')) unread.push({ file, text: `the user ${user} ${UNREAD_IMAGE}` })
    else if (isRoot(user)) failures.push({ file, text: `runs as ${user}` })
  }
  return outcome(failures, unread)
}

const plural = (count: number, one: string, more = `${one}s`): string => `${count} ${count === 1 ? one : more}`

// links the rules of the packages to the last scan, and applies them only to a repository where the scan read something
function repositoryPackages(scan: Scan | undefined, counts: FindingCount[], system: string, path: string): Outcome | undefined {
  if (!scan?.places.some((place) => place.system === system && place.repository === path)) return undefined
  const found = counts.find((one) => one.system === system && one.path === path)
  const notes: Note[] = []
  if (found && found.malicious > 0) notes.push({ text: `${found.malicious} malicious` })
  if (found && found.severities.critical > 0) notes.push({ text: `${found.severities.critical} critical` })
  return outcome(notes)
}

function vulnerabilityFixes(inventory: Inventory | undefined, counts: UpdateCount[], system: string, path: string): Outcome | undefined {
  if (!inventory?.dependencies.some((one) => one.system === system && one.repository === path)) return undefined
  const fixes = counts.find((one) => one.system === system && one.path === path)?.fixes ?? 0
  return outcome(fixes > 0 ? [{ text: `${plural(fixes, 'update')} to install` }] : [])
}

interface Owner {
  host: string
  name: string
}

const REGISTRIES: Partial<Record<string, string>> = { 'github.com': 'ghcr.io', 'gitlab.com': 'registry.gitlab.com' }

interface Patterns {
  images: string[]
  baseImages: string[]
}

// takes the base images of the configuration in place of the official ones, because a list of base images is there to narrow them
function patternsOf(config: ComplianceConfig, remote: Owner | undefined): Patterns {
  // takes the registry of the same forge only, because the same name on another one can be someone else
  const registry = remote && REGISTRIES[remote.host]
  const images = [...OFFICIAL_IMAGES, ...config.images, ...(registry ? [`${registry}/${remote.name}/*`] : [])]
  return { images, baseImages: config.baseImages.length > 0 ? config.baseImages : images }
}

function contentRules(content: Content, patterns: Patterns): Outcomes {
  const bases = content.dockerfiles.flatMap(({ file, stages }) => stages.flatMap(({ image }) => (image === undefined ? [] : [{ file, image }])))
  return [
    ['shared-pipelines', sharedPipelines(content)],
    ['pinned-references', pinnedReferences(content)],
    ['recommended-images', imageRule(content.images, (image) => isAccepted(image, patterns.images))],
    ['recommended-base-images', imageRule(bases, (image) => isAccepted(image, patterns.baseImages))],
    ['versioned-images', imageRule([...content.images, ...bases], isVersioned)],
    ['non-root-images', nonRootImages(content)],
    ['limited-tokens', settingRule(content, 'tokens')],
    ['safe-scripts', settingRule(content, 'scripts')],
    ['locked-dependencies', lockedDependencies(content)],
    ['tracked-secrets', outcome(content.secrets)],
  ]
}

// gives the owner of the repository on its forge, in lower case, as forges ignore the case
async function remoteOf(root: Root, path: string, host: Host): Promise<{ remotes: number; owner?: Owner }> {
  const result = await host.run(root.git, ['-C', path, 'config', '--get-regexp', String.raw`^remote\..*\.url$`], { cwd: root.cwd, timeoutMs: 30_000 })
  if (result.code !== 0) return { remotes: 0 }
  const urls = parseRemoteUrls(result.stdout)
  const name = mainRemote([...urls.keys()])
  const web = name === undefined ? undefined : webAddress(urls.get(name) ?? '')
  if (web === undefined) return { remotes: urls.size }
  const { hostname, pathname } = new URL(web)
  return { remotes: urls.size, owner: { host: hostname, name: pathname.split('/')[1].toLowerCase() } }
}

// ─── Systems ───────────────────────────────────────────────────────────────

const NO_SCAN: Outcome = { state: 'unknown', notes: [{ text: 'no scan yet: chade scan makes one' }] }
const NO_INVENTORY: Outcome = { state: 'unknown', notes: [{ text: 'no inventory yet: chade inventory makes one' }] }

// counts the findings of each place from a level up, the malicious packages always included
function placesRule(places: Place[], worst: number): Outcome {
  const failures: Note[] = []
  for (const place of places) {
    const found = place.findings.filter((finding) => severityRank(finding) <= worst).length
    if (found > 0) failures.push({ file: place.label, text: plural(found, 'finding') })
  }
  return outcome(failures)
}

const CRITICAL = 0
const HIGH = 1
const ANY = Infinity

function scanRules(scan: Scan | undefined, system: string): Outcomes {
  // leaves out a runtime of a cache, which raises no alert either
  const of = (kind: PlaceKind): Place[] => (scan?.places ?? []).filter((place) => place.system === system && place.kind === kind && !place.cached)
  const rule = (kind: PlaceKind, worst: number): Outcome | undefined => (of(kind).length > 0 ? placesRule(of(kind), worst) : undefined)
  if (!scan) return [['system-updates', NO_SCAN], ['runtimes', NO_SCAN], ['installed-packages', NO_SCAN]]
  return [
    // tells that the updates were not read, as a system always has some to compare with
    ['system-updates', rule('system', ANY) ?? { state: 'unknown', notes: [{ text: 'the last scan did not read the updates of the system' }] }],
    ['runtimes', rule('runtime', HIGH)],
    ['installed-packages', rule('machine', CRITICAL)],
  ]
}

function inventoryRules(inventory: Inventory | undefined, system: string): Outcomes {
  if (!inventory) return [['held-packages', NO_INVENTORY], ['tool-copies', NO_INVENTORY]]
  const tools = inventory.tools.filter((tool) => tool.system === system)
  const managed = tools.filter((tool) => tool.managed)
  const held = (inventory.held ?? []).filter((one) => one.system === system)
  const drifts = managed.filter(toolDrift)
  return [
    ['held-packages', outcome(held.map((one) => ({ text: `${one.name}: ${one.command}` })))],
    // reads the copies where the inventory gives the path of the tools, which it does not on Windows
    ['tool-copies', tools.some((tool) => tool.path !== undefined) ? outcome(copiesOf(tools).map((one) => ({ text: `${one.name}: ${one.tools.length} copies` }))) : undefined],
    ['provisioned-tools', managed.length > 0 ? outcome(drifts.map((tool) => ({ text: `${tool.name} is ${tool.version ?? 'of an unknown version'}, the data asks for ${tool.managed?.desired}` }))) : undefined],
  ]
}

// ─── The whole machine ─────────────────────────────────────────────────────

function checksOf(rules: Outcomes, where: Pick<RuleCheck, 'system' | 'repository'>): RuleCheck[] {
  return rules.flatMap(([rule, found]) => (found ? [{ rule, ...where, ...found }] : []))
}

interface Context extends ComplianceOptions {
  host: Host
  settings: ComplianceConfig
  isSkipped: (path: string, separator: string) => boolean
  findings: FindingCount[]
  updates: UpdateCount[]
}

// gives undefined when git cannot list the files
async function repositoryChecks(root: Root, relative: string[], context: Context): Promise<RuleCheck[] | undefined> {
  const { host, settings, isSkipped, scan, inventory, findings, updates } = context
  const { system, separator } = root
  const path = repositoryPath(root, relative)
  const folder = join(root.folder, ...relative)
  const tracked = await trackedFiles(root, relative, host.run)
  if (!tracked) return undefined
  const files = ownFiles(tracked).filter((file) => !isSkipped([path, ...file.split('/')].join(separator), separator))
  const { remotes, owner } = await remoteOf(root, path, host)
  const content = await readContent(files, reader(folder), owner?.name)
  const rules: Outcomes = [
    ...contentRules(content, patternsOf(settings, owner)),
    ['repository-remote', outcome(remotes === 0 ? [{ text: 'has no remote' }] : [])],
    ['repository-packages', repositoryPackages(scan, findings, system, path)],
    ['vulnerability-fixes', vulnerabilityFixes(inventory, updates, system, path)],
  ]
  return checksOf(rules, { system, repository: { path, name: relative.length > 0 ? relative.join('/') : basename(folder) } })
}

export async function compliance(config: Config | undefined, host: Host, options: ComplianceOptions = {}): Promise<Compliance> {
  const { scan, inventory } = options
  const settings = config?.compliance ?? { images: [], baseImages: [], skip: [] }
  const skipped = settings.skip.map((path) => expandHome(path, host.home).replace(/[\\/]$/, ''))
  // compares a folder of a repository as well, so that samples stay out without the whole repository
  const isSkipped = (path: string, separator: string): boolean => skipped.some((one) => path === one || path.startsWith(one + separator))
  const context: Context = { ...options, host, settings, isSkipped, findings: scan ? repositoryCounts(scan) : [], updates: updateCounts(inventory?.dependencies ?? []) }
  const result: Compliance = { machine: host.machine, date: new Date(options.now ?? Date.now()).toISOString(), checks: [], problems: [] }
  for (const system of host.systems) {
    const rules = [...scanRules(scan, system.id), ...inventoryRules(inventory, system.id), ...(await workstationRules(system, host, { ...options, store: config?.store }))]
    result.checks.push(...checksOf(rules, { system: system.id }))
  }
  const jobs: { root: Root; relative: string[] }[] = []
  for (const root of config ? await repositoryRoots(config, host) : []) {
    for (const relative of await findRepositories(root.folder)) if (!isSkipped(repositoryPath(root, relative), root.separator)) jobs.push({ root, relative })
  }
  // keeps the order of the repositories, whichever is read first
  const read = new Array<RuleCheck[] | undefined>(jobs.length)
  await pool([...jobs.entries()], CONCURRENCY, async ([index, { root, relative }]) => {
    read[index] = await repositoryChecks(root, relative, context)
  })
  for (const [index, { root, relative }] of jobs.entries()) {
    const checks = read[index]
    if (checks) result.checks.push(...checks)
    else result.problems.push({ system: root.system, subject: repositoryPath(root, relative), reason: 'git cannot list the files' })
  }
  return result
}

function noteLine({ file, text }: Note): string {
  return file === undefined ? text : `${file}: ${text}`
}

const MARKS: Record<CheckState, string> = { pass: 'ok', fail: 'to fix', unknown: 'unknown' }

const scoreText = ({ passed, total, percent }: Score): string => `${percent}%, ${passed} of ${total}`

function overviewLines(value: Compliance): string[] {
  const { all, systems, repositories } = overviewOf(value)
  const lines = [`Compliance of ${value.machine}: ${scoreText(all)} checks`, ...systems.map(({ system, score }) => `  ${system}: ${scoreText(score)}`)]
  if (repositories) lines.push(`  repositories: ${scoreText(repositories.score)}, ${repositories.compliant} of ${repositories.count} follow every rule`)
  return lines
}

const noteLines = (notes: Note[], indent: string): string[] => notes.map((note) => indent + noteLine(note))

function systemLines(value: Compliance, system: string): string[] {
  return resultsOf(value, system, 'system').flatMap(({ rule, checks }) =>
    checks.flatMap(({ state, notes }) => [`  ${rule.title}: ${MARKS[state]}`, ...noteLines(notes, '    ')]),
  )
}

// names no state on those to fix, which are what the list is for
function repositoryLines({ repository, state, notes }: RuleCheck): string[] {
  const mark = state === 'fail' ? '' : `, ${MARKS[state]}`
  return [`    ${repository?.name}${mark}`, ...noteLines(notes, '      ')]
}

function repositoryRuleLines(value: Compliance, system: string): string[] {
  return resultsOf(value, system, 'repository').flatMap(({ rule, checks, passed, unknown }) => {
    const unread = unknown > 0 ? `, ${unknown} unknown` : ''
    const listed = checks.filter((check) => check.state !== 'pass' || check.notes.length > 0)
    return [`  ${rule.title}: ${passed} of ${plural(checks.length, 'repository', 'repositories')}${unread}`, ...listed.flatMap(repositoryLines)]
  })
}

export function renderCompliance(value: Compliance): string {
  const systems = [...new Set(value.checks.map((check) => check.system))]
  const lines = [...overviewLines(value), ...systems.flatMap((system) => ['', system, ...systemLines(value, system), ...repositoryRuleLines(value, system)])]
  const repositories = repositoriesOf(value)
  if (repositories.length > 0) lines.push('', 'Repositories, the lowest score first', ...repositories.map((one) => `  ${one.name}, ${one.system}: ${scoreText(one.score)}`))
  if (value.problems.length > 0) lines.push('', 'Not read:', ...value.problems.map((problem) => `  ${problem.subject}: ${problem.reason}`))
  return lines.join('\n')
}
