import type { Finding, Severity } from '@chade/daemon'
import { mergeFindings } from './merge.js'
import { compareVersions, severityOf } from './osv.js'
import type { Fetch } from './registries.js'

// The advisories of Node.js itself, which the scanners do not match, as no package manager lists a Node.js that nvm or an installer put there.
// Neither source is enough alone: the list of the project is complete and comes days late, and OSV has the urgent ones within hours and few others.
// Both are downloaded whole, so neither learns which version the machine has.

const PROJECT = 'https://raw.githubusercontent.com/nodejs/security-wg/main/vuln/core/index.json'
const SCHEDULE = 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json'
const OSV = 'https://api.osv.dev/v1/query'
const KEV = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json'
const TIMEOUT_MS = 60_000

export const NODE = 'Node.js'

export interface NodeAdvisory {
  ids: string[]
  summary: string
  severity: Severity
  source: string
  // The ranges as the project writes them, 22.x || 24.x, and ^22.23.4 || ^24.22.1 for what fixes them.
  vulnerable?: string
  patched?: string
  // The ranges as OSV writes them.
  ranges?: { introduced: string; fixed?: string }[]
}

export interface Advisories {
  node: NodeAdvisory[]
  // The last day of each major version, by its number.
  ends: Record<string, string>
  exploited: string[]
}

const LEVELS = new Set(['critical', 'high', 'medium', 'low'])

interface ProjectEntry {
  cve?: string[]
  vulnerable?: string
  patched?: string
  description?: string
  overview?: string
  severity?: string
}

export function readProject(entries: Record<string, ProjectEntry>): NodeAdvisory[] {
  return Object.values(entries).map((one) => ({
    ids: one.cve ?? [],
    summary: one.description ?? one.overview?.split('\n')[0] ?? '',
    severity: LEVELS.has(one.severity ?? '') ? (one.severity as Severity) : 'unknown',
    source: 'nodejs.org',
    vulnerable: one.vulnerable ?? '',
    patched: one.patched ?? '',
  }))
}

interface OsvAnswer {
  vulns?: {
    id: string
    aliases?: string[]
    summary?: string
    withdrawn?: string
    database_specific?: { severity?: string }
    affected?: { package?: { name?: string; ecosystem?: string }; ranges?: { events?: { introduced?: string; fixed?: string }[] }[] }[]
  }[]
}

export function readOsvNode(answer: OsvAnswer): NodeAdvisory[] {
  return (answer.vulns ?? [])
    .filter((one) => !one.withdrawn)
    .map((one) => ({
      ids: [one.id, ...(one.aliases ?? [])],
      summary: one.summary ?? '',
      severity: severityOf(undefined, [one]),
      source: 'osv.dev',
      ranges: (one.affected ?? [])
        .filter((affected) => affected.package?.name === 'node')
        .flatMap((affected) => affected.ranges ?? [])
        .flatMap((range) => pairs(range.events ?? [])),
    }))
}

// Each introduced version with the fixed one that follows it.
function pairs(events: { introduced?: string; fixed?: string }[]): { introduced: string; fixed?: string }[] {
  const found: { introduced: string; fixed?: string }[] = []
  for (const event of events) {
    const last = found.at(-1)
    if (event.introduced !== undefined) found.push({ introduced: event.introduced })
    else if (event.fixed !== undefined && last) last.fixed = event.fixed
  }
  return found
}

// ─── Matching ──────────────────────────────────────────────────────────────

const majorOf = (version: string): number => Number.parseInt(version, 10)

// One condition of the list of the project: 22.x, ^22.23.4, >= 10.9.0 or <= 10, a bare version of a fix read as the start of its major version.
function meets(version: string, condition: string): boolean {
  const match = /^(\^|>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+)*)(?:\.x)*$/.exec(condition.trim())
  if (!match) return false
  const [, operator, bound] = match
  // <= 10 holds every version of 10.
  if (!bound.includes('.')) {
    const difference = majorOf(version) - majorOf(bound)
    if (operator === '<=') return difference <= 0
    if (operator === '<') return difference < 0
    if (operator === '>') return difference > 0
    if (operator === '>=') return difference >= 0
    return difference === 0
  }
  const order = compareVersions(version, bound)
  if (operator === '>=') return order >= 0
  if (operator === '<=') return order <= 0
  if (operator === '>') return order > 0
  if (operator === '<') return order < 0
  return majorOf(version) === majorOf(bound) && order >= 0
}

export const inRange = (version: string, range: string): boolean => range.split('||').some((condition) => meets(version, condition))

// The version of the same major version that fixes it, as moving to another one is a migration.
function fixOf(version: string, patched: string): string | undefined {
  return patched
    .split('||')
    .map((condition) => condition.trim().replace(/^\D+/, ''))
    .find((fixed) => /^\d+\.\d+\.\d+$/.test(fixed) && majorOf(fixed) === majorOf(version))
}

function matched(version: string, advisory: NodeAdvisory): { fixed?: string } | undefined {
  if (advisory.ranges) {
    const range = advisory.ranges.find((one) => compareVersions(version, one.introduced) >= 0 && (one.fixed === undefined || compareVersions(version, one.fixed) < 0))
    return range && (range.fixed ? { fixed: range.fixed } : {})
  }
  if (!inRange(version, advisory.vulnerable ?? '') || inRange(version, advisory.patched ?? '')) return undefined
  const fixed = fixOf(version, advisory.patched ?? '')
  return fixed ? { fixed } : {}
}

export function nodeFindings(version: string, advisories: NodeAdvisory[]): Finding[] {
  const findings = advisories.flatMap((one): Finding[] => {
    const match = matched(version, one)
    return match ? [{ ecosystem: NODE, package: NODE, version, ids: one.ids, summary: one.summary, severity: one.severity, ...match, malicious: false, tools: [one.source] }] : []
  })
  return mergeFindings(findings)
}

// A major version past its end is not named by the new advisories, so no finding is no proof.
export function endNote(version: string, ends: Record<string, string>, now: number): string | undefined {
  const end = ends[String(majorOf(version))]
  return end && Date.parse(end) < now ? `${NODE} ${majorOf(version)} is past its end of life since ${end}, so it gets no more fixes and new advisories do not name it` : undefined
}

// ─── Reading ───────────────────────────────────────────────────────────────

async function ask<T>(fetch: Fetch, url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`)
  return (await response.json()) as T
}

export interface Loaded {
  advisories: Advisories
  // Why a source could not be read, by its name, what it gave the last time being used instead.
  problems: Map<string, string>
}

export const SOURCES = ['nodejs.org', 'osv.dev', 'CISA'] as const

export async function loadAdvisories(fetch: Fetch, kept: Advisories | undefined): Promise<Loaded> {
  const problems = new Map<string, string>()
  const advisories: Advisories = kept ?? { node: [], ends: {}, exploited: [] }
  const read = async (source: string, work: () => Promise<void>): Promise<void> => {
    try {
      await work()
    } catch (error) {
      problems.set(source, `not updated: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const replace = (source: string, found: NodeAdvisory[]): void => {
    advisories.node = [...advisories.node.filter((one) => one.source !== source), ...found]
  }
  await Promise.all([
    read('nodejs.org', async () => {
      const [project, schedule] = await Promise.all([ask<Record<string, ProjectEntry>>(fetch, PROJECT), ask<Record<string, { end?: string }>>(fetch, SCHEDULE)])
      replace('nodejs.org', readProject(project))
      advisories.ends = Object.fromEntries(Object.entries(schedule).flatMap(([name, { end }]) => (end ? [[name.replace(/^v/, ''), end]] : [])))
    }),
    read('osv.dev', async () => {
      const body = JSON.stringify({ package: { name: 'node', ecosystem: 'npm' } })
      replace('osv.dev', readOsvNode(await ask<OsvAnswer>(fetch, OSV, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })))
    }),
    read('CISA', async () => {
      const list = await ask<{ vulnerabilities?: { cveID?: string }[] }>(fetch, KEV)
      advisories.exploited = (list.vulnerabilities ?? []).flatMap((one) => (one.cveID ? [one.cveID.toUpperCase()] : []))
    }),
  ])
  return { advisories, problems }
}
