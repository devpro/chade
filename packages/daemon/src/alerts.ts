import { compareVersions, SEVERITIES, type Finding, type Place, type Scan, type Severity, type Skipped, type ToolUse } from './scan.js'

// What needs an action now, out of the thousands of findings of a scan.
// An alert that is always there is an alert nobody reads, so the level alone never raises an alert.

// What chade alerts reads, saved apart from the scan, as it takes seconds and runs every hour.
export interface Watch {
  machine: string
  date: string
  // The date of the last read of the updates of the systems, which takes longer and is made less often.
  updatesDate?: string
  // The runtimes, and the updates of the systems.
  places: Place[]
  tools: ToolUse[]
  skipped: Skipped[]
  // The CVEs that attackers use, as CISA lists them.
  exploited: string[]
  // The places of packages that raised an alert, read again since the scan, so that a fix ends its alert without another scan.
  reread?: Reread[]
}

// A place as it was at its date, without a place when it is gone.
export interface Reread extends Pick<Place, 'system' | 'kind' | 'path'> {
  date: string
  place?: Place
}

export type AlertReason = 'malicious' | 'exploited' | 'critical'

const REASONS: AlertReason[] = ['malicious', 'exploited', 'critical']

export interface AlertPlace {
  system: string
  // The tab of the Security page that lists it.
  kind: Place['kind']
  label: string
  running?: string[]
  command?: string
  advice?: string
}

// One thing to do: a package, a runtime or an update, with every place that needs it.
export interface Alert {
  reason: AlertReason
  severity: Severity
  ecosystem: string
  package: string
  version: string
  fixed?: string
  // The advisories that raise the alert, the one that says the most first.
  ids: string[]
  summary: string
  places: AlertPlace[]
}

// The packages of an image or of a cache mostly run nowhere, the headers of a kernel in an image for instance.
const PASSIVE = new Set<Place['kind']>(['image', 'cache'])
// A flaw of a package depends on the code that calls it, where one of a runtime or of the system is open to each program.
// So a package must be critical and used by attackers, as the HTTP/2 flaw of 2023 is in every Terraform provider and harms none.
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

// The CVE rather than the identifier of one database, as it is the name the news gives.
function nameOf(finding: Finding, exploited: ReadonlySet<string>): string {
  return finding.ids.find((id) => exploited.has(id.toUpperCase())) ?? finding.ids.find((id) => id.startsWith('CVE-')) ?? finding.ids[0] ?? ''
}

function placeOf(place: Place): AlertPlace {
  const { system, kind, label, running, command, advice } = place
  return { system, kind, label, ...(running ? { running } : {}), ...(command ? { command } : {}), ...(advice ? { advice } : {}) }
}

const rank = (reason: AlertReason, severity: Severity): number => REASONS.indexOf(reason) * SEVERITIES.length + SEVERITIES.indexOf(severity)

// A scan saved by an earlier version can name the fix of an older branch, and an alert never tells to go back.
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
  // The one version that ends them all.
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

// The scan with what chade alerts read since: the runtimes, which only it reads, the places read again, and the updates of the systems when they are newer.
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
  // A place that could not be read again keeps its alert, so the page says why.
  const unread = (skip: Skipped): boolean => skip.part === 'packages' && watch.date > scan.date && !scan.skipped.some((one) => one.system === skip.system && one.reason === skip.reason)
  return {
    ...scan,
    places: [...current.filter((place) => !replaced(place.kind)), ...watch.places.filter((place) => replaced(place.kind))],
    tools: [...scan.tools.filter((use) => !part(use.part)), ...watch.tools.filter((use) => part(use.part))],
    skipped: [...scan.skipped.filter((skip) => !part(skip.part)), ...watch.skipped.filter((skip) => part(skip.part) || unread(skip))],
  }
}

// The alerts of the scan and of the watch, each one enough alone.
export function currentAlerts(scan: Scan | undefined, watch: Watch | undefined): Alert[] {
  const places = scan ? withWatch(scan, watch).places : (watch?.places ?? [])
  return alertsOf(places, new Set(watch?.exploited))
}
