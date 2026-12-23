import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Finding, Place, ToolUse } from '@chade/daemon'
import type { Progress } from './activity.js'
import { isDay, isObject, parseIncidents, parseInventory, parseScan, type Config, type Incident, type ScanConfig } from './config.js'
import { matchIds, plainVersion } from './merge.js'
import { expandHome } from './paths.js'
import type { Fetch } from './registries.js'

// reads what an organization shares with its machines, from an API that the user chooses,
// and compares it on the machine, so that the API learns nothing about what is installed

// tells what a user may change: anything, only what makes a check more severe, or nothing
type Override = 'allow' | 'stricter' | 'deny'

interface Section<T> {
  override: Override
  values: T
}

// accepts one vulnerability until its last day, in UTC
export interface Exception {
  id: string
  until: string
  reason: string
  package?: string
  version?: string
  images?: string[]
}

export interface Organization {
  incidents: Section<Incident[]>
  exceptions: Section<Exception[]>
  scan: Section<Partial<ScanConfig>>
  inventory: Section<{ name: string; github: string }[]>
}

const ROUTES = ['incidents', 'exceptions', 'config'] as const
type Route = (typeof ROUTES)[number]
type Bodies = Record<Route, unknown>

// keeps the answers as they came, so that a later chade reads what this one does not know
interface Copy {
  url: string
  date: string
  etags: Partial<Record<Route, string>>
  bodies: Bodies
}

export function organizationFile(configFile: string): string {
  return join(dirname(configFile), 'organization.json')
}

// ─── Reading the answers ───────────────────────────────────────────────────

// keeps the known keys only, because an API adds keys over time, and an unknown one never has an effect
function pick(raw: unknown, where: string, keys: string[]): Record<string, unknown> {
  if (!isObject(raw)) throw new Error(`${where} is not a mapping`)
  return Object.fromEntries(keys.filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]]))
}

function section<T>(raw: unknown, where: string, read: (values: unknown) => T): Section<T> {
  const { override, values } = pick(raw, where, ['override', 'values'])
  // refuses a policy that it does not know, rather than give the user more rights than the organization does
  if (override !== 'allow' && override !== 'stricter' && override !== 'deny') throw new Error(`${where} has an unknown override`)
  return { override, values: read(values) }
}

function each(raw: unknown, where: string, keys: string[]): Record<string, unknown>[] {
  if (!Array.isArray(raw)) throw new Error(`${where} is not a list`)
  return raw.map((one) => pick(one, where, keys))
}

function parseException(raw: Record<string, unknown>): Exception {
  const { id, until, reason, package: name, version, images } = raw
  if (typeof id !== 'string' || typeof reason !== 'string' || !isDay(until)) throw new Error('an exception has no id, reason or last day')
  if ([name, version].some((one) => one !== undefined && typeof one !== 'string')) throw new Error(`the exception ${id} has a wrong package or version`)
  if (images !== undefined && (!Array.isArray(images) || images.some((one) => typeof one !== 'string'))) throw new Error(`the exception ${id} has wrong images`)
  return { ...raw, id, reason, until }
}

export function parseOrganization(bodies: Bodies): Organization {
  const config = pick(bodies.config, 'config', ['scan', 'inventory'])
  return {
    incidents: section(bodies.incidents, 'incidents', (raw) => parseIncidents(each(raw, 'incidents', ['id', 'publishers', 'from', 'to', 'reference']))),
    exceptions: section(bodies.exceptions, 'exceptions', (raw) => each(raw, 'exceptions', ['id', 'until', 'reason', 'package', 'version', 'images']).map(parseException)),
    scan: section(config.scan, 'scan', (raw) => parseScan(pick(raw, 'scan', ['unusedDays', 'skip']))),
    inventory: section(config.inventory, 'inventory', (raw) => parseInventory({ tools: each(pick(raw, 'inventory', ['tools']).tools ?? [], 'inventory.tools', ['name', 'github']) }).tools),
  }
}

// ─── Asking the API ────────────────────────────────────────────────────────

const TIMEOUT_MS = 20_000

export interface OrganizationOptions {
  // holds the copy of the last answers
  file: string
  home: string
  env: NodeJS.ProcessEnv
  offline: boolean
  fetch?: Fetch
  now?: number
  log?: Progress
}

async function readToken(config: NonNullable<Config['organization']>, options: OrganizationOptions): Promise<string> {
  const given = options.env.CHADE_ORGANIZATION_TOKEN
  if (given) return given.trim()
  if (config.tokenFile === undefined) throw new Error('no token: organization.tokenFile names its file, or CHADE_ORGANIZATION_TOKEN gives it')
  const file = expandHome(config.tokenFile, options.home)
  const info = await stat(file).catch(() => undefined)
  if (!info) throw new Error(`the file of the token, ${config.tokenFile}, does not exist`)
  // reads no permission on Windows, where the mode of a file says nothing about the other users
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) throw new Error(`other users can read the file of the token: chmod 600 ${config.tokenFile}`)
  return (await readFile(file, 'utf8')).trim()
}

async function readCopy(file: string, url: string): Promise<Copy | undefined> {
  try {
    const copy = JSON.parse(await readFile(file, 'utf8')) as Copy
    // forgets the data of another organization
    return copy.url === url ? copy : undefined
  } catch {
    return undefined
  }
}

// writes beside the file and renames, so that a scan and an hourly check at the same time never leave half a file
async function saveCopy(file: string, copy: Copy): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const part = `${file}.${process.pid}.part`
  await writeFile(part, `${JSON.stringify(copy)}\n`, { mode: 0o600 })
  await rename(part, file)
}

async function ask(url: string, token: string, copy: Copy | undefined, options: OrganizationOptions): Promise<Copy> {
  const read = async (route: Route): Promise<{ route: Route; etag?: string; body: unknown }> => {
    const etag = copy?.etags[route]
    const response = await (options.fetch ?? fetch)(`${url}/v1/${route}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(etag ? { 'If-None-Match': etag } : {}) },
      // follows no redirection, because the token belongs to this address only
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 304 && copy) return { route, etag, body: copy.bodies[route] }
    if (response.status === 401 || response.status === 403) throw new Error('it refuses the token')
    if (!response.ok) throw new Error(`/v1/${route} answers ${response.status}`)
    return { route, etag: response.headers.get('etag') ?? undefined, body: await response.json() }
  }
  const answers = await Promise.all(ROUTES.map(read))
  return {
    url,
    date: new Date(options.now ?? Date.now()).toISOString(),
    etags: Object.fromEntries(answers.filter((one) => one.etag).map((one) => [one.route, one.etag])),
    bodies: Object.fromEntries(answers.map((one) => [one.route, one.body])) as Bodies,
  }
}

// gives the cause that fetch hides behind "fetch failed", such as ECONNREFUSED
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause as { code?: string } | undefined
  return cause?.code ? `${error.message}, ${cause.code}` : error.message
}

export interface Loaded {
  organization?: Organization
  // names the API among the scanners, with why its data is old or missing
  use?: Pick<ToolUse, 'tool' | 'problem'>
}

function fromCopy(copy: Copy | undefined): Organization | undefined {
  try {
    return copy && parseOrganization(copy.bodies)
  } catch {
    return undefined
  }
}

// reads the saved copy alone, for what shows a scan already made
export async function savedOrganization(config: Config | undefined, file: string): Promise<Organization | undefined> {
  const url = config?.organization?.url
  return url === undefined ? undefined : fromCopy(await readCopy(file, url))
}

// asks the API, and falls back on the copy of its last answers, because a scan never depends on the network
export async function loadOrganization(config: Config | undefined, options: OrganizationOptions): Promise<Loaded> {
  if (!config?.organization) return {}
  const { url } = config.organization
  const tool = new URL(url).host
  const copy = await readCopy(options.file, url)
  let reason = 'not asked, as the scan is offline'
  if (!options.offline) {
    try {
      const fresh = await ask(url, await readToken(config.organization, options), copy, options)
      const organization = parseOrganization(fresh.bodies)
      await saveCopy(options.file, fresh)
      options.log?.(`organization: ${organization.incidents.values.length} incident(s) and ${organization.exceptions.values.length} exception(s) of ${tool}`)
      return { organization, use: { tool } }
    } catch (error) {
      reason = reasonOf(error)
    }
  }
  const organization = fromCopy(copy)
  const problem = organization && copy ? `${reason}, the copy of ${copy.date.slice(0, 16).replace('T', ' ')} UTC is used` : `${reason}, and there is no copy, so its data is missing`
  options.log?.(`organization: ${tool}: ${problem}`)
  return { ...(organization ? { organization } : {}), use: { tool, problem } }
}

// ─── The policy ────────────────────────────────────────────────────────────

function mergeById<T extends object>(kept: T[], more: T[], key: (one: T) => string): T[] {
  const known = new Set(kept.map(key))
  return [...kept, ...more.filter((one) => !known.has(key(one)))]
}

function scanOf(local: Partial<ScanConfig>, { override, values }: Organization['scan']): Partial<ScanConfig> {
  if (override === 'deny') return values
  if (override === 'allow') return { ...values, ...local }
  // finds more with fewer days, and with fewer parts left out
  const days = [local.unusedDays, values.unusedDays].filter((one) => one !== undefined)
  const shared = values.skip && local.skip ? local.skip.filter((part) => values.skip?.includes(part)) : (values.skip ?? local.skip)
  return { ...(days.length > 0 ? { unusedDays: Math.min(...days) } : {}), ...(shared ? { skip: shared } : {}) }
}

function incidentsOf(local: Incident[], { override, values }: Organization['incidents']): Incident[] {
  if (override === 'deny') return values
  const id = (one: Incident): string => one.id
  return override === 'allow' ? mergeById(local, values, id) : mergeById(values, local, id)
}

// gives the configuration that applies, what the user set changed only as far as the organization says
export function withOrganization(config: Config, organization: Organization | undefined): Config {
  if (!organization) return config
  const { inventory } = organization
  const tools = inventory.override === 'allow' ? mergeById(config.inventory?.tools ?? [], inventory.values, (one) => one.name) : inventory.values
  return {
    ...config,
    incidents: incidentsOf(config.incidents ?? [], organization.incidents),
    scan: scanOf(config.scan ?? {}, organization.scan),
    inventory: { skip: config.inventory?.skip ?? [], tools },
  }
}

// ─── The exceptions ────────────────────────────────────────────────────────

// matches a name against a pattern where * stands for any text, without a regular expression, which a pattern could make slow
export function globMatches(pattern: string, name: string): boolean {
  const parts = pattern.split('*')
  const first = parts[0]
  const last = parts.at(-1) ?? ''
  if (parts.length === 1) return pattern === name
  if (!name.startsWith(first) || !name.endsWith(last) || name.length < first.length + last.length) return false
  let at = first.length
  for (const part of parts.slice(1, -1)) {
    const next = name.indexOf(part, at)
    if (next === -1) return false
    at = next + part.length
  }
  return at <= name.length - last.length
}

function accepts(exception: Exception, place: Place, finding: Finding): boolean {
  // needs the version of a malicious package, because its advisory often covers every later one as well
  if (finding.malicious && (exception.package === undefined || exception.version === undefined)) return false
  if (exception.package !== undefined && exception.package.toLowerCase() !== finding.package.toLowerCase()) return false
  if (exception.version !== undefined && plainVersion(exception.version) !== plainVersion(finding.version)) return false
  if (exception.images === undefined) return true
  const { images } = exception
  return place.kind === 'image' && place.label.split(', ').some((name) => images.some((pattern) => globMatches(pattern, name)))
}

// sets apart what the organization accepts, each time the findings are read and never in the saved scan,
// so that a finding counts again the day after its exception ends
export function acceptFindings(places: Place[], organization: Organization | undefined, now = Date.now()): Place[] {
  const today = new Date(now).toISOString().slice(0, 10)
  const current = (organization?.exceptions.values ?? []).filter((one) => one.until >= today)
  if (current.length === 0) return places
  // reads the identifiers of each exception and of each finding once, because a scan has tens of thousands of findings
  const known = current.map((exception) => ({ exception, ids: matchIds(exception.id) }))
  return places.map((place) => {
    const findings: Finding[] = []
    const accepted: NonNullable<Place['accepted']> = []
    for (const finding of place.findings) {
      const own = new Set(finding.ids.flatMap(matchIds))
      const exception = known.find(({ exception: one, ids }) => ids.some((id) => own.has(id)) && accepts(one, place, finding))?.exception
      if (exception) accepted.push({ ...finding, until: exception.until, reason: exception.reason })
      else findings.push(finding)
    }
    return accepted.length > 0 ? { ...place, findings, accepted } : place
  })
}
