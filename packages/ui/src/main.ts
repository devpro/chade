import { showAlerts } from './alerts.js'
import { ApiError, route } from './api.js'
import { compliancePage } from './compliance.js'
import { element } from './dom.js'
import { diskPage } from './disk.js'
import { ago } from './format.js'
import { docs } from './docs.js'
import './finder.js'
import { inventoryPage } from './inventory.js'
import { list } from './list.js'
import { logsPage } from './logs.js'
import { reportPage } from './report.js'
import { repository } from './repository.js'
import { securityPage } from './security.js'
import { store } from './store.js'
import { updatesPage } from './updates.js'

// refreshes twice a minute only while visible because each read runs several git commands per repository
const REFRESH_MS = 30_000

let scannedAt: string | undefined
let failed = false
let loading = false
// queues navigation requested during an active read so clicks during a refresh are never dropped
let queued: (() => Promise<void>) | undefined

type Read = { machine: string; version: string; scannedAt?: string } | void

interface View {
  section: HTMLElement
  loaded: () => boolean
  clear: () => void
  show: (params: URLSearchParams) => Promise<Read>
  // handles both manual Refresh clicks and automatic background refreshes
  reload: (asked?: boolean) => Promise<Read>
  age?: () => string | undefined
  // sets the browser tab title for the current view so multiple chade tabs stay distinct
  title: (params: URLSearchParams) => string
}

const views: View[] = [list, repository, compliancePage, store, reportPage, diskPage, securityPage, updatesPage, inventoryPage, logsPage, docs]
// maps each view to its top-nav link, grouping single repository pages under Repositories
const links = new Map<View, string>([
  [list, 'repositories'],
  [repository, 'repositories'],
  [compliancePage, 'compliance'],
  [store, 'store'],
  [reportPage, 'report'],
  [diskPage, 'disk'],
  [securityPage, 'security'],
  [updatesPage, 'updates'],
  [inventoryPage, 'inventory'],
  [logsPage, 'logs'],
  [docs, 'docs'],
])

// resolves the active view from the URL fragment, defaulting to the repository list
function current(): View {
  const page = route().get('page')
  if (page === 'compliance') return compliancePage
  if (page === 'store') return store
  if (page === 'report') return reportPage
  if (page === 'disk') return diskPage
  if (page === 'security') return securityPage
  if (page === 'updates') return updatesPage
  if (page === 'inventory') return inventoryPage
  if (page === 'logs') return logsPage
  if (page === 'docs') return docs
  return route().has('path') ? repository : list
}

// returns the view's custom status text or the age of the last read
function age(): string {
  const own = current().age?.()
  if (own !== undefined) return own
  if (!scannedAt) return ''
  const read = ago(scannedAt, Date.now())
  return failed ? `No answer, last read ${read}` : `Read ${read}`
}

function renderAge(): void {
  const scanned = element('scanned')
  scanned.textContent = age()
  scanned.className = failed ? 'stale' : ''
}

function message(text: string): void {
  for (const view of views) view.section.hidden = true
  element('message').hidden = false
  element('message').textContent = text
}

function loaded(result: Read): void {
  failed = false
  if (!result) return renderAge()
  if (result.scannedAt !== undefined) scannedAt = result.scannedAt
  element('machine').textContent = result.machine
  element('version').textContent = `v${result.version}`
  renderAge()
}

function fail(error: unknown): void {
  const view = current()
  if (!(error instanceof ApiError)) return message(error instanceof Error ? error.message : String(error))
  if (error.kind === 'signed-out' || error.kind === 'ended') {
    for (const each of views) each.clear()
    scannedAt = undefined
    renderAge()
    return message(error.message)
  }
  // keeps rendered content visible on transient offline errors instead of replacing it with an error screen
  if (error.kind === 'offline' && view.loaded()) {
    failed = true
    return renderAge()
  }
  message(error.message)
}

function mark(): void {
  const view = current()
  document.title = `${view.title(route())} · Chade`
  const name = links.get(view)
  for (const link of element('pages').querySelectorAll<HTMLElement>('a')) {
    if (link.dataset.view === name) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
}

async function run(action: () => Promise<Read>): Promise<boolean> {
  mark()
  if (loading) {
    queued = async () => {
      await run(action)
    }
    return true
  }
  let read = false
  loading = true
  const button = element<HTMLButtonElement>('refresh')
  button.disabled = true
  try {
    const view = current()
    const result = await action()
    read = result !== undefined
    element('message').hidden = true
    for (const each of views) each.section.hidden = each !== view
    document.body.classList.toggle('wide', view === repository || view === store || view === reportPage || view === diskPage || view === securityPage || view === updatesPage)
    loaded(result)
    void showAlerts()
  } catch (error) {
    // marks the view as attempted so failed reads do not re-trigger behind the error message
    read = true
    fail(error)
  } finally {
    loading = false
    button.disabled = false
    const next = queued
    queued = undefined
    if (next) await next()
  }
  return read
}

const reload = async (asked = false): Promise<void> => {
  await run(() => current().reload(asked))
}
// refreshes views that display cached state immediately so recent external changes appear
const show = async (): Promise<void> => {
  const read = await run(() => current().show(route()))
  if (!read && (current() === list || current() === inventoryPage)) await reload()
}

element('refresh').addEventListener('click', () => void reload(true))
// updates the header timestamp or error banner when a background report, disk or scan run finishes
document.addEventListener('chade-measured', (event) => {
  const measured: View[] = [reportPage, diskPage, securityPage, updatesPage]
  if (!measured.includes(current())) return
  const { read, error } = (event as CustomEvent<{ read?: Read; error?: unknown }>).detail
  if (error === undefined) loaded(read)
  else fail(error)
  void showAlerts()
})
window.addEventListener('hashchange', () => void show())
setInterval(() => {
  if (document.visibilityState === 'visible') void reload()
}, REFRESH_MS)
// refreshes when the tab returns to the foreground so the user sees current repository state
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void reload()
})
setInterval(renderAge, 5000)
await show()
