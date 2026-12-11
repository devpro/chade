import { diskNotes, type Disk, type DiskEntry, type DiskMeasure } from '@chade/daemon/disk'
import { address, get } from './api.js'
import { element, node } from './dom.js'
import { bytes } from './format.js'
import { chooseSystem, chosenSystem } from './systems.js'

type Loaded = Disk & { version: string; scannedAt: string }

let disk: Loaded | undefined
let measuring = false
// The system and the folder shown, as the address names them.
let asked: { system?: string; at?: string } = {}

function join(parent: string, name: string, separator: string): string {
  return parent.endsWith(separator) ? `${parent}${name}` : `${parent}${separator}${name}`
}

// The folders from the one measured down to the one asked, which stops at the last one the measure lists.
// An address of an earlier measure then shows the nearest folder that is still listed.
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

// A folder that lists entries opens, and one without is only smaller things, which the measure did not keep.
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

// One tab for each system measured, or that failed, the address keeping the one shown.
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

// names the root of Linux, a slash alone being too small to click, where the drive of Windows reads as such
function rootName(path: string): string {
  return path === '/' ? '/ (root)' : path
}

// The path of the folder shown, a chip for each folder above it, the root named as such.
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
  // A machine of one system has no tab, and no empty line where they would be.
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
  // The notes are about the whole measure, so they stay the same in every folder.
  element('disk-notes').replaceChildren(...diskNotes(measure, bytes).map((note) => node('p', note, 'disk-missing')))
  const folders = trail(measure, asked.at ?? measure.tree.name)
  const here = folders.at(-1) ?? folders[0]
  element('disk-path').replaceChildren(...crumbs(measure, folders), node('span', bytes(here.entry.bytes), 'disk-size'))
  const entries = here.entry.entries ?? []
  const sized = entries.filter((entry) => !entry.unreadable)
  const refused = entries.filter((entry) => entry.unreadable)
  const left = here.entry.bytes - sized.reduce((sum, entry) => sum + entry.bytes, 0)
  const list = node('div', '', 'disk-list')
  // what is smaller sits after what is listed and before the folders that are not measured, in the order of the sizes
  list.append(
    ...sized.map((entry) => row(measure, entry, join(here.path, entry.name, separator), here.entry.bytes)),
    ...(left > 0 ? [rest(left, here.entry.bytes, threshold)] : []),
    ...refused.map((entry) => row(measure, entry, join(here.path, entry.name, separator), here.entry.bytes)),
  )
  element('disk-entries').replaceChildren(list)
}

// A measure takes the time du and robocopy take, so it runs behind the page, which stays free to leave.
// The page that holds the views is told the outcome, to say it as it says any read or any failure.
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

// What chade disk measures: what takes the disk of each system, folder by folder, from the whole disk down to what is large.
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
  // Read again when asked, as a terminal or the daily run may have saved a new one, and never measured by the page reading itself again.
  async reload(requested = false): Promise<Loaded | void> {
    if (!requested || measuring) return
    disk = await get<Loaded>('disk')
    render()
    return disk
  },
}
