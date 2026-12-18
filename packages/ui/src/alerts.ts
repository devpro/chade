// The alerts module alone, as the rest of the daemon is for Node and not for the page.
import type { Alert, AlertPlace, AlertReason } from '@chade/daemon/alerts'
import { address, get, post } from './api.js'
import { commandLine, element, node } from './dom.js'

// The count in the header of every page, for what needs an action now, with its panel, and nothing at all the rest of the time.

const REASONS: Record<AlertReason, { text: string; title: string }> = {
  malicious: { text: 'malicious', title: 'The package is malicious, and may have run at its install' },
  exploited: { text: 'used in attacks', title: 'CISA lists this vulnerability as used by attackers' },
  critical: { text: 'critical', title: 'A critical vulnerability of a runtime or of the system' },
}
const PLACES_SHOWN = 3

let alerts: Alert[] = []
let checking = false
let failure = ''
let shown = ''

function fixText(alert: Alert): string {
  if (alert.reason === 'malicious') return 'remove it'
  if (!alert.fixed) return 'see the advisory'
  return /^KB\d+$/.test(alert.fixed) ? `install ${alert.fixed} with Windows Update` : `update to ${alert.fixed}`
}

function placeLine(place: AlertPlace): HTMLElement {
  const line = node('li', '', 'alert-place')
  line.append(node('span', place.label, 'place-label'))
  if (place.running) {
    const running = node('span', 'running', 'badge warn')
    running.title = place.running.join(', ')
    line.append(running)
  }
  if (place.command) line.append(commandLine(place.command))
  else if (place.advice) line.title = place.advice
  return line
}

function advisoryLink(id: string): HTMLElement {
  const link = node('a', id, 'advisory') as HTMLAnchorElement
  link.href = id.startsWith('CVE-') ? `https://www.cve.org/CVERecord?id=${encodeURIComponent(id)}` : `https://osv.dev/vulnerability/${encodeURIComponent(id)}`
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

function alertItem(alert: Alert): HTMLElement {
  const item = node('li', '', 'alert-item')
  const head = node('div', '', 'alert-head')
  // Opens the tab its first place is on, on this advisory alone.
  const name = node('a', `${alert.package} ${alert.version}`.trim(), 'alert-name') as HTMLAnchorElement
  name.href = address({ page: 'security', tab: alert.places[0].kind, find: alert.ids[0] })
  name.title = `Show ${name.textContent} on the Security page`
  name.addEventListener('click', () => element('alerts').hidePopover())
  const reason = node('span', REASONS[alert.reason].text, 'badge bad')
  reason.title = REASONS[alert.reason].title
  head.append(name, reason, node('span', fixText(alert), 'alert-fix'))
  const summary = node('p', '', 'alert-summary')
  if (alert.ids[0]) summary.append(advisoryLink(alert.ids[0]), ' ')
  if (alert.ids.length > 1) {
    const more = node('span', `and ${alert.ids.length - 1} more `)
    more.title = alert.ids.slice(1).join(', ')
    summary.append(more)
  }
  summary.append(alert.summary)
  const places = node('ul')
  places.append(...alert.places.slice(0, PLACES_SHOWN).map(placeLine))
  if (alert.places.length > PLACES_SHOWN) places.append(node('li', `and ${alert.places.length - PLACES_SHOWN} more places`, 'alert-place'))
  item.append(head, summary, places)
  return item
}

function render(): void {
  const panel = element('alerts')
  const button = element('alerts-button')
  button.hidden = alerts.length === 0
  if (alerts.length === 0) panel.hidePopover()
  // Drawn again only for a change, so that a command being copied stays under the pointer.
  const state = JSON.stringify([alerts, checking, failure])
  if (state === shown) return
  shown = state
  const title = alerts.length === 1 ? '1 alert' : `${alerts.length} alerts`
  button.textContent = title
  button.title = 'Security problems that need an action now'
  const check = node('button', checking ? 'Checking…' : 'Check again', 'action') as HTMLButtonElement
  check.type = 'button'
  check.disabled = checking
  check.title = 'Reads the machine again, which takes less than a minute, as chade alerts does'
  check.addEventListener('click', checkAgain)
  const link = node('a', 'All findings', 'action') as HTMLAnchorElement
  link.href = '#security'
  link.title = 'Opens the Security page'
  link.addEventListener('click', () => panel.hidePopover())
  const bar = node('div', '', 'alert-bar')
  bar.append(node('h2', 'To act on now'), link, check)
  const list = node('ul', '', 'alert-list')
  list.append(...alerts.map(alertItem))
  panel.replaceChildren(bar, ...(failure ? [node('p', failure, 'alert-failure')] : []), list)
}

function checkAgain(): void {
  checking = true
  failure = ''
  render()
  post<{ alerts: Alert[] }>('alerts', {})
    .then(
      (read) => {
        alerts = read.alerts
      },
      (error: unknown) => {
        failure = `The check failed: ${error instanceof Error ? error.message : String(error)}`
      },
    )
    .finally(() => {
      checking = false
      render()
    })
}

// Reads what the server knows, and keeps what is shown when it does not answer, as the page itself says so.
export async function showAlerts(): Promise<void> {
  if (checking) return
  const read = await get<{ alerts: Alert[] }>('alerts').catch(() => undefined)
  if (!read || checking) return
  alerts = read.alerts
  render()
}
