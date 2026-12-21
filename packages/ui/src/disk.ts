import { diskNotes, type Disk, type DiskEntry, type DiskMeasure } from '@chade/daemon/disk'
import { address, get } from './api.js'
import { element, node } from './dom.js'
import { bytes } from './format.js'
import { chooseSystem, chosenSystem } from './systems.js'

type Loaded = Disk & { version: string; scannedAt: string }

let disk: Loaded | undefined
let measuring = false
// tracks the system and folder requested by the address fragment
let asked: { system?: string; at?: string } = {}

function join(parent: string, name: string, separator: string): string {
  return parent.endsWith(separator) ? `${parent}${name}` : `${parent}${separator}${name}`
}

// walks from the measured root to the requested folder, stopping at the deepest listed ancestor for stale addresses
function trail(measure: DiskMeasure, path: string): { path: string; entry: DiskEntry }[] {
  const { tree, separator } = measure
  const found = [{ path: tree.name, entry: tree }]
  const below = path.startsWith(tree.name) ? path.slice(tree.name.length) : ''
  for (const name of below.split(separator).filter(Boolean)) {
    const last = found.at(-1) ?? found[0]
    const next = last.entry.entries?.find((entry) => entry.kind === 'folder' && entry.name === name && entry.entries)
    if (!next) break
    found.push({ path: join(last.path, name, separator), entry: next })
  }
  return found
}

function link(text: string, system: string, path: string): HTMLAnchorElement {
  const created = node('a', text) as HTMLAnchorElement
  created.href = address({ page: 'disk', system, at: path })
  return created
}

function bar(share: number): HTMLElement {
  const created = node('span', '', 'disk-bar')
  const fill = node('span')
  fill.style.width = `${Math.max(0.5, Math.min(1, share) * 100)}%`
  created.append(fill)
  return created
}

function percent(share: number): string {
  return share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`
}

// renders one disk entry row, making only folders with listed children clickable
function row(measure: DiskMeasure, entry: DiskEntry, path: string, total: number): HTMLElement {
  const created = node('div', '', entry.unreadable ? 'disk-row closed' : 'disk-row')
  const name = entry.kind === 'folder' ? `${entry.name}${measure.separator}` : entry.name
  const label = entry.entries ? link(name, measure.system, path) : node('span', name)
  label.classList.add('disk-name')
  label.title = path
  if (entry.unreadable) {
    created.append(label, node('span', 'not readable', 'disk-note'))
    const reader = measure.separator === '\\' ? 'an administrator reads' : 'root reads'
    created.title = `Only ${reader} this folder, so what it holds is not measured`
    return created
  }
  if (entry.kind === 'folder' && !entry.entries) created.title = `Everything in it is smaller than ${bytes(measure.threshold)}`
  const share = total > 0 ? entry.bytes / total : 0
  created.append(label, bar(share), node('span', bytes(entry.bytes), 'disk-size'), node('span', percent(share), 'disk-share'))
  return created
}

function rest(bytesLeft: number, total: number, threshold: number): HTMLElement {
  const created = node('div', '', 'disk-row rest')
  const share = total > 0 ? bytesLeft / total : 0
  created.append(node('span', `Smaller than ${bytes(threshold)}`, 'disk-name'), bar(share), node('span', bytes(bytesLeft), 'disk-size'), node('span', percent(share), 'disk-share'))
  created.title = 'The files of this folder, and the folders and files under it, each smaller than the smallest size listed'
  return created
}

// renders one tab per measured or failed system and persists the choice in the address
function tabs(systems: string[], shown: string | undefined): HTMLElement[] {
  if (systems.length < 2) return []
  return systems.map((system) => {
    const tab = node('a', system, 'tab') as HTMLAnchorElement
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-selected', String(system === shown))
    tab.href = address({ page: 'disk', system })
    tab.addEventListener('click', () => chooseSystem(system))
    return tab
  })
}

// labels the Linux root as Root because a bare slash is too narrow to click, while Windows drive letters read clearly
function rootName(path: string): string {
  return path === '/' ? '/ (root)' : path
}

// builds clickable path chips from the measured root down to the current folder
function crumbs(measure: DiskMeasure, folders: { path: string; entry: DiskEntry }[]): (HTMLElement | string)[] {
  const created: (HTMLElement | string)[] = []
  folders.forEach((folder, index) => {
    const name = index > 0 ? folder.entry.name : rootName(folder.path)
    if (index > 0) created.push(node('span', '›', 'disk-separator'))
    const chip = index === folders.length - 1 ? node('span', name, 'disk-crumb disk-here') : link(name, measure.system, folder.path)
    chip.classList.add('disk-crumb')
    created.push(chip)
  })
  return created
}

function stateText(): string {
  if (measuring) return 'Measuring the disk, which can take a few minutes…'
  return disk ? `Measured ${new Date(disk.scannedAt).toLocaleString()}` : ''
}

function render(): void {
  const state = element('disk-state')
  state.textContent = stateText()
  state.classList.toggle('measuring', measuring)
  element<HTMLButtonElement>('disk-measure').disabled = measuring
  const clear = (): void => {
    element('disk-summary').textContent = ''
    for (const id of ['disk-tabs', 'disk-notes', 'disk-path', 'disk-entries']) element(id).replaceChildren()
  }
  if (!disk) return clear()
  const failures = disk.failures ?? []
  const systems = [...disk.measures.map((measure) => measure.system), ...failures.map((failure) => failure.system)]
  const shown = asked.system !== undefined && systems.includes(asked.system) ? asked.system : chosenSystem(systems)
  const shownTabs = tabs(systems, shown)
  element('disk-tabs').replaceChildren(...shownTabs)
  // hides the tab bar on single-system machines so no empty strip shows
  element('disk-tabs').parentElement!.hidden = shownTabs.length === 0
  const measure = disk.measures.find((one) => one.system === shown)
  if (!measure) {
    clear()
    element('disk-tabs').replaceChildren(...tabs(systems, shown))
    const failure = failures.find((one) => one.system === shown)
    element('disk-notes').replaceChildren(node('p', `Not measured: ${failure?.error ?? 'no measure'}`, 'disk-missing'))
    return
  }
  const { usage, threshold, separator } = measure
  element('disk-summary').textContent = usage ? `${bytes(usage.used)} used of ${bytes(usage.size)}, ${bytes(usage.available)} free` : ''
  // displays measure-wide notes in every folder because they apply to the whole disk
  element('disk-notes').replaceChildren(...diskNotes(measure, bytes).map((note) => node('p', note, 'disk-missing')))
  const folders = trail(measure, asked.at ?? measure.tree.name)
  const here = folders.at(-1) ?? folders[0]
  element('disk-path').replaceChildren(...crumbs(measure, folders), node('span', bytes(here.entry.bytes), 'disk-size'))
  const entries = here.entry.entries ?? []
  const sized = entries.filter((entry) => !entry.unreadable)
  const refused = entries.filter((entry) => entry.unreadable)
  const left = here.entry.bytes - sized.reduce((sum, entry) => sum + entry.bytes, 0)
  const list = node('div', '', 'disk-list')
  // places the smaller-items remainder after listed entries and before unreadable folders in size order
  list.append(
    ...sized.map((entry) => row(measure, entry, join(here.path, entry.name, separator), here.entry.bytes)),
    ...(left > 0 ? [rest(left, here.entry.bytes, threshold)] : []),
    ...refused.map((entry) => row(measure, entry, join(here.path, entry.name, separator), here.entry.bytes)),
  )
  element('disk-entries').replaceChildren(list)
}

// runs a disk measure in the background so the user can leave the page, then notifies the shell of the outcome
function measure(fresh: boolean): void {
  if (measuring) return
  measuring = true
  render()
  const done = (detail: { read?: Loaded; error?: unknown }): void => {
    measuring = false
    render()
    document.dispatchEvent(new CustomEvent('chade-measured', { detail }))
  }
  get<Loaded>('disk', fresh ? { fresh: '1' } : {}).then(
    (read) => {
      disk = read
      done({ read })
    },
    (error: unknown) => done({ error }),
  )
}

element('disk-measure').addEventListener('click', () => measure(true))

// renders the Disk page showing folder-by-folder disk usage from the root down to the size threshold
export const diskPage = {
  section: element('disk'),
  title: (params: URLSearchParams): string => `Disk ${params.get('at') ?? params.get('system') ?? ''}`.trim(),
  loaded: (): boolean => disk !== undefined,
  clear: (): void => {
    disk = undefined
  },
  age: (): string | undefined => (measuring ? 'Measuring…' : undefined),
  async show(params: URLSearchParams): Promise<{ machine: string; version: string; scannedAt?: string }> {
    asked = { system: params.get('system') ?? undefined, at: params.get('at') ?? undefined }
    if (asked.system) chooseSystem(asked.system)
    render()
    if (disk) return disk
    measure(false)
    return get<{ machine: string; version: string }>('ping')
  },
  // reloads saved disk data only when requested, never triggering a new measurement during periodic refresh
  async reload(requested = false): Promise<Loaded | void> {
    if (!requested || measuring) return
    disk = await get<Loaded>('disk')
    render()
    return disk
  },
}
