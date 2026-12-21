// defines the scan model shared by chade scan, --json output and the web interface

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown'

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'unknown']

// represents one advisory on one installed package in a place
export interface Finding {
  ecosystem: string
  package: string
  version: string
  // lists the primary advisory identifier first, followed by aliases
  ids: string[]
  summary: string
  severity: Severity
  // holds the first version that fixes the advisory, absent when none exists yet
  fixed?: string
  // flags packages marked malicious by OSV, which require removal and host inspection rather than an update
  malicious: boolean
  // lists every scanner that reported this finding, because one tool misses what another finds
  tools: string[]
  // marks a suspicion that no scanner gives: its publisher had an incident when it was built or installed
  incident?: { reference?: string }
}

export interface AcceptedFinding extends Finding {
  // gives the last day, in UTC, after which the finding counts again
  until: string
  reason: string
}

// names the ecosystem, the place and the tool of the updates of Windows, which the scan writes and the page links to Microsoft
export const WINDOWS_UPDATE = 'Windows Update'

export type PlaceKind = 'system' | 'runtime' | 'machine' | 'repository' | 'cache' | 'image'

// represents an install location on disk (system, repository, cache, runtime or container image)
export interface Place {
  system: string
  kind: PlaceKind
  label: string
  // holds the system-formatted path or container image ID
  path: string
  // names the repository of a place of a repository by its path, so that its page finds its findings, a nested repository included
  repository?: string
  bytes?: number
  packages: number
  findings: Finding[]
  // holds the findings that the organization accepts until a day, set apart so that no count nor alert holds them
  accepted?: AcceptedFinding[]
  // records place-level notices such as an end-of-life operating system
  notes: string[]
  // records why the place appears unused and the command that removes it
  unused?: { reason: string; command: string }
  // lists the scanners that read this place
  tools: string[]
  // holds the version of a runtime place itself rather than an inner package
  version?: string
  // lists active processes or containers using this runtime, because updates take effect only after restart
  running?: string[]
  // gives the remediation command or manual action when no single command applies
  command?: string
  advice?: string
  // marks a cached runtime so it raises no alert unless something runs it
  cached?: boolean
}

// records one scanner invocation on a system with its version or failure reason
export interface ToolUse {
  system: string
  part: 'packages' | 'images' | 'updates' | 'runtimes' | 'organization'
  tool: string
  version?: string
  problem?: string
}

// records a scan part skipped because no scanner could run it
export interface Skipped {
  system: string
  part: string
  reason: string
  // points to the docs/scan.md section explaining how to resolve the skip
  guide?: string
}

export interface Scan {
  machine: string
  date: string
  places: Place[]
  tools: ToolUse[]
  skipped: Skipped[]
}

// orders findings with malicious packages first, then by severity
export function severityRank(finding: Finding): number {
  return finding.malicious ? -1 : SEVERITIES.indexOf(finding.severity)
}

// summarizes scan totals shown in the report and page header
export interface Counts {
  malicious: number
  severities: Record<Severity, number>
  unusedBytes: number
  unused: number
}

export function countsOf(value: Scan): Counts {
  const counts: Counts = { malicious: 0, severities: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 }, unusedBytes: 0, unused: 0 }
  for (const place of value.places) {
    for (const finding of place.findings) {
      if (finding.malicious) counts.malicious++
      else counts.severities[finding.severity]++
    }
    if (place.unused) {
      counts.unused++
      counts.unusedBytes += place.bytes ?? 0
    }
  }
  return counts
}

// groups an accepted finding of several places, because one exception often covers many images
export interface AcceptedGroup {
  finding: AcceptedFinding
  places: Place[]
}

export function acceptedOf(places: Place[]): AcceptedGroup[] {
  const groups = new Map<string, AcceptedGroup>()
  for (const place of places) {
    for (const finding of place.accepted ?? []) {
      const key = [finding.ids[0], finding.package, finding.version, finding.until, finding.reason].join('\n')
      const known = groups.get(key)
      if (!known) groups.set(key, { finding, places: [place] })
      else if (!known.places.includes(place)) known.places.push(place)
    }
  }
  // gives those that end first at the top, as they need a decision first
  return [...groups.values()].sort((a, b) => a.finding.until.localeCompare(b.finding.until) || severityRank(a.finding) - severityRank(b.finding))
}

// counts the findings of the places of each repository, which its page links to
export interface FindingCount {
  system: string
  path: string
  malicious: number
  severities: Record<Severity, number>
}

export function repositoryCounts(value: Scan): FindingCount[] {
  const counts = new Map<string, FindingCount>()
  for (const { system, repository: path, findings } of value.places) {
    if (path === undefined || findings.length === 0) continue
    const known = counts.get(`${system}\n${path}`) ?? { system, path, malicious: 0, severities: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 } }
    for (const finding of findings) {
      if (finding.malicious) known.malicious++
      else known.severities[finding.severity]++
    }
    counts.set(`${system}\n${path}`, known)
  }
  return [...counts.values()]
}

// compares version strings numerically segment by segment so 4.17.9 sorts before 4.17.21
export function compareVersions(a: string, b: string): number {
  const parts = (version: string): string[] => version.replace(/^(v|go)/, '').split(/[.+-]/)
  const left = parts(a)
  const right = parts(b)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const one = left[index] ?? ''
    const other = right[index] ?? ''
    if (one === other) continue
    if (one === '') return -1
    if (other === '') return 1
    const numbers = /^\d+$/.test(one) && /^\d+$/.test(other)
    const difference = numbers ? Number(one) - Number(other) : one.localeCompare(other)
    if (difference !== 0) return Math.sign(difference)
  }
  return 0
}

// groups all findings for one package version so one update or removal resolves them together
export interface PackageFindings {
  ecosystem: string
  package: string
  version: string
  // orders advisories most severe first
  findings: Finding[]
  // holds the first version that fixes every fixable advisory, absent when none has a fix
  fixed?: string
  // counts advisories that still have no fix after updating
  unfixed: number
}

// groups a place's findings by package version, ordered by severity then advisory count
export function packagesOf(findings: Finding[]): PackageFindings[] {
  const grouped = new Map<string, PackageFindings>()
  for (const finding of findings) {
    const key = `${finding.ecosystem}\n${finding.package}\n${finding.version}`
    let group = grouped.get(key)
    if (!group) {
      group = { ecosystem: finding.ecosystem, package: finding.package, version: finding.version, findings: [], unfixed: 0 }
      grouped.set(key, group)
    }
    group.findings.push(finding)
    if (!finding.fixed) group.unfixed++
    else if (!group.fixed || compareVersions(finding.fixed, group.fixed) > 0) group.fixed = finding.fixed
  }
  const groups = [...grouped.values()]
  for (const group of groups) group.findings.sort((a, b) => severityRank(a) - severityRank(b))
  return groups.sort((a, b) => severityRank(a.findings[0]) - severityRank(b.findings[0]) || b.findings.length - a.findings.length || a.package.localeCompare(b.package))
}
