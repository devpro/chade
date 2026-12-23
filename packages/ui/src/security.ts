// imports only the scan module, because the rest of the daemon targets Node.js
import { acceptedOf, packagesOf, SEVERITIES, WINDOWS_UPDATE, type AcceptedGroup, type Finding, type PackageFindings, type Place, type PlaceKind, type Scan, type Severity, type Skipped, type ToolUse } from '@chade/daemon/scan'
import { get, keepAddress, post, route } from './api.js'
import { docsAddress } from './docs.js'
import { commandLine, element, node } from './dom.js'
import { bytes } from './format.js'

interface Read {
  version: string
  machine: string
  scan?: Scan
  // holds the scan timestamp formatted as age in the page header
  scannedAt?: string
}

// puts malicious packages in a dedicated level above critical, because no update fixes them
type Level = 'malicious' | Severity
type Tab = PlaceKind | 'accepted' | 'scanners'

const LEVELS: Level[] = ['malicious', ...SEVERITIES]
const TONES: Record<Level, string> = { malicious: 'bad', critical: 'bad', high: 'warn', medium: 'info', low: 'quiet', unknown: 'quiet' }
// defines one tab per place kind so individual rows do not repeat their kind
const KINDS: { kind: PlaceKind; name: string; title: string }[] = [
  { kind: 'system', name: 'System', title: 'The security updates that the systems have not installed: Windows Update, apt' },
  { kind: 'runtime', name: 'Runtimes', title: 'Each Node.js of the machine, those that a tool brings and those of the images included' },
  { kind: 'repository', name: 'Repositories', title: 'Installed in a repository: node_modules, .terraform, .venv, restored .NET projects' },
  { kind: 'machine', name: 'Installed', title: 'Installed for the user: global npm and pnpm packages, each Node.js of nvm, pipx, dotnet tools, Go binaries, .NET runtimes' },
  { kind: 'cache', name: 'Caches', title: 'The npx cache, the NuGet cache, the Terraform plugin cache' },
  { kind: 'image', name: 'Images', title: 'The container images Docker holds' },
]

let read: Read | undefined
let scanning = false
let failure: string | undefined
let system: string | undefined
let tab: Tab | undefined
let levels = new Set<Level>(LEVELS)
let unusedOnly = false
let filter = ''
// names the one repository shown, which the page of a repository links to, and a click lets go
let only: string | undefined
// keeps expanded places open while filters change
const opened = new Set<string>()

const levelOf = (finding: Finding): Level => (finding.malicious ? 'malicious' : finding.severity)
const keyOf = (place: Place): string => `${place.system}\n${place.path}`
const allLevels = (): boolean => levels.size === LEVELS.length

function badge(text: string, tone: string, title = ''): HTMLElement {
  const created = node('span', text, `badge ${tone}`)
  if (title) created.title = title
  return created
}

// links an advisory to OSV, which has a page for the identifiers trivy gives as well, and an update of Windows to Microsoft, which OSV does not know
function advisoryUrl(id: string, finding: Finding): string {
  if (finding.incident?.reference) return finding.incident.reference
  if (finding.ecosystem === WINDOWS_UPDATE && /^KB\d+$/.test(id)) return `https://support.microsoft.com/help/${id.slice(2)}`
  if (finding.ecosystem === WINDOWS_UPDATE) return `https://msrc.microsoft.com/update-guide/vulnerability/${encodeURIComponent(id)}`
  if (finding.ecosystem === 'Node.js' && id.startsWith('CVE-')) return `https://www.cve.org/CVERecord?id=${encodeURIComponent(id)}`
  return `https://osv.dev/vulnerability/${encodeURIComponent(id)}`
}

function advisory(id: string, finding: Finding): HTMLElement {
  // links nothing, as no database knows the name of an incident
  if (finding.incident && !finding.incident.reference) return node('span', id, 'advisory')
  const link = node('a', id, 'advisory') as HTMLAnchorElement
  link.href = advisoryUrl(id, finding)
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

function toggle(text: string, pressed: boolean, title: string, onClick: () => void, className = 'chip'): HTMLElement {
  const button = node('button', '', className) as HTMLButtonElement
  button.type = 'button'
  button.title = title
  button.setAttribute('aria-pressed', String(pressed))
  button.append(text)
  button.addEventListener('click', () => {
    onClick()
    render()
  })
  return button
}

// shows the system column only when multiple systems appear together
function showsSystem(scan: Scan): boolean {
  return system === undefined && new Set(scan.places.map((place) => place.system)).size > 1
}

function labelMatches(place: Place): boolean {
  return filter === '' || place.label.toLowerCase().includes(filter.toLowerCase())
}

function findingMatches(finding: Finding): boolean {
  const text = filter.toLowerCase()
  return finding.package.toLowerCase().includes(text) || finding.ids.some((id) => id.toLowerCase().includes(text))
}

// returns a place's findings matching active level filters and text search (all findings when the search matches the place itself)
function textFindings(place: Place): Finding[] {
  return labelMatches(place) ? place.findings : place.findings.filter(findingMatches)
}

function shownFindings(place: Place): Finding[] {
  return textFindings(place).filter((finding) => levels.has(levelOf(finding)))
}

// gives the places of a tab before the levels, which the counts of the levels are taken from
function inScope(scan: Scan, kind: PlaceKind): Place[] {
  return scan.places.filter(
    (place) => place.kind === kind && (system === undefined || place.system === system) && (only === undefined || place.repository === only) && (!unusedOnly || place.unused),
  )
}

// includes places with matching findings, or places with notes such as end-of-life systems when all levels are shown
function shownPlaces(scan: Scan, kind: PlaceKind): Place[] {
  return inScope(scan, kind).filter((place) => shownFindings(place).length > 0 || (allLevels() && place.notes.length > 0 && labelMatches(place)))
}

function levelCounts(findings: Finding[]): Record<Level, number> {
  const counts: Record<Level, number> = { malicious: 0, critical: 0, high: 0, medium: 0, low: 0, unknown: 0 }
  for (const finding of findings) counts[levelOf(finding)]++
  return counts
}

function levelBadges(findings: Finding[]): HTMLElement[] {
  const counts = levelCounts(findings)
  return LEVELS.filter((level) => counts[level] > 0).map((level) => badge(`${counts[level]} ${level}`, TONES[level]))
}

function fixText(group: PackageFindings): string {
  if (group.findings.some((finding) => finding.malicious)) return 'remove it'
  if (group.findings.every((finding) => finding.incident)) return 'check it with its publisher'
  if (!group.fixed) return 'no fix yet'
  // installs an update of Windows, which replaces no version of a package
  if (/^KB\d+$/.test(group.fixed)) return `install ${group.fixed}`
  return group.unfixed > 0 ? `update to ${group.fixed}, ${group.unfixed} without fix` : `update to ${group.fixed}`
}

// renders one row per package version, because a single update addresses all of its advisories
function packageRow(group: PackageFindings, place: Place): HTMLElement {
  const row = node('tr')
  const level = node('td', '', 'level')
  level.append(badge(levelOf(group.findings[0]), TONES[levelOf(group.findings[0])]))
  const fix = node('td', fixText(group), group.fixed && !group.findings[0].malicious ? 'fix' : 'fix none')
  const advisories = node('td', '', 'advisories')
  // displays per-advisory severity only when a package mixes multiple severity levels
  const mixed = new Set(group.findings.map(levelOf)).size > 1
  for (const finding of group.findings) {
    const line = node('div', '', 'advisory-line')
    if (mixed) line.append(node('span', levelOf(finding), `level-text ${TONES[levelOf(finding)]}`))
    const summary = node('span', finding.summary, 'summary')
    summary.title = finding.summary
    // apt names no advisory, only the pocket of the update
    if (finding.ids.length > 0) line.append(advisory(finding.ids[0], finding))
    line.append(summary)
    // names detecting scanners beside an advisory only when other scanners on that place missed it
    if (!finding.incident && place.tools.some((tool) => !finding.tools.includes(tool))) {
      const tools = node('span', `only ${finding.tools.join(', ')}`, 'tools')
      tools.title = `Found by ${finding.tools.join(', ')}, of the scanners that read the place: ${place.tools.join(', ')}`
      line.append(tools)
    }
    advisories.append(line)
  }
  row.append(level, node('td', `${group.package} ${group.version}`.trim(), 'package'), fix, advisories)
  return row
}

function findingsTable(place: Place): HTMLElement {
  const table = node('table', '', 'findings')
  const head = node('thead')
  const titles = node('tr')
  titles.append(...['Level', 'Package', 'Fix', 'Advisories'].map((title) => node('th', title)))
  head.append(titles)
  const body = node('tbody')
  body.append(...packagesOf(shownFindings(place)).map((group) => packageRow(group, place)))
  table.append(head, body)
  return table
}

// renders removal advice for unused places, because deleting the place clears every finding inside it
function cleanBox(place: Place, unused: NonNullable<Place['unused']>): HTMLElement {
  const box = node('div', '', 'clean')
  const size = place.bytes === undefined ? '' : `, ${bytes(place.bytes)}`
  box.append(node('p', `Nothing uses it: ${unused.reason}. Removing it ends its ${place.findings.length} finding(s)${size}.`), commandLine(unused.command))
  return box
}

function placeItem(place: Place, scan: Scan): HTMLElement {
  const details = node('details', '', 'place') as HTMLDetailsElement
  const key = keyOf(place)
  const summary = node('summary')
  const main = node('span', '', 'place-main')
  main.append(node('span', place.label, 'place-label'))
  const meta: string[] = []
  if (showsSystem(scan)) meta.push(place.system)
  if (place.version) meta.push(place.version)
  if (place.packages > 0) meta.push(`${place.packages} packages`)
  if (meta.length > 0) main.append(node('span', meta.join(' · '), 'place-meta'))
  // shows place-level notes such as end-of-life systems on the summary row before expanding
  main.append(...place.notes.map((note) => node('span', note, 'note')))
  const facts = node('span', '', 'place-facts')
  facts.append(...levelBadges(shownFindings(place)))
  if (place.running) facts.append(badge('running', 'info', place.running.join(', ')))
  if (place.unused) facts.append(badge(place.bytes === undefined ? 'unused' : `unused · ${bytes(place.bytes)}`, 'unused', `Nothing uses it: ${place.unused.reason}`))
  summary.append(main, facts)
  details.append(summary)
  // renders findings lazily on expand because a single container image can hold thousands
  details.addEventListener('toggle', () => {
    if (!details.open) {
      opened.delete(key)
      return
    }
    opened.add(key)
    if (details.querySelector('table')) return
    if (place.unused) details.append(cleanBox(place, place.unused))
    if (place.command) details.append(commandLine(place.command))
    else if (place.advice) details.append(node('p', `To do: ${place.advice}.`, 'advice'))
    if (shownFindings(place).length > 0) details.append(findingsTable(place))
  })
  if (opened.has(key)) details.open = true
  return details
}

// orders places by highest finding severity, then by finding count
function bySeverity(a: Place, b: Place): number {
  const left = levelCounts(shownFindings(a))
  const right = levelCounts(shownFindings(b))
  for (const level of LEVELS) if (left[level] !== right[level]) return right[level] - left[level]
  return a.label.localeCompare(b.label)
}

// pins malicious packages above all tabs because they may have run on install and need immediate removal
function maliciousAlert(scan: Scan): HTMLElement[] {
  const found = scan.places
    .filter((place) => system === undefined || place.system === system)
    .flatMap((place) => place.findings.filter((finding) => finding.malicious).map((finding) => ({ place, finding })))
  if (found.length === 0) return []
  const alert = node('section', '', 'alert')
  alert.setAttribute('role', 'alert')
  alert.append(node('h3', `${found.length} malicious package(s): removed rather than updated, as they may have run at their install, and the machine looked at`))
  const list = node('ul')
  for (const { place, finding } of found) {
    const item = node('li')
    const where = showsSystem(scan) ? `${place.label}, ${place.system}` : place.label
    item.append(node('span', `${finding.package} ${finding.version}`, 'package'), advisory(finding.ids[0], finding), node('span', `in ${where}`, 'place-label'))
    list.append(item)
  }
  alert.append(list)
  return [alert]
}

function tabButton(name: string, value: Tab, selected: Tab, count: string, title: string, tone = ''): HTMLElement {
  const created = node('button', '', 'tab')
  created.setAttribute('role', 'tab')
  created.setAttribute('aria-selected', String(selected === value))
  created.title = title
  created.append(node('span', name))
  if (count) created.append(node('span', count, `count ${tone}`.trim()))
  created.addEventListener('click', () => {
    tab = value
    render()
  })
  return created
}

function shownAccepted(scan: Scan): AcceptedGroup[] {
  return acceptedOf(scan.places.filter((place) => (system === undefined || place.system === system) && (only === undefined || place.repository === only)))
}

function tabs(scan: Scan, selected: Tab): HTMLElement[] {
  const kinds = KINDS.filter(({ kind }) => scan.places.some((place) => place.kind === kind))
  const problems = (scan.tools ?? []).filter((use) => use.problem).length + scan.skipped.length
  const accepted = scan.places.some((place) => place.accepted)
  return [
    ...kinds.map(({ kind, name, title }) => tabButton(name, kind, selected, String(shownPlaces(scan, kind).length), title)),
    ...(accepted ? [tabButton('Accepted', 'accepted', selected, String(shownAccepted(scan).length), 'What the organization accepts until a day, which no count and no alert holds')] : []),
    tabButton('Scanners', 'scanners', selected, problems > 0 ? String(problems) : '', 'The scanners of each system with their versions, and the parts skipped', 'warn'),
  ]
}

// picks the first non-empty tab until the user selects one explicitly
function chosenTab(scan: Scan): Tab {
  if (tab !== undefined) return tab
  const kinds = KINDS.map(({ kind }) => kind).filter((kind) => scan.places.some((place) => place.kind === kind))
  return kinds.find((kind) => shownPlaces(scan, kind).length > 0) ?? kinds[0] ?? 'scanners'
}

// narrows to one level on the first click from all-levels mode, then toggles levels additively
function chooseLevel(level: Level): void {
  if (allLevels()) levels = new Set([level])
  else if (levels.has(level)) levels.delete(level)
  else levels.add(level)
  if (levels.size === 0) levels = new Set(LEVELS)
}

function levelTitle(level: Level, shown: boolean): string {
  if (allLevels()) return `Only ${level}`
  return shown ? `Hide ${level}` : `Show ${level}`
}

function toggles(scan: Scan, kind: Tab): HTMLElement[] {
  const groups: HTMLElement[] = []
  const systems = [...new Set(scan.places.map((place) => place.system))]
  if (systems.length > 1) {
    const group = node('div', '', 'segmented')
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', 'System')
    group.append(...[undefined, ...systems].map((name) => toggle(name ?? 'All systems', system === name, name ? `Only ${name}` : 'Every system of the machine', () => (system = name), 'segment')))
    groups.push(group)
  }
  if (only !== undefined && kind !== 'scanners') {
    groups.push(toggle(`${only.split(/[\\/]/).findLast(Boolean)} ✕`, true, `Only what ${only} installed: a click shows every place`, () => (only = undefined), 'chip quiet'))
  }
  if (kind === 'scanners' || kind === 'accepted') return groups
  const counts = levelCounts(inScope(scan, kind).flatMap(textFindings))
  const group = node('div', '', 'chips')
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', 'Level')
  for (const level of LEVELS) {
    const shown = !allLevels() && levels.has(level)
    const chip = toggle(level, shown, levelTitle(level, shown), () => chooseLevel(level), `chip ${TONES[level]}${counts[level] === 0 ? ' zero' : ''}`)
    chip.append(node('span', String(counts[level]), 'chip-count'))
    group.append(chip)
  }
  const unused = scan.places.filter((place) => place.kind === kind && place.unused && (system === undefined || place.system === system)).length
  const unusedChip = toggle('unused', unusedOnly, 'Only what nothing uses, removed rather than updated', () => (unusedOnly = !unusedOnly), 'chip unused')
  unusedChip.append(node('span', String(unused), 'chip-count'))
  group.append(unusedChip)
  groups.push(group)
  return groups
}

// lists scanner versions and failures per system because each scanner covers a distinct layer
function scannerList(uses: ToolUse[]): HTMLElement {
  const list = node('ul', '', 'scanners')
  for (const key of new Set(uses.map((use) => `${use.system} ${use.part}`))) {
    const item = node('li')
    item.append(node('span', key, 'scanner-part'))
    for (const use of uses.filter((one) => `${one.system} ${one.part}` === key)) {
      const created = use.problem ? badge(`${use.tool}: ${use.problem}`, 'warn') : badge(`${use.tool} ${use.version ?? ''}`.trim(), 'quiet')
      item.append(created)
    }
    list.append(item)
  }
  return list
}

function skippedItem(skip: Skipped): HTMLElement {
  const item = node('li', `${skip.system} ${skip.part}: ${skip.reason}`)
  if (skip.guide) {
    const guide = node('a', 'How to, step by step', 'guide') as HTMLAnchorElement
    guide.href = docsAddress('scan', skip.guide)
    item.append(' ', guide)
  }
  return item
}

function scannersContent(scan: Scan): HTMLElement[] {
  const content: HTMLElement[] = []
  const uses = (scan.tools ?? []).filter((use) => system === undefined || use.system === system)
  if (uses.length > 0) content.push(scannerList(uses))
  const skipped = scan.skipped.filter((skip) => system === undefined || skip.system === system)
  if (skipped.length > 0) {
    const list = node('ul', '', 'skipped')
    list.append(...skipped.map(skippedItem))
    content.push(node('h3', 'Skipped'), list)
  }
  return content.length > 0 ? content : [node('p', 'No scanner ran', 'empty')]
}

const PLACES_NAMED = 3

function acceptedRow({ finding, places }: AcceptedGroup): HTMLElement {
  const row = node('tr')
  const level = node('td', '', 'level')
  level.append(badge(levelOf(finding), TONES[levelOf(finding)]))
  const id = node('td')
  if (finding.ids.length > 0) id.append(advisory(finding.ids[0], finding))
  const labels = places.map((place) => place.label)
  const more = labels.length > PLACES_NAMED ? ` and ${labels.length - PLACES_NAMED} more` : ''
  const where = node('td', `${labels.slice(0, PLACES_NAMED).join(', ')}${more}`, 'package')
  where.title = labels.join('\n')
  row.append(level, node('td', `${finding.package} ${finding.version}`.trim(), 'package'), id, node('td', finding.until), node('td', finding.reason), where)
  return row
}

function acceptedContent(scan: Scan): HTMLElement[] {
  const groups = shownAccepted(scan)
  if (groups.length === 0) return [node('p', 'Nothing accepted here', 'empty')]
  const table = node('table', '', 'accepted')
  const head = node('thead')
  const titles = node('tr')
  titles.append(...['Level', 'Package', 'Advisory', 'Last day', 'Reason', 'Places'].map((title) => node('th', title)))
  head.append(titles)
  const body = node('tbody')
  body.append(...groups.map(acceptedRow))
  table.append(head, body)
  return [table]
}

function tabContent(scan: Scan, kind: Tab): HTMLElement[] {
  if (kind === 'scanners') return scannersContent(scan)
  return kind === 'accepted' ? acceptedContent(scan) : placesContent(scan, kind)
}

function placesContent(scan: Scan, kind: PlaceKind): HTMLElement[] {
  const places = shownPlaces(scan, kind).sort(bySeverity)
  if (places.length > 0) return places.map((place) => placeItem(place, scan))
  const filtered = !allLevels() || unusedOnly || filter !== ''
  return [node('p', filtered ? 'Nothing here with these filters' : 'No known vulnerability', 'empty')]
}

function stateText(): string {
  if (scanning) return 'Scanning the disk, which takes minutes, and waits first while the machine is busy…'
  if (failure) return failure
  if (!read) return ''
  return read.scan ? `Scanned ${new Date(read.scan.date).toLocaleString()}` : 'Never scanned'
}

function render(): void {
  // keeps the repository in the address, so that a reload shows the same, and never changes the address of a page that a scan ends on
  if (route().get('page') === 'security') keepAddress({ page: 'security', system: only === undefined ? undefined : system, repository: only })
  const state = element('security-state')
  state.textContent = stateText()
  state.classList.toggle('measuring', scanning)
  element<HTMLButtonElement>('security-scan').disabled = scanning
  const scan = read?.scan
  const kind = scan ? chosenTab(scan) : undefined
  element('security-alert').replaceChildren(...(scan ? maliciousAlert(scan) : []))
  element('security-tabs').replaceChildren(...(scan && kind ? tabs(scan, kind) : []))
  element('security-filters').hidden = !scan
  element('security-toggles').replaceChildren(...(scan && kind ? toggles(scan, kind) : []))
  element('security-filter').hidden = kind === 'scanners' || kind === 'accepted'
  const content: HTMLElement[] = []
  if (read && !scan) content.push(node('p', 'No scan yet: Scan reads the packages and the images on the disk, or chade scan in a terminal.', 'empty'))
  if (scan && kind) content.push(...tabContent(scan, kind))
  element('security-content').replaceChildren(...content)
}

// runs a disk scan in the background so the user can leave the page, notifying the shell when done
function scanNow(): void {
  if (scanning) return
  scanning = true
  failure = undefined
  render()
  // notifies the page shell of scan completion or failure so the header updates consistently
  const done = (detail: { read?: Read; error?: unknown }): void => {
    scanning = false
    render()
    document.dispatchEvent(new CustomEvent('chade-measured', { detail }))
  }
  post<{ version: string } & Scan>('scan', {}).then(
    (scan) => {
      read = { version: scan.version, machine: scan.machine, scan, scannedAt: scan.date }
      done({ read })
    },
    (error: unknown) => {
      failure = `The scan failed: ${error instanceof Error ? error.message : String(error)}`
      done({ error })
    },
  )
}

function dated(value: Read): Read {
  return value.scan ? { ...value, scannedAt: value.scan.date } : value
}

element('security-scan').addEventListener('click', scanNow)
element<HTMLInputElement>('security-filter').addEventListener('input', (event) => {
  filter = (event.target as HTMLInputElement).value.trim()
  render()
})

// renders the Security page grouping scan findings by place kind
export const securityPage = {
  section: element('security'),
  title: (): string => 'Security',
  loaded: (): boolean => read !== undefined,
  clear: (): void => {
    read = undefined
  },
  age: (): string | undefined => (scanning ? 'Scanning…' : undefined),
  async show(params: URLSearchParams): Promise<Read> {
    // opens on the places of the repository that the address names, which are all on the tab of the repositories, and stays there when let go
    only = params.get('repository') ?? undefined
    if (only !== undefined) {
      system = params.get('system') ?? undefined
      tab = 'repository'
    }
    // resets filters when following an alert link so stale filters never hide the target advisory
    const wanted = KINDS.find(({ kind }) => kind === params.get('tab'))
    if (wanted) {
      tab = wanted.kind
      filter = params.get('find') ?? ''
      element<HTMLInputElement>('security-filter').value = filter
      system = params.get('system') ?? undefined
      unusedOnly = false
      levels = new Set(LEVELS)
    }
    // reloads scan data when following an alert link, because an hourly check may be newer than the cached view
    if (wanted || !read) read = dated(await get<Read>('scan'))
    render()
    return read
  },
  // reloads saved scan data only when requested, never triggering a new scan during periodic refresh
  async reload(asked = false): Promise<Read | void> {
    if (!asked) return
    read = dated(await get<Read>('scan'))
    render()
    return read
  },
}
