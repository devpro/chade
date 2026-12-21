import type { Repository, RepositoryCheck } from '@chade/daemon'
import { TECHNOLOGIES } from '@chade/daemon/technologies'
import { address, get, keepAddress, post, route } from './api.js'
import { element, node } from './dom.js'
import { forgeIcon } from './forge.js'
import { ago, changes, checkOf, matches, needsAttention, summary, sync, tone, type Badge } from './format.js'
import { CHANGED_EVENT, notify, reason, refused } from './notice.js'
import { chooseSystem, chosenSystem, systemTabs } from './systems.js'

export interface State {
  version: string
  machine: string
  scannedAt: string
  repositories: Repository[]
  warnings: string[]
}

let state: State | undefined
// maps system and repository path to the latest IstarCI check loaded after the list
let latest = new Map<string, RepositoryCheck>()
// holds active technology filters, empty when showing all repositories
let wanted = new Set<string>()
const keyOf = (system: string, path: string): string => `${system}\n${path}`

type Sync = 'pull' | 'push'
// tracks the active pull or push outside row elements so re-renders keep its spinner visible
let running: { key: string; action: Sync } | undefined
// keeps the repositories that the list shows, for Fetch, and whether Fetch runs
let listed: Repository[] = []
let fetching = false

// returns one-click sync actions git can run safely: pull when behind, push when ahead without being behind or unpushed with a remote
export function syncActions(repository: Repository): Sync[] {
  if (repository.error !== undefined || !repository.branch) return []
  if (!repository.upstream) return repository.remote ? ['push'] : []
  if ((repository.behind ?? 0) > 0) return ['pull']
  if ((repository.ahead ?? 0) > 0) return ['push']
  return []
}

async function runSync(repository: Repository, action: Sync): Promise<void> {
  if (running) return
  const { system, path, name } = repository
  const key = keyOf(system, path)
  running = { key, action }
  render()
  notify(`${action === 'pull' ? 'Pulling' : 'Pushing'} ${name}…`, '', 'running')
  try {
    const { output } = await post<{ output: string }>('action', { system, path, action })
    notify(`${action === 'pull' ? 'Pulled' : 'Pushed'} ${name}`, output, 'done')
  } catch (error) {
    notify(`${refused(action)} for ${name}`, reason(error), 'failed')
  }
  running = undefined
  document.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: key }))
  await list.reload().catch(() => render())
}

// fetches the repositories that the list shows, as chade fetch does with their paths, and reads the list again to show the new counts
async function fetchListed(): Promise<void> {
  const targets = listed.filter((repository) => repository.error === undefined)
  if (fetching || targets.length === 0) return
  fetching = true
  render()
  const count = `${targets.length} ${targets.length === 1 ? 'repository' : 'repositories'}`
  notify(`Fetching ${count}…`, '', 'running')
  try {
    const { output, results } = await post<{ output: string; results: { outcome: string }[] }>('fetch', { system: targets[0].system, paths: targets.map((repository) => repository.path) })
    const [title, ...rest] = output.split('\n')
    notify(title, rest.join('\n').trim(), results.every((result) => result.outcome === 'fetched') ? 'done' : 'failed')
  } catch (error) {
    notify(refused('fetch'), reason(error), 'failed')
  }
  fetching = false
  await list.reload().catch(() => render())
}

// stops the fetch, as Ctrl+C does for chade fetch, and fetchListed shows what was fetched
async function cancelFetch(): Promise<void> {
  notify('Cancelling the fetch…', '', 'running')
  await post('cancel-fetch', {}).catch((error: unknown) => notify(refused('cancel the fetch'), reason(error), 'failed'))
}

// shows on the button how many repositories it fetches, because the filter changes them, and makes it Cancel while the fetch runs
function renderFetch(): void {
  const button = element<HTMLButtonElement>('fetch-listed')
  const count = listed.filter((repository) => repository.error === undefined).length
  button.disabled = !fetching && count === 0
  button.classList.toggle('running', fetching)
  button.textContent = fetching ? 'Cancel' : 'Fetch'
  const repositories = count === 1 ? 'repository' : 'repositories'
  button.title = fetching ? 'Stop the fetches running, and start no other one' : `Fetch the ${count} ${repositories} listed, the first ones one at a time until one is fetched, then four at a time`
}

element('fetch-listed').addEventListener('click', () => void (fetching ? cancelFetch() : fetchListed()))

function syncButton(repository: Repository, action: Sync): HTMLButtonElement {
  const busy = running?.key === keyOf(repository.system, repository.path) && running.action === action
  const text = action === 'pull' ? 'Pull' : 'Push'
  const button = node('button', text, `action small sync${busy ? ' running' : ''}`) as HTMLButtonElement
  button.type = 'button'
  button.disabled = running !== undefined
  const target = repository.upstream ?? 'its remote'
  button.title = action === 'pull' ? `Pull ${repository.branch} from ${target}` : `Push ${repository.branch} to ${target}`
  button.setAttribute('aria-label', `${text} ${repository.name}`)
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    void runSync(repository, action)
  })
  return button
}

// renders the latest IstarCI status cell, dimmed when it targets a commit other than HEAD
function checkCell(repository: Repository): HTMLElement {
  const cell = node('td', '', 'ci')
  const check = latest.get(keyOf(repository.system, repository.path))
  if (!check) return cell
  const { mark, tone, text } = checkOf(check)
  const current = repository.head !== undefined && check.sha.startsWith(repository.head)
  const link = node('a', '', `check-link ${current ? tone : 'quiet'}`) as HTMLAnchorElement
  link.href = check.url
  link.target = '_blank'
  link.rel = 'noopener'
  const branch = check.branch ? ` on ${check.branch}` : ''
  link.title = `${text}, for ${check.sha.slice(0, 7)}${branch}${current ? '' : ', not the commit checked out'}`
  link.setAttribute('aria-label', link.title)
  link.append(node('span', mark, 'check'))
  cell.append(link)
  return cell
}

export function badges(list: Badge[], tag = 'td'): HTMLElement {
  const cell = node(tag)
  for (const badge of list) {
    const created = node('span', badge.text, `badge ${badge.tone}`)
    created.title = badge.title
    cell.append(created)
  }
  return cell
}

// returns the last loaded repository state so Inventory can render without waiting
export const listState = (): State | undefined => state

// reads repository state for another page without redrawing the list view
export async function readState(): Promise<State> {
  state = await get<State>('state')
  return state
}

// returns the list hash URL preserving active filters for the repository back link
export function listAddress(): string {
  return address(addressValues())
}

function addressValues(): Record<string, string | undefined> {
  if (wanted.size === 0) return {}
  return { system: state && chosenSystem(systems(state)), technology: [...wanted].join(',') }
}

// renders technology filter chips where pressing several chips intersects their repositories
function renderTechnologies(repositories: Repository[]): void {
  const found = new Set(repositories.flatMap((repository) => repository.technologies ?? []))
  wanted = new Set([...wanted].filter((id) => found.has(id)))
  const chips = TECHNOLOGIES.filter(({ id }) => found.has(id)).map(({ id, name }) => {
    const chip = node('button', name, 'chip quiet') as HTMLButtonElement
    chip.type = 'button'
    chip.setAttribute('aria-pressed', String(wanted.has(id)))
    chip.addEventListener('click', () => {
      if (!wanted.delete(id)) wanted.add(id)
      render()
    })
    return chip
  })
  element('technologies').replaceChildren(...chips)
  element('technologies').hidden = chips.length === 0
}

function row(repository: Repository, now: number, withChecks: boolean): HTMLElement {
  const line = node('tr', '', tone(repository))
  const name = node('td', '', 'repository')
  const link = node('a', repository.name, 'name') as HTMLAnchorElement
  link.href = address({ system: repository.system, path: repository.path })
  name.append(link, node('div', repository.path, 'path'))
  line.append(name)
  // opens the repository on row click while keeping the anchor for keyboard navigation and new tabs
  line.addEventListener('click', (event) => {
    if (event.target !== link && !(event.target as HTMLElement).closest('.ci, .sync') && !getSelection()?.toString()) location.hash = link.hash
  })
  if (repository.error !== undefined) {
    const error = node('td', repository.error, 'error')
    error.setAttribute('colspan', String(columns(withChecks).length - 1))
    line.append(error)
    return line
  }
  const branch = node('td')
  if (repository.branch) branch.append(node('span', repository.branch, 'branch'))
  else if (repository.head) branch.append(node('span', `detached at ${repository.head}`, 'branch detached'))
  const commit = node('td', '', 'commit')
  if (repository.commit) commit.append(node('div', repository.commit.subject, 'subject'), node('div', ago(repository.commit.date, now), 'age'))
  else commit.append(node('span', 'no commit yet', 'age'))
  const remote = node('td', '', 'remote')
  remote.append(forgeIcon(repository.remote))
  const upstream = badges(sync(repository))
  upstream.classList.add('upstream')
  upstream.append(...syncActions(repository).map((action) => syncButton(repository, action)))
  line.append(remote, branch, upstream, badges(changes(repository)), commit)
  if (withChecks) line.append(checkCell(repository))
  line.append(node('td', repository.fetchedAt ? ago(repository.fetchedAt, now) : 'never', 'age'))
  return line
}

// shows the IstarCI column only when at least one listed repository has a check
function columns(withChecks: boolean): string[] {
  return ['Repository', 'Remote', 'Branch', 'Upstream', 'Working tree', 'Last commit', ...(withChecks ? ['IstarCI'] : []), 'Fetched']
}

const hasCheck = (repository: Repository): boolean => latest.has(keyOf(repository.system, repository.path))

function systems(current: State): string[] {
  return [...new Set(current.repositories.map((repository) => repository.system))]
}

function renderTabs(current: State, shown: string | undefined): void {
  const tabs = systems(current).map((system) => {
    const repositories = current.repositories.filter((repository) => repository.system === system)
    return { system, count: repositories.length, todo: repositories.filter(needsAttention).length }
  })
  element('tabs').replaceChildren(...systemTabs(tabs, shown, render))
}

function render(): void {
  if (!state) return
  const filter = element<HTMLInputElement>('filter').value
  const attention = element<HTMLInputElement>('attention').checked
  const now = Date.now()
  const shown = chosenSystem(systems(state))
  renderTabs(state, shown)
  element('warnings').replaceChildren(...state.warnings.map((warning) => node('li', warning)))
  const ofSystem = state.repositories.filter((repository) => repository.system === shown)
  element('summary').textContent = summary(ofSystem)
  renderTechnologies(ofSystem)
  // avoids overwriting the URL if the user left the list before this read finished
  if (!route().has('page') && !route().has('path')) keepAddress(addressValues())
  const content = element('content')
  if (state.repositories.length === 0) {
    listed = []
    renderFetch()
    content.replaceChildren(node('p', 'No repository found. The repos list of each system, in the configuration, names the folders chade looks into.', 'empty'))
    return
  }
  listed = ofSystem.filter((repository) => matches(repository, filter) && (!attention || needsAttention(repository)) && [...wanted].every((id) => repository.technologies?.includes(id)))
  renderFetch()
  if (listed.length === 0) {
    content.replaceChildren(node('p', 'No repository matches.', 'empty'))
    return
  }
  const table = node('table')
  const header = node('thead')
  const head = node('tr')
  const withChecks = listed.some(hasCheck)
  for (const title of columns(withChecks)) head.append(node('th', title))
  header.append(head)
  const body = node('tbody')
  for (const repository of listed) body.append(row(repository, now, withChecks))
  table.append(header, body)
  content.replaceChildren(table)
}

for (const id of ['filter', 'attention']) element(id).addEventListener('input', render)

// renders the Repositories page with one tab per system
export const list = {
  section: element('list'),
  title: (): string => 'Repositories',
  loaded: (): boolean => state !== undefined,
  clear: (): void => {
    state = undefined
  },
  // renders cached repositories immediately and refreshes because a recently visited repository may have changed
  async show(params: URLSearchParams): Promise<{ machine: string; version: string; scannedAt: string } | void> {
    // synchronizes technology filters strictly from the URL fragment
    wanted = new Set(params.get('technology')?.split(',').filter(Boolean))
    const system = params.get('system')
    if (system) chooseSystem(system)
    if (!state) return this.reload()
    render()
  },
  async reload(): Promise<{ machine: string; version: string; scannedAt: string }> {
    const read = await readState()
    render()
    void get<{ checks: { system: string; path: string; check: RepositoryCheck }[] }>('latest-checks')
      .then(({ checks }) => {
        latest = new Map(checks.map(({ system, path, check }) => [keyOf(system, path), check]))
        render()
      })
      // ignores IstarCI read failures so the repository list stays intact
      .catch(() => undefined)
    return read
  },
}
