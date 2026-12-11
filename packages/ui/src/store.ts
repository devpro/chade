import type { EntryChange, Machine, MachineView, Store, StoredFile, StoredList, SystemView } from '@chade/daemon'
import { address, get } from './api.js'
import { element, node, svg } from './dom.js'
import { contentLines } from './files.js'
import { ago } from './format.js'
import { categoriesOf, emptyLists, filesByFolder, rowOf, shortName, type Category, type Row } from './machine.js'
import { chooseSystem, chosenSystem } from './systems.js'

type Loaded = Store & { machine: string; version: string; scannedAt: string }

// A machine whose last snapshot is older than this says so.
const STALE_MS = 7 * 24 * 3600 * 1000
const CHANGES = 'changes'
// A list of settings reads as keys and values in the order of its file, where a list of things reads best as a grid by name.
const SETTINGS = new Set(['git-config', 'puppet', 'puppet-last-run', 'crontab'])

let loaded: Loaded | undefined
// What the address names: a machine, one of its systems, the view open, one list of it, and one file of the last snapshot.
let asked: { machine?: string; system?: string; open?: string; list?: string; file?: string } = {}
let search = ''
// A machine reads again only when its last snapshot is another one, and a file of a snapshot never changes.
const views = new Map<string, MachineView>()
const contents = new Map<string, StoredFile>()
let shownView: MachineView | undefined

function cached<T>(cache: Map<string, T>, key: string, read: () => Promise<T>): Promise<T> {
  const known = cache.get(key)
  if (known !== undefined) return Promise.resolve(known)
  return read().then((value) => {
    cache.set(key, value)
    return value
  })
}

// The machine shown: the one the address names, the one the server runs on otherwise, or the first of the store.
function machineOf(current: Loaded): Machine | undefined {
  return current.machines.find((machine) => machine.name === asked.machine) ?? current.machines.find((machine) => machine.name === current.machine) ?? current.machines[0]
}

// goes to a view of the machine and the system shown, or of those named, a machine named alone opening on its own system
function go(values: { open?: string; list?: string; file?: string } = {}, where?: { machine?: string; system?: string }): void {
  const { machine, system } = where ?? asked
  location.hash = address({ page: 'store', machine, system, ...values })
}

// What is told apart from one render to the next, so an answer that comes late never covers what was asked after it.
const place = (): string => JSON.stringify(asked)

const when = (date: string): string => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

// Each icon is a list of paths on a grid of 16 by 16.
function icon(paths: string[]): SVGElement {
  const created = svg('svg', { viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': 'true' })
  created.append(...paths.map((d) => svg('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })))
  return created
}

const HISTORY_ICON = ['M8 4.5V8l2.5 1.5', 'M2.5 8a5.5 5.5 0 1 0 1.6-3.9', 'M2.5 2.5v2.5H5']
const CHANGES_ICON = ['M3 5h10', 'M3 8h7', 'M3 11h4']
const BACK_ICON = ['M10 3.5L5.5 8l4.5 4.5']

// The tabs show only when the store has more than one machine, as one tab chooses nothing.
function renderMachines(current: Loaded, shown: Machine | undefined): void {
  const tabs = element('store-machines')
  tabs.hidden = current.machines.length < 2
  tabs.replaceChildren(
    ...current.machines.map((machine) => {
      const tab = node('button', machine.name, 'tab')
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-selected', String(machine === shown))
      tab.addEventListener('click', () => go({}, { machine: machine.name }))
      return tab
    }),
  )
}

// The system shown: the one the address names, the one chosen on another page, or the first of the machine.
function systemOf(view: MachineView): SystemView | undefined {
  const names = view.systems.map((system) => system.name)
  const name = asked.system !== undefined && names.includes(asked.system) ? asked.system : chosenSystem(names)
  return view.systems.find((system) => system.name === name)
}

function systemChoice(view: MachineView, shown: SystemView | undefined): HTMLElement {
  const group = node('div', '', 'segmented')
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', 'System')
  group.hidden = view.systems.length < 2
  group.append(
    ...view.systems.map((system) => {
      const choice = node('button', system.name, 'segment') as HTMLButtonElement
      choice.type = 'button'
      choice.setAttribute('aria-pressed', String(system === shown))
      choice.addEventListener('click', () => {
        chooseSystem(system.name)
        go({ open: asked.open === CHANGES ? CHANGES : undefined }, { machine: view.name, system: system.name })
      })
      return choice
    }),
  )
  return group
}

function changeCounts(changes: EntryChange[]): HTMLElement[] {
  const counted = (kind: EntryChange['kind'], mark: string) => {
    const count = changes.filter((change) => change.kind === kind).length
    return count > 0 ? [node('span', `${mark}${count}`, `delta ${kind}`)] : []
  }
  return [...counted('added', '+'), ...counted('updated', '~'), ...counted('removed', '−')]
}

function button(text: string, paths: string[], title: string, onClick: () => void, extra: HTMLElement[] = []): HTMLButtonElement {
  const created = node('button', '', 'store-button') as HTMLButtonElement
  created.type = 'button'
  created.title = title
  created.append(icon(paths), node('span', text), ...extra)
  created.addEventListener('click', onClick)
  return created
}

// The head of the page: the machine and its system, when its last snapshot was taken, and the ways to what it changed and to its history.
function renderHead(current: Loaded, view: MachineView, system: SystemView | undefined): void {
  const identity = node('div', '', 'store-identity')
  const title = node('div', '', 'store-title')
  title.append(node('h2', view.name, 'store-machine'), systemChoice(view, system))
  identity.append(title)
  const { snapshot, previous } = view
  if (snapshot) {
    const stale = Date.now() - Date.parse(snapshot.date) > STALE_MS
    const meta = node('p', '', 'store-meta')
    const age = node('span', ago(snapshot.date, Date.now()), stale ? 'store-age stale' : 'store-age')
    if (stale) age.title = 'The last snapshot is more than a week old: chade snapshot takes a new one'
    meta.append(node('span', `Last snapshot ${when(snapshot.date)}`), node('span', '·', 'store-dot'), age)
    identity.append(meta)
  }
  const actions = node('div', '', 'store-actions')
  if (system && snapshot) {
    const changed = system.changes.length > 0
    const title = previous ? `What the last snapshot changed on ${system.name} since the one of ${when(previous.date)}` : `What the first snapshot of ${view.name} holds`
    const open = button(changed ? 'What changed' : 'No change', CHANGES_ICON, title, () => go({ open: CHANGES }), changeCounts(system.changes))
    open.disabled = !changed
    open.classList.toggle('pressed', asked.open === CHANGES)
    actions.append(open)
  }
  if (current.repository && snapshot) {
    const link = node('a', '', 'store-button') as HTMLAnchorElement
    link.href = address({ ...current.repository, commit: snapshot.hash })
    link.title = `Every snapshot, in the history of ${current.repository.path}`
    link.append(icon(HISTORY_ICON), node('span', 'History'))
    actions.append(link)
  }
  const input = element<HTMLInputElement>('store-search')
  input.hidden = !system
  actions.append(input)
  element('store-head').replaceChildren(identity, actions)
}

function tile(category: Category): HTMLElement {
  const box = node('button', '', 'tile') as HTMLButtonElement
  box.type = 'button'
  const head = node('span', '', 'tile-head')
  head.append(node('span', category.label, 'tile-label'), ...changeCounts(category.changes))
  // A name or a word takes a smaller size than a number, so it shows whole.
  const numeric = /^\d+$/.test(category.value)
  box.append(head, node('span', category.value, numeric ? 'tile-value' : 'tile-value words'))
  if (category.text) box.append(node('span', category.text, 'tile-text'))
  box.title = `Show ${category.label.toLowerCase()}`
  box.addEventListener('click', () => go({ open: category.id }))
  return box
}

function overview(system: SystemView): HTMLElement[] {
  const tiles = node('div', '', 'tiles')
  tiles.append(...categoriesOf(system).map(tile))
  const empty = emptyLists(system)
  return [tiles, ...(empty.length > 0 ? [node('p', `Empty in this snapshot: ${empty.join(', ')}`, 'store-note')] : [])]
}

// An item of a grid: the name people know, what tells it apart under it, and a version or a value as a pill.
function item(row: Row, open?: () => void): HTMLElement {
  const cell = node(open ? 'button' : 'div', '', open ? 'item item-button' : 'item')
  const main = node('span', '', 'item-main')
  main.append(node('span', row.primary, 'item-name'))
  if (row.secondary) main.append(node('span', row.secondary, 'item-sub'))
  cell.append(main)
  if (row.aside) cell.append(node('span', row.aside, 'item-pill'))
  cell.title = [row.primary, row.secondary, row.aside].filter(Boolean).join('\n')
  if (open) {
    ;(cell as HTMLButtonElement).type = 'button'
    cell.addEventListener('click', open)
  }
  return cell
}

// A setting: its key, and its value in full, as a value cut short says nothing.
function pair(row: Row): HTMLElement {
  const line = node('div', '', 'pair')
  line.append(node('span', row.primary, 'pair-key'), node('span', row.secondary ?? '', 'pair-value'))
  return line
}

function section(title: string, count: number | undefined, content: HTMLElement, options: { folder?: boolean; source?: () => void; tone?: string } = {}): HTMLElement {
  const part = node('section', '', ['detail-group', options.tone].filter(Boolean).join(' '))
  const head = node('div', '', 'detail-group-head')
  head.append(node('h3', title, options.folder ? 'detail-group-title folder' : 'detail-group-title'))
  if (count !== undefined) head.append(node('span', String(count), 'detail-count'))
  if (options.source) {
    const open = node('button', 'View the file', 'detail-source') as HTMLButtonElement
    open.type = 'button'
    open.title = `Open the file ${title} is read from`
    open.addEventListener('click', options.source)
    head.append(open)
  }
  part.append(head, content)
  return part
}

const matches = (row: Row): boolean => !search || [row.primary, row.secondary, row.aside].some((text) => text?.toLowerCase().includes(search.toLowerCase()))

function grid(cells: HTMLElement[]): HTMLElement {
  const created = node('div', '', 'items')
  created.append(...cells)
  return created
}

const openFile = (path: string) => () => go({ open: asked.open, list: asked.list, file: path })

// The sections of one list: a grid of things, the settings as pairs, or the repositories under their folders.
function listSections(list: StoredList, titled: boolean): HTMLElement[] {
  const rows = list.entries.map((entry) => rowOf(list, entry)).filter(matches)
  if (rows.length === 0) return []
  const title = titled ? list.title : shortName(list)
  const source = openFile(list.path)
  if (SETTINGS.has(list.id)) {
    const pairs = node('div', '', 'pairs')
    pairs.append(...rows.map(pair))
    return [section(title, rows.length, pairs, { source })]
  }
  rows.sort((a, b) => a.primary.localeCompare(b.primary, undefined, { sensitivity: 'base' }))
  if (list.id === 'git-repos') {
    const folders = new Map<string, Row[]>()
    for (const row of rows) folders.set(row.secondary ?? '', [...(folders.get(row.secondary ?? '') ?? []), { primary: row.primary, secondary: row.aside }])
    return [...folders].sort(([a], [b]) => a.localeCompare(b)).map(([folder, members]) => section(folder, members.length, grid(members.map((row) => item(row))), { folder: true }))
  }
  return [section(title, rows.length, grid(rows.map((row) => item(row))), { source })]
}

function fileSections(system: SystemView): HTMLElement[] {
  return filesByFolder(system.files).flatMap(({ folder, files }) => {
    const kept = files.filter((file) => matches({ primary: file.name, secondary: folder }))
    if (kept.length === 0) return []
    return [section(folder, kept.length, grid(kept.map((file) => item({ primary: file.name }, openFile(file.path)))), { folder: true })]
  })
}

// The bar of a view: the way back, its title, and its count.
function viewBar(title: string, count: number | undefined, back: { text: string; to: () => void }): HTMLElement {
  const bar = node('div', '', 'detail-bar')
  const backButton = node('button', '', 'detail-back') as HTMLButtonElement
  backButton.type = 'button'
  backButton.title = `Back to ${back.text} (Escape)`
  backButton.append(icon(BACK_ICON), node('span', back.text))
  backButton.addEventListener('click', back.to)
  const heading = node('div', '', 'detail-heading')
  heading.append(node('h2', title, 'detail-title'))
  if (count !== undefined) heading.append(node('span', String(count), 'detail-total'))
  bar.append(backButton, heading)
  return bar
}

// The tabs of a view with more than one list, so a long list does not hide the short ones after it.
function listTabs(category: Category): HTMLElement | undefined {
  const lists = category.lists.filter((list) => list.entries.length > 0)
  if (lists.length < 2) return undefined
  const tabs = node('nav', '', 'detail-tabs')
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', category.label)
  const tab = (text: string, count: number, id: string | undefined) => {
    const created = node('button', '', 'tab')
    created.setAttribute('role', 'tab')
    created.setAttribute('aria-selected', String(asked.list === id))
    created.append(node('span', text), node('span', String(count), 'count'))
    created.addEventListener('click', () => go({ open: category.id, list: id }))
    return created
  }
  const total = lists.reduce((sum, list) => sum + list.entries.length, 0)
  tabs.append(tab('All', total, undefined), ...lists.map((list) => tab(shortName(list), list.entries.length, list.id)))
  return tabs
}

const KIND: Record<EntryChange['kind'], string> = { added: 'Added', updated: 'Changed', removed: 'Removed' }

function changeSections(system: SystemView): HTMLElement[] {
  return (['added', 'updated', 'removed'] as const).flatMap((kind) => {
    const changes = system.changes.filter((change) => change.kind === kind)
    if (changes.length === 0) return []
    const cells = changes.map((change) => {
      const versions = kind === 'updated' && change.from !== undefined ? `${change.from} → ${change.to}` : (change.to ?? change.from)
      const path = change.path
      return item({ primary: change.name, secondary: change.where, aside: versions }, path ? openFile(path) : undefined)
    })
    return [section(KIND[kind], changes.length, grid(cells), { tone: `changed-${kind}` })]
  })
}

// The view of one file of the last snapshot, as it holds it.
async function fileView(view: MachineView, system: SystemView, holder: HTMLElement): Promise<void> {
  const path = asked.file as string
  const snapshot = view.snapshot
  if (!snapshot) return
  const at = place()
  const shown = system.files.find((file) => file.path === path)?.shown ?? system.lists.find((list) => list.path === path)?.title ?? path
  const category = categoriesOf(system).find((one) => one.id === asked.open)
  const backText = asked.open === CHANGES ? 'What changed' : (category?.label ?? view.name)
  const bar = viewBar(shown, undefined, { text: backText, to: () => go({ open: asked.open, list: asked.list }) })
  bar.classList.add('file-bar')
  const box = node('div', '', 'detail-file')
  holder.replaceChildren(bar, box)
  try {
    const file = await cached(contents, `${snapshot.hash}\n${path}`, () => get<StoredFile>('snapshot-file', { machine: view.name, commit: snapshot.hash, path }))
    if (at !== place()) return
    box.replaceChildren(...(file.binary ? [node('p', 'Binary file, not shown.', 'empty')] : contentLines(file.content)))
  } catch (error) {
    if (at === place()) box.replaceChildren(node('p', error instanceof Error ? error.message : String(error), 'error'))
  }
}

// The body of the page: the tiles, the view of one tile, what the last snapshot changed, what the search finds, or one file.
function renderBody(view: MachineView, system: SystemView | undefined): void {
  const holder = element('store-body')
  if (!system) return holder.replaceChildren(node('p', 'This machine has no system in its last snapshot.', 'empty'))
  const home = { text: view.name, to: () => go() }
  if (asked.file !== undefined) {
    void fileView(view, system, holder)
    return
  }
  if (search) {
    const found = [...system.lists.flatMap((list) => listSections(list, true)), ...fileSections(system)]
    const bar = viewBar(`Found for “${search}”`, undefined, { text: view.name, to: clearSearch })
    return holder.replaceChildren(bar, ...(found.length > 0 ? found : [node('p', `Nothing on ${system.name} matches ${search}`, 'empty')]))
  }
  if (asked.open === CHANGES) {
    const title = view.previous ? `Changed since ${when(view.previous.date)}` : 'First snapshot'
    return holder.replaceChildren(viewBar(title, system.changes.length, home), ...changeSections(system))
  }
  const category = asked.open === undefined ? undefined : categoriesOf(system).find((one) => one.id === asked.open)
  if (!category) return holder.replaceChildren(...overview(system))
  const count = category.files.length + category.lists.reduce((sum, list) => sum + list.entries.length, 0)
  const tabs = listTabs(category)
  const lists = category.lists.filter((list) => asked.list === undefined || list.id === asked.list)
  const titled = category.lists.length === 1
  const content = [...lists.flatMap((list) => listSections(list, titled)), ...(category.files.length > 0 ? fileSections(system) : [])]
  holder.replaceChildren(viewBar(category.label, count, home), ...(tabs ? [tabs] : []), ...content)
}

function clearSearch(): void {
  search = ''
  element<HTMLInputElement>('store-search').value = ''
  if (loaded && shownView) renderView(loaded, shownView)
}

function renderView(current: Loaded, view: MachineView): void {
  const system = systemOf(view)
  renderHead(current, view, system)
  renderBody(view, system)
}

function render(current: Loaded): void {
  element('store-path').textContent = current.path ?? ''
  // hides the command that takes a snapshot, because it fails until a store is set
  element('store-hint').hidden = current.path === undefined
  const machine = machineOf(current)
  renderMachines(current, machine)
  const content = element('store-content')
  if (current.path === undefined) return content.replaceChildren(node('p', 'No store yet. The chade config set store <path> command names the git repository that chade snapshot commits into.', 'empty'))
  if (current.error !== undefined) return content.replaceChildren(node('p', current.error, 'error'))
  if (!machine) return content.replaceChildren(node('p', 'No snapshot yet. The chade snapshot command takes the first one.', 'empty'))
  if (!document.getElementById('store-body')) content.replaceChildren(...storeLayout())
  const key = `${machine.name}\n${machine.snapshots[0]?.hash}`
  const known = views.get(key)
  if (known) {
    shownView = known
    return renderView(current, known)
  }
  const at = place()
  get<MachineView>('store-machine', { machine: machine.name }).then(
    (view) => {
      views.set(key, view)
      shownView = view
      if (at === place()) renderView(current, view)
    },
    (error: unknown) => {
      if (at === place()) element('store-body').replaceChildren(node('p', error instanceof Error ? error.message : String(error), 'error'))
    },
  )
}

// The parts of the page, made once, so the search keeps its focus while the rest changes under it.
function storeLayout(): HTMLElement[] {
  const head = node('header', '', 'store-head')
  head.id = 'store-head'
  const input = node('input', '', 'store-search') as HTMLInputElement
  input.id = 'store-search'
  input.type = 'search'
  input.placeholder = 'Find a package, a file, a service'
  input.setAttribute('aria-label', 'Find in what the machine holds')
  input.value = search
  input.addEventListener('input', () => {
    search = input.value.trim()
    if (loaded && shownView) renderView(loaded, shownView)
  })
  head.append(input)
  const body = node('div', '', 'store-body')
  body.id = 'store-body'
  return [head, body]
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || store.section.hidden) return
  if (asked.file !== undefined) go({ open: asked.open, list: asked.list })
  else if (search) clearSearch()
  else if (asked.open !== undefined) go()
})

// The store: its machines, and what the last snapshot of one holds, a tile for each kind of thing and a view of each.
export const store = {
  section: element('store'),
  title: (params: URLSearchParams): string => (params.get('machine') ? `${params.get('machine')}, store` : 'Store'),
  loaded: (): boolean => loaded !== undefined,
  clear: (): void => {
    loaded = undefined
  },
  async show(params: URLSearchParams): Promise<{ machine: string; version: string; scannedAt: string } | void> {
    asked = {
      machine: params.get('machine') ?? undefined,
      system: params.get('system') ?? undefined,
      open: params.get('open') ?? undefined,
      list: params.get('list') ?? undefined,
      file: params.get('file') ?? undefined,
    }
    if (!loaded) return this.reload()
    render(loaded)
  },
  async reload(): Promise<{ machine: string; version: string; scannedAt: string }> {
    loaded = await get<Loaded>('store')
    render(loaded)
    return loaded
  },
}
