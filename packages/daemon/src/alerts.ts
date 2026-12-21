import { compareVersions, SEVERITIES, type Finding, type Place, type Scan, type Severity, type Skipped, type ToolUse } from './scan.js'

// selects what needs an action now out of all scan findings,
// because severity alone would create noise nobody reads

// holds what chade alerts reads, saved apart from the scan so hourly checks finish in seconds
export interface Watch {
  machine: string
  date: string
  // records when system updates were last read, because they take longer and run less often
  updatesDate?: string
  // holds runtimes and system updates
  places: Place[]
  tools: ToolUse[]
  skipped: Skipped[]
  // lists CVEs used in attacks according to CISA
  exploited: string[]
  // stores alerting package places read again since the scan, so installing a fix clears the alert without a full scan
  reread?: Reread[]
}

// captures a place at its reread date, omitting place when it no longer exists
export interface Reread extends Pick<Place, 'system' | 'kind' | 'path'> {
  date: string
  place?: Place
}

export type AlertReason = 'malicious' | 'exploited' | 'critical'

const REASONS: AlertReason[] = ['malicious', 'exploited', 'critical']

export interface AlertPlace {
  system: string
  // identifies the Security page tab that lists this place
  kind: Place['kind']
  label: string
  running?: string[]
  command?: string
  advice?: string
}

// groups one package, runtime or update with every place that needs action
export interface Alert {
  reason: AlertReason
  severity: Severity
  ecosystem: string
  package: string
  version: string
  fixed?: string
  // orders advisories that raise this alert with the most informative first
  ids: string[]
  summary: string
  places: AlertPlace[]
}

// skips images and caches for non-malicious alerts, because most of their packages never run
const PASSIVE = new Set<Place['kind']>(['image', 'cache'])
// treats runtimes and system updates as exposed to every program,
// whereas packages require both critical severity and active exploitation to avoid noise such as HTTP/2 flaws in every Terraform provider
const EXPOSED = new Set<Place['kind']>(['runtime', 'system'])

export function alertReason(place: Place, finding: Finding, exploited: ReadonlySet<string>): AlertReason | undefined {
  if (finding.malicious) return 'malicious'
  if (PASSIVE.has(place.kind) || (place.cached && !place.running)) return undefined
  const attacked = finding.ids.some((id) => exploited.has(id.toUpperCase()))
  const critical = finding.severity === 'critical'
  if (!EXPOSED.has(place.kind)) return attacked && critical ? 'exploited' : undefined
  if (attacked) return 'exploited'
  return critical ? 'critical' : undefined
}

// prefers the CVE over a database-specific identifier, because advisories and news cite the CVE
function nameOf(finding: Finding, exploited: ReadonlySet<string>): string {
  return finding.ids.find((id) => exploited.has(id.toUpperCase())) ?? finding.ids.find((id) => id.startsWith('CVE-')) ?? finding.ids[0] ?? ''
}

function placeOf(place: Place): AlertPlace {
  const { system, kind, label, running, command, advice } = place
  return { system, kind, label, ...(running ? { running } : {}), ...(command ? { command } : {}), ...(advice ? { advice } : {}) }
}

const rank = (reason: AlertReason, severity: Severity): number => REASONS.indexOf(reason) * SEVERITIES.length + SEVERITIES.indexOf(severity)

// ignores a fix older than the installed version, because an older scan can name a fix from an older branch
function fixOf(finding: Finding): string | undefined {
  const { fixed, version } = finding
  return fixed && (version === '' || compareVersions(fixed, version) > 0) ? fixed : undefined
}

function add(alerts: Map<string, Alert>, place: Place, finding: Finding, reason: AlertReason, id: string): void {
  const key = `${finding.ecosystem}\n${finding.package}\n${finding.version}`
  const known = alerts.get(key)
  const fixed = fixOf(finding)
  if (!known) {
    const { severity, ecosystem, version, summary } = finding
    alerts.set(key, { reason, severity, ecosystem, package: finding.package, version, ...(fixed ? { fixed } : {}), ids: [id], summary, places: [placeOf(place)] })
    return
  }
  if (rank(reason, finding.severity) < rank(known.reason, known.severity)) {
    Object.assign(known, { reason, severity: finding.severity, summary: finding.summary })
    known.ids = [id, ...known.ids.filter((one) => one !== id)]
  } else if (!known.ids.includes(id)) known.ids.push(id)
  // keeps the highest fixed version so one upgrade resolves all advisories
  if (fixed && (!known.fixed || compareVersions(fixed, known.fixed) > 0)) known.fixed = fixed
  if (!known.places.some((one) => one.system === place.system && one.label === place.label)) known.places.push(placeOf(place))
}

const isRunning = (alert: Alert): boolean => alert.places.some((place) => place.running)

export function alertsOf(places: Place[], exploited: ReadonlySet<string>): Alert[] {
  const alerts = new Map<string, Alert>()
  for (const place of places) {
    for (const finding of place.findings) {
      const reason = alertReason(place, finding, exploited)
      if (reason) add(alerts, place, finding, reason, nameOf(finding, exploited))
    }
  }
  for (const alert of alerts.values()) alert.places.sort((a, b) => Number(Boolean(b.running)) - Number(Boolean(a.running)))
  return [...alerts.values()].sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) || Number(isRunning(b)) - Number(isRunning(a)) || rank(a.reason, a.severity) - rank(b.reason, b.severity))
}

export const placeKey = (place: Pick<Place, 'system' | 'kind' | 'path'>): string => `${place.system}\n${place.kind}\n${place.path}`

// merges newer watch data into the scan: runtimes, reread package places, and newer system updates
export function withWatch(scan: Scan, watch: Watch | undefined): Scan {
  if (!watch) return scan
  const newer = watch.updatesDate !== undefined && watch.updatesDate > scan.date
  const replaced = (kind: Place['kind']): boolean => kind === 'runtime' || (newer && kind === 'system')
  const part = (name: string): boolean => name === 'runtimes' || (newer && name === 'updates')
  const reread = new Map((watch.reread ?? []).filter((one) => one.date > scan.date).map((one) => [placeKey(one), one]))
  const current = scan.places.flatMap((place) => {
    const again = reread.get(placeKey(place))
    if (!again) return [place]
    return again.place ? [again.place] : []
  })
  // surfaces package reread failures on the page, because an unreadable place keeps its alert
  const unread = (skip: Skipped): boolean => skip.part === 'packages' && watch.date > scan.date && !scan.skipped.some((one) => one.system === skip.system && one.reason === skip.reason)
  return {
    ...scan,
    places: [...current.filter((place) => !replaced(place.kind)), ...watch.places.filter((place) => replaced(place.kind))],
    tools: [...scan.tools.filter((use) => !part(use.part)), ...watch.tools.filter((use) => part(use.part))],
    skipped: [...scan.skipped.filter((skip) => !part(skip.part)), ...watch.skipped.filter((skip) => part(skip.part) || unread(skip))],
  }
}

// computes alerts from the scan and watch together, working when either is absent
export function currentAlerts(scan: Scan | undefined, watch: Watch | undefined, accept: (places: Place[]) => Place[] = (places) => places): Alert[] {
  const places = scan ? withWatch(scan, watch).places : (watch?.places ?? [])
  return alertsOf(accept(places), new Set(watch?.exploited))
}
