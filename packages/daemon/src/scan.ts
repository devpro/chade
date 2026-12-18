// What chade scan finds on the disk, as the command saves it, gives it with --json and the interface shows it.

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown'

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'unknown']

// One advisory on one package of a place.
export interface Finding {
  ecosystem: string
  package: string
  version: string
  // The identifier of the advisory first, then its aliases.
  ids: string[]
  summary: string
  severity: Severity
  // The first version without it, absent when there is none yet.
  fixed?: string
  // Named by OSV as malicious, which no update fixes: the package is removed, and the machine looked at.
  malicious: boolean
  // The scanners that reported it, as one tool misses what another finds.
  tools: string[]
}

// names the ecosystem, the place and the tool of the updates of Windows, which the scan writes and the page links to Microsoft
export const WINDOWS_UPDATE = 'Windows Update'

export type PlaceKind = 'system' | 'runtime' | 'machine' | 'repository' | 'cache' | 'image'

// Where packages are installed: a folder of the machine, of a repository or of a cache, or a container image.
export interface Place {
  system: string
  kind: PlaceKind
  label: string
  // As the system writes it, the ID for an image.
  path: string
  // names the repository of a place of a repository by its path, so that its page finds its findings, a nested repository included
  repository?: string
  bytes?: number
  packages: number
  findings: Finding[]
  // What the reading said beyond the findings, such as an operating system past its end of life.
  notes: string[]
  // Why nothing seems to use the place, and the command that removes it.
  unused?: { reason: string; command: string }
  // The scanners that read it.
  tools: string[]
  // The name and the version of a runtime, which is the place itself and not a package in it.
  version?: string
  // What runs it now, processes and containers, as an update changes nothing until they start again.
  running?: string[]
  // What ends its findings: the command, or what to do when no command is known.
  command?: string
  advice?: string
  // A runtime that lies in a cache, which raises no alert until something runs it.
  cached?: boolean
}

// A scanner of one system, with its version, or why it did not run: not installed, or failed.
export interface ToolUse {
  system: string
  part: 'packages' | 'images' | 'updates' | 'runtimes'
  tool: string
  version?: string
  problem?: string
}

// A part of the scan that no scanner could run, with why and what makes it run.
export interface Skipped {
  system: string
  part: string
  reason: string
  // The section of docs/scan.md that tells the user how to correct the problem.
  guide?: string
}

export interface Scan {
  machine: string
  date: string
  places: Place[]
  tools: ToolUse[]
  skipped: Skipped[]
}

// The order findings are read in: a malicious package first, then by severity.
export function severityRank(finding: Finding): number {
  return finding.malicious ? -1 : SEVERITIES.indexOf(finding.severity)
}

// What a scan comes to: the counts the report and the top of the page give.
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

// Two versions in their order, read part by part, a number as a number, so 4.17.9 comes before 4.17.21.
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

// The findings of one version of one package, which one update or one removal ends.
export interface PackageFindings {
  ecosystem: string
  package: string
  version: string
  // The most severe first.
  findings: Finding[]
  // The first version that fixes every advisory with a fix, absent when none has one.
  fixed?: string
  // The advisories with no fix yet, which the update leaves.
  unfixed: number
}

// The packages of a place, the most severe first, then the most advisories.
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
