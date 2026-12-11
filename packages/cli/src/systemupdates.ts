import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WINDOWS_UPDATE, type Finding, type Place, type Severity } from '@chade/daemon'
import { severityOf } from './osv.js'
import type { Fetch } from './registries.js'

// ─── Windows Update ────────────────────────────────────────────────────────
// Windows Update knows which update applies to the machine, which the advisories alone cannot tell:
// a product of Microsoft is named in them for each version of Windows, and an update replaces those before it.

// lists the updates not installed, which Windows Update decides against its server, Microsoft or the one of the organization,
// and needs no administrator, as it only reads
export const WINDOWS_UPDATE_SCRIPT = [
  '$searcher = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()',
  `$result = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")`,
  '$list = @(foreach ($u in $result.Updates) {',
  '  [pscustomobject]@{ Title = $u.Title; KB = @($u.KBArticleIDs); Severity = $u.MsrcSeverity; CVEs = @($u.CveIDs);',
  "    Categories = @($u.Categories | ForEach-Object { $_.Name }); Date = $u.LastDeploymentChangeTime.ToString('o') }",
  '})',
  'ConvertTo-Json -InputObject $list -Depth 4 -Compress',
].join('\n')

export interface WindowsUpdate {
  title: string
  kb: string
  // The level Microsoft gives the update, Critical, Important, Moderate or Low, absent for most cumulative updates.
  severity?: string
  cves: string[]
  date: string
}

interface RawUpdate {
  Title?: string
  KB?: string[]
  Severity?: string | null
  CVEs?: string[]
  Categories?: string[]
  Date?: string
}

// keeps the security updates alone, as the definitions of Defender and the tool that removes malware fix no vulnerability of the machine
export function readWindowsUpdates(text: string): WindowsUpdate[] {
  const trimmed = text.replace(/^﻿/, '').trim()
  if (trimmed === '') return []
  const raw = JSON.parse(trimmed) as RawUpdate[]
  return raw
    .filter((one) => one.Categories?.includes('Security Updates') || one.Severity || (one.CVEs?.length ?? 0) > 0)
    .map((one) => ({
      title: (one.Title ?? '').replace(/ \(KB\d+\)/, ''),
      kb: one.KB?.[0] ?? '',
      ...(one.Severity ? { severity: one.Severity } : {}),
      cves: one.CVEs ?? [],
      date: one.Date ?? '',
    }))
}

// ─── The advisories of Microsoft ───────────────────────────────────────────
// Windows Update names no CVE for a cumulative update of Windows or of .NET Framework,
// and the CVRF document of each month names the KBs that fix each CVE.

export interface MsrcFix {
  cve: string
  title: string
  score?: number
  severity?: string
}

// The CVEs that each KB fixes, by the number of the KB.
export type MsrcIndex = Record<string, MsrcFix[]>

interface CvrfVulnerability {
  CVE?: string
  Title?: { Value?: string }
  Threats?: { Type?: number; Description?: { Value?: string }; ProductID?: string[] }[]
  CVSSScoreSets?: { BaseScore?: number; ProductID?: string[] }[]
  Remediations?: { Type?: number; Description?: { Value?: string }; ProductID?: string[] }[]
}

// The type of a remediation that is an update, and of a threat that is the level of Microsoft.
const VENDOR_FIX = 2
const SEVERITY = 3

// takes the score and the level of the products a KB fixes, as one CVE can weigh more on one product than on another,
// and falls back on those of the whole CVE when none names these products, which a few advisories do
function fixOf(cve: string, vulnerability: CvrfVulnerability, products: Set<string>): MsrcFix {
  const mine = (ids: string[] | undefined) => (ids ?? []).some((id) => products.has(id))
  const sets = vulnerability.CVSSScoreSets ?? []
  const scores = (sets.some((set) => mine(set.ProductID)) ? sets.filter((set) => mine(set.ProductID)) : sets).map((set) => set.BaseScore ?? 0)
  const levels = (vulnerability.Threats ?? []).filter((threat) => threat.Type === SEVERITY)
  const severity = (levels.find((threat) => mine(threat.ProductID)) ?? levels[0])?.Description?.Value
  return { cve, title: vulnerability.Title?.Value ?? '', ...(scores.length > 0 ? { score: Math.max(...scores) } : {}), ...(severity ? { severity } : {}) }
}

// adds the fixes of a month to those known, a CVE once for each KB
function addFixes(index: MsrcIndex, kb: string, fixes: MsrcFix[]): void {
  const known = (index[kb] ??= [])
  for (const fix of fixes) if (!known.some((one) => one.cve === fix.cve)) known.push(fix)
}

export function indexCvrf(document: { Vulnerability?: CvrfVulnerability[] }): MsrcIndex {
  const index: MsrcIndex = {}
  for (const vulnerability of document.Vulnerability ?? []) {
    const cve = vulnerability.CVE
    if (!cve) continue
    for (const remediation of vulnerability.Remediations ?? []) {
      const kb = remediation.Description?.Value ?? ''
      if (remediation.Type === VENDOR_FIX && /^\d+$/.test(kb)) addFixes(index, kb, [fixOf(cve, vulnerability, new Set(remediation.ProductID ?? []))])
    }
  }
  return index
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// names the month of each update and the month before, as an update can be released again after the month that first named it
export function cvrfMonths(dates: string[]): string[] {
  const months = new Map<number, string>()
  for (const date of dates) {
    const parsed = new Date(date)
    if (Number.isNaN(parsed.getTime())) continue
    for (const back of [1, 0]) {
      const month = parsed.getUTCFullYear() * 12 + parsed.getUTCMonth() - back
      months.set(month, `${Math.floor(month / 12)}-${MONTHS[month % 12]}`)
    }
  }
  return [...months.entries()].sort(([a], [b]) => a - b).map(([, name]) => name)
}

export interface MsrcOptions {
  // The folder the index of each month is kept in, beside the configuration.
  folder: string
  offline: boolean
  fetch: Fetch
}

const CVRF = 'https://api.msrc.microsoft.com/cvrf/v3.0/cvrf'
// A month of advisories is about 20 MB.
const CVRF_TIMEOUT_MS = 120_000

// downloads the advisories of a month and keeps their index, or says why it cannot
async function downloadMonth(month: string, file: string, options: MsrcOptions): Promise<MsrcIndex | string> {
  try {
    const response = await options.fetch(`${CVRF}/${month}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(CVRF_TIMEOUT_MS) })
    if (!response.ok) return `api.msrc.microsoft.com answered ${response.status}`
    const read = indexCvrf((await response.json()) as { Vulnerability?: CvrfVulnerability[] })
    await mkdir(options.folder, { recursive: true })
    await writeFile(file, JSON.stringify(read))
    return read
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// reads the index of a month from the file a download kept, or says why there is none
async function keptMonth(month: string, file: string, problem: string | undefined): Promise<{ read?: MsrcIndex; problem?: string }> {
  const read = await readFile(file, 'utf8').then(
    (text) => JSON.parse(text) as MsrcIndex,
    () => undefined,
  )
  if (read) return { read, ...(problem ? { problem: `the advisories of ${month} cannot be downloaded, ${problem}, and those kept are read` } : {}) }
  const why = problem ? `cannot be downloaded, ${problem}` : 'were never downloaded'
  return { problem: `the advisories of ${month} ${why}` }
}

// downloads each month at each scan, as Microsoft revises its advisories after their release, and keeps its index for an offline scan
export async function loadMsrc(months: string[], options: MsrcOptions): Promise<{ index: MsrcIndex; problems: string[] }> {
  const index: MsrcIndex = {}
  const problems: string[] = []
  for (const month of months) {
    const file = join(options.folder, `${month}.json`)
    const downloaded = options.offline ? undefined : await downloadMonth(month, file, options)
    const { read, problem } = typeof downloaded === 'object' ? { read: downloaded, problem: undefined } : await keptMonth(month, file, downloaded)
    if (problem) problems.push(problem)
    for (const [kb, fixes] of Object.entries(read ?? {})) addFixes(index, kb, fixes)
  }
  return { index, problems }
}

const MSRC_LEVELS: Record<string, Severity> = { critical: 'critical', important: 'high', moderate: 'medium', low: 'low' }

function msrcLevel(severity: string | undefined): Severity {
  return MSRC_LEVELS[severity?.toLowerCase() ?? ''] ?? 'unknown'
}

// makes each CVE a finding, as a package's advisories are, so that a CVE is found by the filter of the page, and fixed by installing the KB
export function windowsPlace(system: string, updates: WindowsUpdate[], index: MsrcIndex): Place {
  const findings: Finding[] = []
  for (const update of updates) {
    const finding = { ecosystem: WINDOWS_UPDATE, package: update.title, version: '', fixed: `KB${update.kb}`, malicious: false, tools: [WINDOWS_UPDATE] }
    const known = index[update.kb] ?? []
    const named = new Set(known.map((one) => one.cve))
    for (const fix of known) {
      const severity = fix.score === undefined ? msrcLevel(fix.severity) : severityOf(String(fix.score), [])
      findings.push({ ...finding, ids: [fix.cve, `KB${update.kb}`], summary: fix.title, severity })
    }
    for (const cve of update.cves.filter((one) => !named.has(one))) findings.push({ ...finding, ids: [cve, `KB${update.kb}`], summary: update.title, severity: msrcLevel(update.severity) })
    if (findings.every((one) => one.fixed !== finding.fixed)) findings.push({ ...finding, ids: [`KB${update.kb}`], summary: update.title, severity: msrcLevel(update.severity) })
  }
  // counts no package, as an update of the system is none
  return { system, kind: 'system', label: WINDOWS_UPDATE, path: WINDOWS_UPDATE, packages: 0, findings, notes: [], tools: [WINDOWS_UPDATE] }
}

// ─── apt ───────────────────────────────────────────────────────────────────

export interface AptUpgrade {
  name: string
  current: string
  candidate: string
  // The pocket of the distribution that gives the update, such as noble-security.
  suite: string
}

// reads apt list --upgradable, a line such as libssl3t64/noble-updates,noble-security 3.0.13-0ubuntu3.7 amd64 [upgradable from: 3.0.13-0ubuntu3.6]
export function readAptUpgradable(text: string): AptUpgrade[] {
  const upgrades: AptUpgrade[] = []
  for (const line of text.split('\n')) {
    const match = /^([^/\s]+)\/(\S+) (\S+) \S+ \[upgradable from: ([^\]]+)\]/.exec(line.trim())
    if (!match) continue
    const suite = match[2].split(',').find((one) => one.endsWith('-security'))
    if (suite) upgrades.push({ name: match[1], current: match[4], candidate: match[3], suite })
  }
  return upgrades
}

const DAY_MS = 24 * 3600 * 1000
// apt reads its lists again each day when its timer runs, so older lists say that it does not.
const STALE_DAYS = 7

// gives no level, as apt does not tell it, and a security update of the distribution is installed whatever its level
export function aptPlace(system: string, distribution: string, upgrades: AptUpgrade[], listsDate: number | undefined, now: number): Place {
  const findings: Finding[] = upgrades.map((one) => ({
    ecosystem: distribution,
    package: one.name,
    version: one.current,
    ids: [],
    summary: `A security update of ${one.suite}`,
    severity: 'unknown',
    fixed: one.candidate,
    malicious: false,
    tools: ['apt'],
  }))
  const days = listsDate === undefined ? undefined : Math.floor((now - listsDate) / DAY_MS)
  const notes = days !== undefined && days >= STALE_DAYS ? [`the package lists are ${days} days old, so a newer update is not known: sudo apt update reads them again`] : []
  return { system, kind: 'system', label: 'apt', path: 'apt', packages: 0, findings, notes, tools: ['apt'] }
}
