import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { alertReason, currentAlerts, placeKey, withWatch, type Alert, type Place, type Reread, type Scan, type Skipped, type ToolUse, type Watch } from '@chade/daemon'
import type { Progress } from './activity.js'
import { loadAdvisories, SOURCES, type Advisories } from './nodeadvisories.js'
import { acceptFindings, type Organization } from './organization.js'
import type { Side } from './places.js'
import type { Fetch } from './registries.js'
import { imagePlaces, runtimePlaces, type Versions } from './runtimes.js'
import { rereadPlaces, scan, sidesOf } from './scan.js'
import type { Host } from './system.js'

// runs hourly alert checks between scans: runtimes, system updates, exploited CVEs and alerting packages

// stores cached advisories and binary version stamps alongside the watch state for the next hourly check
export interface SavedWatch extends Watch {
  advisories: Advisories
  versions: Versions
}

export interface WatchOptions {
  // enables refreshing system updates, throttled to a few times a day because monthly MSRC files are ~20 MB each
  updates: boolean
  // supplies the last scan so alerting package places can be rescanned
  scanned?: Scan
  msrc?: string
  fetch?: Fetch
  now?: number
  log?: Progress
}

export function watchFile(configFile: string): string {
  return join(dirname(configFile), 'alerts.json')
}

export async function readWatch(file: string): Promise<SavedWatch | undefined> {
  return readFile(file, 'utf8').then(
    (text) => JSON.parse(text) as SavedWatch,
    () => undefined,
  )
}

export async function saveWatch(file: string, value: SavedWatch): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(value)}\n`)
}

export async function watch(host: Host, previous: SavedWatch | undefined, options: WatchOptions): Promise<SavedWatch> {
  const now = options.now ?? Date.now()
  const places: Place[] = []
  const tools: ToolUse[] = []
  const skipped: Skipped[] = []
  const { advisories, problems } = await loadAdvisories(options.fetch ?? fetch, previous?.advisories)
  options.log?.(['advisories read', ...[...problems].map(([source, problem]) => `${source} ${problem}`)].join(', '))
  const versions: Versions = { ...previous?.versions }
  const sides = await sidesOf(host, { places, tools, skipped })
  for (const side of sides) {
    const system = side.system.id
    tools.push(...SOURCES.map((tool) => ({ system, part: 'runtimes' as const, tool, ...(problems.has(tool) ? { problem: problems.get(tool) } : {}) })))
    try {
      const found = await runtimePlaces(host, side, advisories, versions, now)
      places.push(...found)
      options.log?.(`${system}: ${found.length} Node.js found`)
    } catch (error) {
      skipped.push({ system, part: 'runtimes', reason: error instanceof Error ? error.message : String(error) })
    }
  }
  // scans Docker image runtimes on Linux when present because WSL and Windows share one Docker engine
  const docker = sides.find((one) => !one.windows) ?? sides[0]
  if (docker) places.push(...(await imagePlaces(host, docker.system.id, advisories, now)))
  const date = new Date(now).toISOString()
  const reread = options.scanned ? await readAgain(host, sides, { ...options, scanned: options.scanned, now }, previous, advisories.exploited, skipped) : (previous?.reread ?? [])
  let updatesDate = previous?.updatesDate
  if (options.updates) {
    const read = await scan(undefined, host, { packages: false, images: false, updates: true, offline: false, unusedDays: 0, msrc: options.msrc, fetch: options.fetch, now, log: options.log })
    places.push(...read.places)
    tools.push(...read.tools)
    skipped.push(...read.skipped)
    updatesDate = date
  } else if (previous) {
    places.push(...previous.places.filter((place) => place.kind === 'system'))
    tools.push(...previous.tools.filter((use) => use.part === 'updates'))
    skipped.push(...previous.skipped.filter((skip) => skip.part === 'updates'))
  }
  return { machine: host.machine, date, ...(updatesDate ? { updatesDate } : {}), places, tools, skipped, exploited: advisories.exploited, reread, advisories, versions }
}

// excludes runtimes and system updates from targeted rescans because each check already reads them whole
const READ_WHOLE = new Set<Place['kind']>(['runtime', 'system'])

async function readAgain(host: Host, sides: Side[], options: Pick<WatchOptions, 'log'> & { scanned: Scan; now: number }, previous: SavedWatch | undefined, exploited: string[], skipped: Skipped[]): Promise<Reread[]> {
  const { scanned, now, log } = options
  const attacked = new Set(exploited)
  const raising = withWatch(scanned, previous).places.filter((place) => !READ_WHOLE.has(place.kind) && place.findings.some((finding) => alertReason(place, finding, attacked)))
  const read = await rereadPlaces(host, sides, raising, now, log ?? (() => undefined), skipped)
  // keeps what an earlier check read since the scan, as the scan still holds the old findings
  const again = new Set(read.map(placeKey))
  return [...(previous?.reread ?? []).filter((one) => one.date > scanned.date && !again.has(placeKey(one))), ...read]
}

// ─── Reading ───────────────────────────────────────────────────────────────

const REASONS: Record<Alert['reason'], string> = { malicious: 'malicious', exploited: 'used in attacks', critical: 'critical' }
const IDS_SHOWN = 3

function alertLines(alert: Alert): string[] {
  const more = alert.ids.length > IDS_SHOWN ? ` and ${alert.ids.length - IDS_SHOWN} more` : ''
  const name = `${alert.package} ${alert.version}`.trim()
  return [
    '',
    `${name}: ${REASONS[alert.reason]}, ${alert.ids.slice(0, IDS_SHOWN).join(', ')}${more}`,
    `  ${alert.summary}`,
    `  ${fixText(alert)}`,
    ...alert.places.flatMap((place) => {
      const running = place.running ? `, running: ${place.running.join(', ')}` : ''
      const act = place.command ?? place.advice
      return [`  in ${place.label} (${place.system})${running}`, ...(act ? [`    ${act}`] : [])]
    }),
  ]
}

function fixText(alert: Alert): string {
  if (alert.reason === 'malicious') return 'remove it, as it may have run at its install'
  if (!alert.fixed) return 'see the advisory for a fix'
  return /^KB\d+$/.test(alert.fixed) ? `install ${alert.fixed} with Windows Update` : `fixed in ${alert.fixed}`
}

export function renderAlerts(alerts: Alert[], value: Watch): string {
  const failed = value.tools.filter((use) => use.problem).map((use) => `  ${use.system} ${use.part}: ${use.tool} ${use.problem}`)
  const skipped = value.skipped.map((skip) => `  ${skip.system} ${skip.part}: ${skip.reason}`)
  const runtimes = value.places.filter((place) => place.kind === 'runtime').length
  return [
    `${value.machine}, ${value.date.slice(0, 16).replace('T', ' ')} UTC, ${runtimes} Node.js read`,
    alerts.length === 0 ? 'Nothing needs an action now' : `${alerts.length} to act on now`,
    ...alerts.flatMap(alertLines),
    ...(failed.length + skipped.length > 0 ? ['', 'Not read', ...failed, ...skipped] : []),
  ].join('\n')
}

// raises no alert for what the organization accepts
export const alertsFrom = (scanned: Scan | undefined, value: Watch | undefined, organization?: Organization): Alert[] => currentAlerts(scanned, value, (places) => acceptFindings(places, organization))
