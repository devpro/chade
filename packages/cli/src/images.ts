import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { freemem } from 'node:os'
import { basename, join, posix, win32 } from 'node:path'
import type { Finding, Place } from '@chade/daemon'
import { seconds, type Progress } from './activity.js'
import { NOT_FOUND, type Result, type Run } from './exec.js'
import { GRYPE_OFFLINE, grypeDatabaseArgs, grypeImageArgs, readGrype } from './grype.js'
import { dropLists, keepList, readKept } from './imagelists.js'
import { mergeFindings, packageKey } from './merge.js'
import {
  OSV_FOUND,
  osvDatabase,
  osvFilter,
  osvFoundNoPackage,
  osvImageArgs,
  osvImageListArgs,
  osvKey,
  osvList,
  osvListArgs,
  osvListPurl,
  osvMissing,
  readOsvListed,
  readOsvMatches,
  readOsvOutput,
  type OsvListed,
} from './osv.js'
import { formatBytes, parseSize } from './report.js'
import type { Scanner, Tool } from './tools.js'
import { readTrivy, trivyDatabaseArgs, trivyImageArgs } from './trivy.js'

export interface DockerImage {
  // holds the full sha256 image ID shared across all tags of the image
  id: string
  names: string[]
  bytes: number
}

// groups docker image ls lines by full ID because images with multiple tags emit one line per tag
export function parseImages(output: string): DockerImage[] {
  const images = new Map<string, DockerImage>()
  for (const line of output.split('\n')) {
    if (!line.trim().startsWith('{')) continue
    const row = JSON.parse(line) as Record<string, string>
    const image = images.get(row.ID) ?? { id: row.ID, names: [], bytes: parseSize(row.Size) ?? 0 }
    const name = `${row.Repository}:${row.Tag}`
    if (row.Repository !== '<none>' && row.Tag !== '<none>' && !image.names.includes(name)) image.names.push(name)
    images.set(row.ID, image)
  }
  return [...images.values()]
}

// collects image IDs referenced by any running or stopped container
async function usedImages(run: Run): Promise<Set<string> | undefined> {
  const containers = await run('docker', ['ps', '--all', '--quiet', '--no-trunc'])
  if (containers.code !== 0) return undefined
  const ids = containers.stdout.split('\n').filter(Boolean)
  if (ids.length === 0) return new Set()
  const inspect = await run('docker', ['container', 'inspect', '--format', '{{.Image}}', ...ids])
  return inspect.code === 0 ? new Set(inspect.stdout.split('\n').filter(Boolean)) : undefined
}

export interface ImageOptions {
  log?: Progress
  system: string
  offline: boolean
  // lists scanners running against every image on this system
  tools: Tool[]
  // points to the image package list cache folder, disabling caching when absent
  lists?: string
  // overrides concurrent image scan count, otherwise derived from free memory
  parallel?: number
}

export interface ImageResult {
  places: Place[]
  // explains why container images could not be listed at all
  skipped?: string
  // records scanner-wide problems such as a failed database update
  problems: Map<Scanner, string>
}

// holds findings and notes collected by one scanner for one image
interface Read {
  findings: Finding[]
  notes: string[]
  packages: string[]
}

// tracks one image and every scanner's result or failure for it
interface Job {
  image: DockerImage
  place: Place
  step: string
  reads: Map<Scanner, Read | string>
}

interface Work {
  run: Run
  options: ImageOptions
  jobs: Job[]
  // shares one concurrency limiter across scanners so combined memory stays within budget
  limit: <T>(read: () => Promise<T>) => Promise<T>
  problems: Map<Scanner, string>
  // holds the scan's dedicated temp folder so aborted runs leave no scattered exports
  folder: string
}

const IMAGE_TIMEOUT_MS = 20 * 60_000
// budgets 2 GB per concurrent image scan because osv-scanner and grype each use ~0.7 GB per large image
const MEMORY_PER_IMAGE = 2 * 1024 ** 3
const MAX_PARALLEL = 4

export function parallelImages(freeBytes: number): number {
  return Math.min(MAX_PARALLEL, Math.max(1, Math.floor(freeBytes / MEMORY_PER_IMAGE)))
}

const FOLDER_PREFIX = 'chade-images-'
const DAY_MS = 24 * 3600 * 1000

// cleans up temp folders left by killed scans, which can otherwise hold gigabytes of exported images
async function dropAbandoned(parent: string): Promise<void> {
  for (const name of await readdir(parent).catch(() => [])) {
    if (!name.startsWith(FOLDER_PREFIX)) continue
    const info = await stat(join(parent, name)).catch(() => undefined)
    if (info && Date.now() - info.mtimeMs > DAY_MS) await rm(join(parent, name), { recursive: true, force: true }).catch(() => undefined)
  }
}

// directs scanner temp exports into the scan folder so timed-out runs clean up cleanly, skipping WSL vars for Windows tools
function environment(work: Work, tool: Tool, more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return tool.cwd ? more : { ...more, TMPDIR: join(tool.temp.system, work.folder) }
}

const lastLine = (text: string): string => text.trim().split('\n').at(-1) ?? ''

// bounds concurrent tasks to size in FIFO order
function limiter(size: number): <T>(work: () => Promise<T>) => Promise<T> {
  const waiting: (() => void)[] = []
  let running = 0
  return async (work) => {
    if (running >= size) await new Promise<void>((resolve) => waiting.push(resolve))
    else running++
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      // hands the freed slot to the next queued task
      if (next) next()
      else running--
    }
  }
}

async function all(work: Work, jobs: Job[], read: (job: Job) => Promise<void>): Promise<void> {
  await Promise.all(jobs.map((job) => work.limit(() => read(job))))
}

// runs one scanner against one image while logging elapsed time and isolating per-image errors
async function timed(work: Work, tool: Tool, job: Job, what: string, read: () => Promise<Read | string>): Promise<Read | string> {
  const start = Date.now()
  // records a single-image failure on that place so the remaining images still scan
  const result = await read().catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
  const outcome = typeof result === 'string' ? `failed, ${result}` : 'done'
  work.options.log?.(`${job.step}: ${job.place.label}: ${tool.name} ${what}${outcome}, ${seconds(start)}`)
  return result
}

async function readWithTrivy(work: Work, tool: Tool): Promise<void> {
  // proceeds with the cached database if updating fails, reporting the stale DB problem
  if (!work.options.offline) {
    const update = await work.run(tool.command, trivyDatabaseArgs(), { cwd: tool.cwd, timeoutMs: 90_000 })
    if (update.code !== 0) notUpdated(work, tool, update)
  }
  // runs trivy sequentially because it locks its layer cache, reusing known layers while re-matching all packages
  for (const job of work.jobs) {
    const result = await timed(work, tool, job, '', async () => {
      const read = await work.run(tool.command, trivyImageArgs(job.image.id, work.options.offline), { cwd: tool.cwd, timeoutMs: IMAGE_TIMEOUT_MS, env: environment(work, tool) })
      return read.code === 0 ? readTrivy(read.stdout) : lastLine(read.stderr || read.stdout)
    })
    job.reads.set(tool.name, result)
  }
}

async function readWithGrype(work: Work, tool: Tool): Promise<void> {
  if (!work.options.offline) {
    const update = await work.run(tool.command, grypeDatabaseArgs(), { cwd: tool.cwd, timeoutMs: 300_000 })
    if (update.code !== 0) notUpdated(work, tool, update)
  }
  await all(work, work.jobs, async (job) => {
    const result = await timed(work, tool, job, '', async () => {
      // disables per-image DB updates because grype already updated its database once up front
      const read = await work.run(tool.command, grypeImageArgs(job.image.id), { cwd: tool.cwd, timeoutMs: IMAGE_TIMEOUT_MS, env: environment(work, tool, GRYPE_OFFLINE) })
      return read.code === 0 ? { findings: readGrype(read.stdout).map((match) => match.finding), notes: [], packages: [] } : lastLine(read.stderr || read.stdout)
    })
    job.reads.set(tool.name, result)
  })
}

// records a database update failure so the user knows results may miss recent CVEs
function notUpdated(work: Work, tool: Tool, result: Result): void {
  const reason = lastLine(result.stderr || result.stdout) || `exited with ${result.code}`
  const problem = `its database was not updated: ${reason}`
  work.problems.set(tool.name, problem)
  work.options.log?.(`${tool.name}: ${problem}`)
}

// ─── osv-scanner ───────────────────────────────────────────────────────────

// passes tagged images to osv-scanner by name and exports untagged images to a temp tarball
async function withSource<T>(work: Work, tool: Tool, image: DockerImage, read: (source: string, archive: boolean) => Promise<T>): Promise<T | string> {
  if (image.names.length > 0) return read(image.names[0], false)
  const archive = join(tool.temp.local, work.folder, `${image.id.replace(/^sha256:/, '')}.tar`)
  try {
    const saved = await work.run('docker', ['save', '--output', archive, image.id], { timeoutMs: IMAGE_TIMEOUT_MS })
    return saved.code === 0 ? await read(archive, true) : lastLine(saved.stderr)
  } finally {
    await rm(archive, { force: true })
  }
}

const RENAMED = 'its name is now that of another image'

// holds packages extracted from one image prior to advisory matching
interface Listing {
  packages: OsvListed[]
  // skips caching when extraction had partial errors so the next scan retries those files
  complete: boolean
}

async function listPackages(work: Work, tool: Tool, image: DockerImage): Promise<Listing | string> {
  return withSource(work, tool, image, async (source, archive) => {
    const read = await work.run(tool.command, osvImageListArgs(source, archive), { cwd: tool.cwd, timeoutMs: IMAGE_TIMEOUT_MS, env: environment(work, tool) })
    const empty = osvFoundNoPackage(read.code, read.stderr)
    // accepts partial extraction output because osv-scanner still reports valid packages from readable layers
    const partial = !empty && read.code !== 0 && read.stderr.includes('Error during extraction') && read.stdout.trim() !== ''
    if (read.code !== 0 && !partial && !empty) return lastLine(read.stderr || read.stdout)
    if (!archive) {
      // re-checks the tag's image ID so a concurrently retagged image is never cached under the old ID
      const named = await work.run('docker', ['image', 'inspect', '--format', '{{.Id}}', source])
      if (named.stdout.trim() !== image.id) return RENAMED
    }
    return { packages: empty ? [] : readOsvListed(read.stdout), complete: !partial }
  })
}

// runs osv-scanner end-to-end on one image when cached list matching would lose findings
async function readInFull(work: Work, tool: Tool, image: DockerImage, update: boolean): Promise<Read | string> {
  return withSource(work, tool, image, async (source, archive) => {
    const read = await work.run(tool.command, osvImageArgs(source, archive, !update), { filter: osvFilter(), cwd: tool.cwd, timeoutMs: IMAGE_TIMEOUT_MS, env: environment(work, tool) })
    if (osvFoundNoPackage(read.code, read.stderr)) return { findings: [], notes: [], packages: [] }
    const problem = problemOf(read)
    if (problem !== undefined) return problem
    const sources = readOsvOutput(read.stdout)
    return { findings: sources.flatMap((one) => one.findings), notes: [], packages: sources.flatMap((one) => one.packages) }
  })
}

interface Matched {
  // maps package keys to matched findings
  findings: Map<string, Finding[]>
  // maps database names to error messages when an ecosystem could not be matched
  missing: Map<string, string>
  updated: Set<string>
}

// matches all packages of one ecosystem in a single osv-scanner call so its database loads once
async function matchDatabase(work: Work, tool: Tool, name: string, packages: OsvListed[], matched: Matched): Promise<void> {
  const file = join(work.folder, `${name.replaceAll(/\W/g, '-')}.cdx.json`)
  const path = (tool.cwd ? win32 : posix).join(tool.temp.system, file)
  const match = (update: boolean): Promise<Result> => work.run(tool.command, osvListArgs(path, update), { filter: osvFilter(), cwd: tool.cwd, timeoutMs: 2 * IMAGE_TIMEOUT_MS })
  try {
    await writeFile(join(tool.temp.local, file), osvList(packages))
    let updated = !work.options.offline
    let result = await match(updated)
    if (updated && problemOf(result) !== undefined) {
      const failure = result
      updated = false
      result = await match(false)
      // falls back to the local cached database when offline and flags the stale DB if matching succeeds
      if (problemOf(result) === undefined) notUpdated(work, tool, failure)
    }
    const problem = problemOf(result)
    if (problem !== undefined) {
      if (osvMissing(result.stderr).length > 0) matched.missing.set(name, `no database for ${name}`)
      return
    }
    for (const [key, findings] of readOsvMatches(result.stdout)) matched.findings.set(key, findings)
    if (updated) matched.updated.add(name)
  } catch (error) {
    work.options.log?.(`osv-scanner: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// inspects stderr for missing databases because osv-scanner exits with vulnerability code even on DB errors
function problemOf(result: Result): string | undefined {
  const missing = osvMissing(result.stderr)
  if (missing.length > 0) return `no database for ${missing.join(', ')}`
  if (result.code === 0 || result.code === OSV_FOUND) return undefined
  return lastLine(result.stderr || result.stdout) || `exited with ${result.code}`
}

// skips packages with an empty ecosystem because osv-scanner reports no findings for them
const matchable = (pkg: OsvListed): boolean => pkg.ecosystem !== ''

// deduplicates packages across all images grouped by OSV database name
function byDatabase(lists: OsvListed[][]): Map<string, OsvListed[]> {
  const unique = new Map<string, OsvListed>()
  for (const list of lists) for (const pkg of list) if (matchable(pkg)) unique.set(osvKey(pkg), pkg)
  const groups = new Map<string, OsvListed[]>()
  for (const pkg of unique.values()) {
    const name = osvDatabase(pkg.ecosystem)
    const group = groups.get(name)
    if (group) group.push(pkg)
    else groups.set(name, [pkg])
  }
  return groups
}

async function readWithOsv(work: Work, tool: Tool): Promise<void> {
  const lists = await imageLists(work, tool)
  const inFull: Job[] = []
  const listed: Job[] = []
  for (const job of work.jobs) {
    if (job.reads.has(tool.name)) continue
    const packages = lists.get(job)
    if (packages?.filter(matchable).every(osvListPurl)) listed.push(job)
    else inFull.push(job)
  }
  const matched: Matched = { findings: new Map(), missing: new Map(), updated: new Set() }
  for (const [name, packages] of byDatabase(listed.map((job) => lists.get(job) ?? []))) {
    const start = Date.now()
    await matchDatabase(work, tool, name, packages, matched)
    work.options.log?.(`osv-scanner: ${packages.length} package(s) of ${name} matched, ${seconds(start)}`)
  }
  for (const job of listed) {
    const result = fromMatches(lists.get(job) ?? [], matched)
    if (result === undefined) inFull.push(job)
    else job.reads.set(tool.name, result)
  }
  await readAllInFull(work, tool, inFull, lists, matched.updated)
}

// reconstructs one image's findings from shared database matches, returning undefined if any ecosystem mismatched
function fromMatches(packages: OsvListed[], matched: Matched): Read | string | undefined {
  const read: Read = { findings: [], notes: [], packages: [] }
  for (const pkg of packages.filter(matchable)) {
    const missing = matched.missing.get(osvDatabase(pkg.ecosystem))
    if (missing) return missing
    const findings = matched.findings.get(osvKey(pkg))
    if (!findings) return undefined
    // restores the image-specific ecosystem name on each matched finding
    read.findings.push(...findings.map((finding) => ({ ...finding, ecosystem: pkg.ecosystem })))
    if (findings.length > 0) read.packages.push(packageKey(pkg.purl, pkg.ecosystem, pkg.name, pkg.version))
  }
  return read
}

// scans images that require full osv-scanner runs, serializing DB updates so concurrent runs never corrupt the same file
async function readAllInFull(work: Work, tool: Tool, jobs: Job[], lists: Map<Job, OsvListed[]>, updated: Set<string>): Promise<void> {
  const later: Job[] = []
  const namesOf = (job: Job): string[] | undefined => lists.get(job)?.filter(matchable).map((pkg) => osvDatabase(pkg.ecosystem))
  const read = async (job: Job, update: boolean): Promise<Read | string> => timed(work, tool, job, 'in full, ', () => readInFull(work, tool, job.image, update))
  for (const job of work.jobs.filter((one) => jobs.includes(one))) {
    const names = namesOf(job)
    if (work.options.offline || names?.every((name) => updated.has(name))) {
      later.push(job)
      continue
    }
    const result = await work.limit(() => read(job, true))
    if (typeof result === 'string') {
      // retries offline with existing local databases when online update fails
      const again = await work.limit(() => read(job, false))
      if (typeof again !== 'string') work.problems.set(tool.name, `its databases were not updated: ${result}`)
      job.reads.set(tool.name, again)
      continue
    }
    for (const name of names ?? []) updated.add(name)
    job.reads.set(tool.name, result)
  }
  const keep = async (job: Job): Promise<void> => {
    job.reads.set(tool.name, await read(job, false))
  }
  // runs Ubuntu-backed or uncached images sequentially because the Ubuntu DB uses over 2 GB per process
  const heavy = later.filter((job) => namesOf(job)?.includes('Ubuntu') ?? true)
  await all(work, later.filter((job) => !heavy.includes(job)), keep)
  for (const job of heavy) await work.limit(() => keep(job))
}

// loads cached package lists or extracts fresh ones, leaving images needing full scans out of the map
async function imageLists(work: Work, tool: Tool): Promise<Map<Job, OsvListed[]>> {
  const found = new Map<Job, OsvListed[]>()
  await all(work, work.jobs, async (job) => {
    const folder = work.options.lists
    const kept = folder ? await readKept(folder, job.image.id, tool.name, tool.version) : undefined
    if (kept) {
      found.set(job, kept)
      work.options.log?.(`${job.step}: ${job.place.label}: osv-scanner list kept from the last read`)
      return
    }
    const start = Date.now()
    const listing = await listPackages(work, tool, job.image)
    const outcome = typeof listing === 'string' ? `failed, ${listing}` : 'done'
    work.options.log?.(`${job.step}: ${job.place.label}, ${formatBytes(job.image.bytes)}: osv-scanner list ${outcome}, ${seconds(start)}`)
    if (typeof listing === 'string') {
      if (listing === RENAMED) job.reads.set(tool.name, listing)
      return
    }
    found.set(job, listing.packages)
    if (folder && listing.complete) await keepList(folder, job.image.id, tool.name, tool.version, listing.packages)
  })
  return found
}

// ─── The images ────────────────────────────────────────────────────────────

export async function scanImages(run: Run, options: ImageOptions): Promise<ImageResult> {
  const problems = new Map<Scanner, string>()
  const listed = await run('docker', ['image', 'ls', '--no-trunc', '--format', 'json'])
  if (listed.code === NOT_FOUND) return { places: [], skipped: 'docker is not installed', problems }
  if (listed.code !== 0) return { places: [], skipped: `docker cannot list the images: ${(listed.stderr || listed.stdout).trim().split('\n')[0]}`, problems }
  const images = parseImages(listed.stdout)
  const used = await usedImages(run)
  if (options.lists) await dropLists(options.lists, images.map((image) => image.id))
  const jobs = images.map((image, index): Job => ({ image, place: imagePlace(image, options.system, used), step: `image ${index + 1} of ${images.length}`, reads: new Map() }))
  const size = options.parallel ?? parallelImages(freemem())
  const [tool] = options.tools
  if (tool && jobs.length > 0) {
    await dropAbandoned(tool.temp.local)
    const folder = await mkdtemp(join(tool.temp.local, FOLDER_PREFIX))
    try {
      await readJobs({ run, options, jobs, limit: limiter(size), problems, folder: basename(folder) }, size)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
  for (const job of jobs) fill(job, options.tools)
  return { places: jobs.map((job) => job.place), problems }
}

async function readJobs(work: Work, size: number): Promise<void> {
  const { tools, log } = work.options
  log?.(`reading ${work.jobs.length} image(s), ${size} at a time`)
  const readers: Record<Scanner, (work: Work, tool: Tool) => Promise<void>> = { 'osv-scanner': readWithOsv, trivy: readWithTrivy, grype: readWithGrype }
  // runs scanners concurrently only at maximum memory budget because matching Ubuntu packages uses over 2 GB
  if (size === MAX_PARALLEL) await Promise.all(tools.map((tool) => readers[tool.name](work, tool)))
  else for (const tool of tools) await readers[tool.name](work, tool)
}

// merges scanner results onto the image place in deterministic scanner order rather than completion order
function fill(job: Job, tools: Tool[]): void {
  const { place } = job
  const findings: Finding[] = []
  const packages = new Set<string>()
  for (const tool of tools) {
    const read = job.reads.get(tool.name)
    if (read === undefined || typeof read === 'string') {
      place.notes.push(`${tool.name} could not read it: ${read ?? 'no result'}`)
      continue
    }
    findings.push(...read.findings)
    for (const pkg of read.packages) packages.add(pkg)
    for (const note of read.notes) if (!place.notes.includes(note)) place.notes.push(note)
    place.tools.push(tool.name)
  }
  place.findings = mergeFindings(findings)
  place.packages = packages.size
}

function imagePlace(image: DockerImage, system: string, used: Set<string> | undefined): Place {
  const short = image.id.replace(/^sha256:/, '').slice(0, 12)
  const place: Place = { system, kind: 'image', label: image.names.join(', ') || `<none> ${short}`, path: image.id, bytes: image.bytes, packages: 0, findings: [], notes: [], tools: [] }
  // removes unused images by tag so shared IDs stay intact, falling back to ID for untagged images
  if (used && !used.has(image.id)) {
    place.unused = { reason: 'no container uses it', command: `docker image rm ${image.names.length > 0 ? image.names.join(' ') : short}` }
  }
  return place
}
