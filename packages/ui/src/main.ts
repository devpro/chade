import { showAlerts } from './alerts.js'
import { ApiError, route } from './api.js'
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

// A read costs a few git commands per repository, so the page reads again twice a minute, and only while it is looked at.
const REFRESH_MS = 30_000

let scannedAt: string | undefined
let failed = false
let loading = false
// What was asked while a read was running, done when it ends: a commit chosen during a refresh is not lost.
let queued: (() => Promise<void>) | undefined

type Read = { machine: string; version: string; scannedAt?: string } | void

interface View {
  section: HTMLElement
  loaded: () => boolean
  clear: () => void
  show: (params: URLSearchParams) => Promise<Read>
  // Asked by the Refresh button, or by the page reading itself again.
  reload: (asked?: boolean) => Promise<Read>
  age?: () => string | undefined
  // What the tab of the browser is named while the view is shown, so that several tabs of the interface tell apart.
  title: (params: URLSearchParams) => string
}

const views: View[] = [list, repository, store, reportPage, diskPage, securityPage, updatesPage, inventoryPage, logsPage, docs]
// The link of the top of the page each view is reached by, a repository being one of the repositories.
const links = new Map<View, string>([
  [list, 'repositories'],
  [repository, 'repositories'],
  [store, 'store'],
  [reportPage, 'report'],
  [diskPage, 'disk'],
  [securityPage, 'security'],
  [updatesPage, 'updates'],
  [inventoryPage, 'inventory'],
  [logsPage, 'logs'],
  [docs, 'docs'],
])

// The view the address names: the store, the report, the disk, the security page, a repository when it gives one, the list otherwise.
function current(): View {
  const page = route().get('page')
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

// A page that tells its own age says it, the others the age of the last read.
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
  // A page that already shows something keeps it when a read gets no answer, and says the read failed.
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
    // A read that failed has said why, and is not tried again behind the message.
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
// A list shown from what was read before is read again behind it, so a repository just left shows as it is now.
const show = async (): Promise<void> => {
  const read = await run(() => current().show(route()))
  if (!read && (current() === list || current() === inventoryPage)) await reload()
}

element('refresh').addEventListener('click', () => void reload(true))
// A report measured or a scan run behind the page says so when it is done.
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
// A tab that comes back to the front shows the present, not what it read before it was left.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void reload()
})
setInterval(renderAge, 5000)
await show()
