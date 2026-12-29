import type { Branch, Check, Commit, Detail, Diff, FileChange, FilePatch, LastCommit, Tag } from '@chade/daemon'
import { aboutSection, readAbout } from './about.js'
import { address, get, post } from './api.js'
import { copyHash, element, node, svg } from './dom.js'
import { counts, diffLines, fileHead, fileItems, label, pictureViews, resizable, resizableSide, statusOf } from './files.js'
import { ago, changes, checkOf, sync } from './format.js'
import { layout, type GraphRow } from './graph.js'
import { badges, list, listAddress } from './list.js'
import { CHANGED_EVENT, notify, reason, refused, RUNNING } from './notice.js'

type Loaded = Detail & { machine: string; version: string; scannedAt: string }

// identifies what the changes panel shows: the working tree or a commit hash
const WORKING_TREE = 'working-tree'
const PAGE = 300
const LANE = 14
const ROW = 28
const LANES_SHOWN = 12
let detail: Loaded | undefined
let key = ''
let limit = PAGE
let target: string | undefined
// tracks the file currently displayed in place of history and its commit or working-tree source
let shownFile: { path: string; from: string } | undefined
// tracks the key of the file patch already rendered or in flight
let renderedFile: string | undefined
// caches immutable commit file lists so each commit is fetched once
const diffs = new Map<string, Diff>()
const rows = new Map<string, HTMLElement>()
// maps commit hashes to IstarCI checks loaded asynchronously after history renders
let checks: Record<string, Check> = {}
// holds branches excluded from the graph, persisted per repository in localStorage
let hidden = new Set<string>()
const HIDDEN_KEY = 'chade-hidden'

function readHidden(): Set<string> {
  try {
    const all = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}') as Record<string, string[]>
    return new Set(Array.isArray(all[key]) ? all[key] : [])
  } catch {
    return new Set()
  }
}

function saveHidden(): void {
  try {
    const all = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}') as Record<string, string[]>
    if (hidden.size > 0) all[key] = [...hidden]
    else delete all[key]
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(all))
  } catch {
    // ignores storage errors and keeps hidden branches in memory for this visit
  }
}

// toggles a branch's visibility and reloads history without its exclusive commits
function toggleHidden(name: string, button: HTMLElement): void {
  if (hidden.has(name)) hidden.delete(name)
  else hidden.add(name)
  saveHidden()
  button.classList.add('running')
  void repository
    .reload()
    .catch(() => undefined)
    .finally(() => button.classList.remove('running'))
}

// serializes repository actions because git mutates one thing at a time per repository
let acting = false

function setBusy(busy: boolean): void {
  acting = busy
  repository.section.classList.toggle('busy', busy)
  for (const button of repository.section.querySelectorAll<HTMLButtonElement>('.action')) button.disabled = busy || button.dataset.off === 'true'
}

// sends one mutating repository action and reloads the repository while showing progress on the button and notice
async function act(request: Record<string, unknown>, done: string, button?: HTMLElement): Promise<boolean> {
  if (!detail || acting) return false
  const { system, path } = detail.repository
  const action = String(request.action)
  setBusy(true)
  button?.classList.add('running')
  notify(RUNNING[action] ?? 'Working…', '', 'running')
  let succeeded = false
  try {
    const { output } = await post<{ output: string }>('action', { system, path, ...request })
    succeeded = true
    acting = false
    await repository.reload().catch(() => undefined)
    notify(done, output, 'done')
  } catch (error) {
    acting = false
    await repository.reload().catch(() => undefined)
    notify(refused(action), reason(error), 'failed')
  }
  button?.classList.remove('running')
  setBusy(false)
  // invalidates the cached repository list so navigating back fetches updated status
  list.clear()
  return succeeded
}

function actionButton(text: string, title: string, run: (button: HTMLButtonElement) => void, className = 'action small'): HTMLButtonElement {
  const button = node('button', text, className) as HTMLButtonElement
  button.type = 'button'
  button.title = title
  button.disabled = acting
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    run(button)
  })
  return button
}

// preserves the draft commit message while repository refreshes re-render around it
const message = node('textarea') as HTMLTextAreaElement
message.id = 'commit-message'
message.placeholder = 'Commit message'
message.rows = 3
message.setAttribute('aria-label', 'Commit message')
const commitButton = node('button', 'Commit', 'action') as HTMLButtonElement
commitButton.type = 'button'
// configures the amend toggle, which updates the last commit with staged changes and its message
const amend = node('input') as HTMLInputElement
amend.type = 'checkbox'
amend.id = 'amend'
const amendLabel = node('label', '', 'amend')
amendLabel.append(amend, ' Amend the last commit')
const commitActions = node('div', '', 'commit-actions')
commitActions.append(amendLabel, commitButton)
const commitForm = node('div', '', 'commit-form')
commitForm.append(message, commitActions)
let stagedCount = 0
let last: LastCommit | undefined

function amendTitle(): string {
  if (!last) return 'There is no commit to amend yet'
  return last.pushed ? 'The last commit is already pushed, so it is not amended' : 'Put what is staged into the last commit, and change its message'
}

// explains what the Commit button will do or why it is disabled
function commitTitle(empty: boolean): string {
  const staged = `${stagedCount} staged file${stagedCount === 1 ? '' : 's'}`
  if (amend.checked) {
    if (empty) return 'Write a message to amend'
    return stagedCount === 0 ? 'Change the message of the last commit' : `Put ${staged} into the last commit`
  }
  if (stagedCount === 0) return 'Stage a file to commit it'
  return empty ? 'Write a message to commit' : `Commit ${staged}`
}

function updateCommit(): void {
  // clears Amend when the last commit was pushed from another terminal
  if (!last || last.pushed) amend.checked = false
  amend.disabled = !last || last.pushed
  amendLabel.title = amendTitle()
  const empty = message.value.trim() === ''
  const off = empty || (!amend.checked && stagedCount === 0)
  commitButton.textContent = amend.checked ? 'Amend' : 'Commit'
  commitButton.dataset.off = String(off)
  commitButton.disabled = off || acting
  commitButton.title = commitTitle(empty)
}

message.addEventListener('input', updateCommit)
amend.addEventListener('change', () => {
  if (amend.checked && last && message.value.trim() === '') message.value = last.message
  // clears the prefilled previous commit message when unchecking Amend untouched
  if (!amend.checked && message.value === last?.message) message.value = ''
  updateCommit()
})
commitButton.addEventListener('click', () => {
  const action = amend.checked ? 'amend' : 'commit'
  void act({ action, message: message.value }, action === 'amend' ? 'Amended' : 'Committed', commitButton).then((succeeded) => {
    if (succeeded) {
      message.value = ''
      amend.checked = false
    }
    updateCommit()
  })
})

function graphCell(row: GraphRow, width: number, merge: boolean): SVGElement {
  const x = (lane: number) => lane * LANE + LANE / 2 + 2
  const middle = ROW / 2
  const drawing = svg('svg', { width, height: ROW, class: 'graph', 'aria-hidden': 'true' })
  const line = (lane: number, path: string) => drawing.append(svg('path', { d: path, class: `lane lane-${lane % 8}` }))
  for (const lane of row.through) line(lane, `M ${x(lane)} 0 V ${ROW}`)
  for (const [from, to] of row.moved) line(to, `M ${x(from)} 0 C ${x(from)} ${ROW}, ${x(to)} 0, ${x(to)} ${ROW}`)
  for (const lane of row.into) {
    line(lane, lane === row.column ? `M ${x(lane)} 0 V ${middle}` : `M ${x(lane)} 0 C ${x(lane)} ${middle}, ${x(row.column)} 0, ${x(row.column)} ${middle}`)
  }
  for (const lane of row.out) {
    line(lane, lane === row.column ? `M ${x(lane)} ${middle} V ${ROW}` : `M ${x(row.column)} ${middle} C ${x(row.column)} ${ROW}, ${x(lane)} ${middle}, ${x(lane)} ${ROW}`)
  }
  drawing.append(svg('circle', { cx: x(row.column), cy: middle, r: merge ? 3 : 4, class: `dot lane-${row.column % 8}${merge ? ' merge' : ''}` }))
  return drawing
}

function refBadges(commit: Commit, branches: Branch[]): HTMLElement[] {
  return commit.refs
    .filter((ref) => !ref.endsWith('/HEAD'))
    .map((ref) => {
      if (ref.startsWith('tag: ')) return node('span', ref.slice('tag: '.length), 'ref tag')
      if (ref.startsWith('HEAD -> ')) return node('span', ref.slice('HEAD -> '.length), 'ref head')
      if (ref === 'HEAD') return node('span', 'HEAD', 'ref head')
      return node('span', ref, branches.some((branch) => branch.remote && branch.name === ref) ? 'ref remote' : 'ref local')
    })
}

// paints the IstarCI status mark on a history row, leaving unknown commits blank
function paintMark(mark: HTMLElement, hash: string): void {
  const check = checks[hash]
  if (!check) {
    mark.textContent = ''
    mark.className = 'check'
    mark.removeAttribute('title')
    return
  }
  const { mark: symbol, tone, text } = checkOf(check)
  mark.textContent = symbol
  mark.className = `check ${tone}`
  mark.title = text
}

// paints the IstarCI link in commit details when a check exists for the commit
function paintFact(fact: HTMLElement, hash: string): void {
  const check = checks[hash]
  fact.replaceChildren()
  fact.hidden = !check
  if (!check) return
  const { mark, tone, text } = checkOf(check)
  const link = node('a', '', `check-link ${tone}`) as HTMLAnchorElement
  link.href = check.url
  link.target = '_blank'
  link.rel = 'noopener'
  link.append(node('span', mark, 'check'), node('span', text))
  fact.append(link)
}

function paintChecks(): void {
  for (const [hash, line] of rows) {
    const mark = line.querySelector<HTMLElement>('.check')
    if (mark) paintMark(mark, hash)
  }
  const fact = element('detail').querySelector<HTMLElement>('.check-fact')
  if (fact?.dataset.hash) paintFact(fact, fact.dataset.hash)
}

async function loadChecks(system: string, path: string): Promise<void> {
  const answer = await get<{ checks: Record<string, Check> }>('checks', { system, path }).catch(() => undefined)
  // drops responses for a repository left meanwhile and keeps previous marks on failure
  if (!answer || `${system}\n${path}` !== key) return
  checks = answer.checks
  paintChecks()
}

// tracks a branch or tag target commit to scroll into view after history renders
let reveal: string | undefined
// caps history paging when searching for an older branch or tag target to match the server limit
const MAX_REVEAL = 5000

function choose(chosen: string, scroll = false): void {
  if (!detail) return
  reveal = scroll ? chosen : undefined
  const hash = address({ system: detail.repository.system, path: detail.repository.path, commit: chosen })
  // re-scrolls to the commit when re-selected after scrolling away without changing the URL hash
  if (location.hash === hash) revealTarget(detail)
  else location.hash = hash
}

// loads older commits until the target commit appears in history, still showing it in changes if unreachable
function revealTarget(current: Loaded): void {
  if (reveal === undefined) return
  if (reveal !== target) {
    reveal = undefined
    return
  }
  const line = rows.get(reveal)
  if (line) {
    reveal = undefined
    line.scrollIntoView({ block: 'center' })
    line.focus({ preventScroll: true })
    return
  }
  if (!current.more || limit >= MAX_REVEAL) {
    reveal = undefined
    return
  }
  limit = Math.min(limit * 2, MAX_REVEAL)
  void repository.reload().catch(() => (reveal = undefined))
}

function renderHistory(current: Loaded): void {
  const history = element('history')
  rows.clear()
  const created: HTMLElement[] = []
  const graph = layout(current.commits)
  const width = Math.min(Math.max(1, ...graph.map((row) => row.width)), LANES_SHOWN) * LANE + 6
  if (current.changes.length > 0) {
    // renders the working tree as a synthetic top row connected to HEAD when HEAD follows immediately
    const working = node('button', '', 'commit-row working-tree')
    const onHead = current.commits[0]?.refs.some((ref) => ref === 'HEAD' || ref.startsWith('HEAD -> ')) ?? false
    const drawing = svg('svg', { width, height: ROW, class: 'graph', 'aria-hidden': 'true' })
    const x = (onHead ? graph[0].column : 0) * LANE + LANE / 2 + 2
    if (onHead) drawing.append(svg('path', { d: `M ${x} ${ROW / 2} V ${ROW}`, class: 'lane pending' }))
    drawing.append(svg('circle', { cx: x, cy: ROW / 2, r: 4, class: 'dot pending' }))
    const files = `${current.changes.length} file${current.changes.length === 1 ? '' : 's'}`
    working.append(drawing, node('span', 'Uncommitted changes', 'subject'), node('span', '', 'author'), node('span', '', 'short-hash'), node('span', files, 'age'))
    working.addEventListener('click', () => choose(WORKING_TREE))
    rows.set(WORKING_TREE, working)
    created.push(working)
  }
  const now = Date.now()
  current.commits.forEach((commit, index) => {
    const line = node('button', '', 'commit-row')
    const text = node('span', '', 'subject')
    text.append(...refBadges(commit, current.branches), commit.subject)
    const mark = node('span', '', 'check')
    paintMark(mark, commit.hash)
    line.append(graphCell(graph[index], width, commit.parents.length > 1), text, mark, node('span', commit.author, 'author'), node('span', commit.hash.slice(0, 7), 'short-hash'), node('span', ago(commit.date, now), 'age'))
    line.title = commit.subject
    line.addEventListener('click', () => choose(commit.hash))
    rows.set(commit.hash, line)
    created.push(line)
  })
  if (current.commits.length === 0 && current.repository.error === undefined) created.push(node('p', 'No commit yet.', 'empty'))
  if (current.repository.error !== undefined) created.push(node('p', current.repository.error, 'error'))
  if (current.more) {
    const more = node('button', `Show ${PAGE} older commits`, 'more')
    more.addEventListener('click', () => {
      limit += PAGE
      more.setAttribute('disabled', '')
      void repository.reload().catch(() => more.removeAttribute('disabled'))
    })
    created.push(more)
  }
  history.replaceChildren(...created)
}

function renderBranches(current: Loaded): void {
  const group = (title: string, branches: Branch[]): HTMLElement[] => {
    if (branches.length === 0) return []
    const items = branches.map((branch) => {
      // keeps the checked-out branch visible because HEAD always holds its commits in history
      const isHidden = !branch.head && hidden.has(branch.name)
      const item = node('button', '', `branch-item${branch.head ? ' head' : ''}${isHidden ? ' hidden-branch' : ''}`)
      item.append(node('span', branch.name, 'branch-name'))
      if (isHidden) item.append(node('span', 'hidden', 'track muted'))
      if (branch.gone) item.append(node('span', 'gone', 'track warn'))
      if (branch.ahead) item.append(node('span', `↑${branch.ahead}`, 'track info'))
      if (branch.behind) item.append(node('span', `↓${branch.behind}`, 'track warn'))
      item.title = branch.upstream ? `${branch.name}, tracking ${branch.upstream}` : branch.name
      // skips scrolling history for hidden branches whose commits are excluded from the graph
      item.addEventListener('click', () => choose(branch.commit, !isHidden))
      if (branch.head) return item
      // pairs the selectable branch name with its inline action buttons
      const line = node('div', '', 'branch-line')
      const { name } = branch
      // uses compact symbols like + and - so branch names keep room in the narrow sidebar, with tooltips explaining each action
      const add = (text: string, label: string, title: string, run: (button: HTMLButtonElement) => void): void => {
        const button = actionButton(text, title, run)
        button.setAttribute('aria-label', label)
        line.append(button)
      }
      line.append(item)
      if (isHidden) add('◉', `Show ${name}`, `Show ${name}: its commits come back in the history`, (button) => toggleHidden(name, button))
      else add('⊘', `Hide ${name}`, `Hide ${name}: the history leaves out the commits no other branch or tag reaches`, (button) => toggleHidden(name, button))
      add('⇄', `Check out ${name}`, `Check out ${name}`, (button) => void act({ action: 'checkout', branch: name }, `Checked out ${name}`, button))
      if (branch.remote) return line
      if (branch.upstream && !branch.gone) {
        const title = `Pull ${name}: move it to ${branch.upstream}, when that is a fast forward, without checking it out`
        add('↓', `Pull ${name}`, title, (button) => void act({ action: 'pull', branch: name }, `Pulled ${name}`, button))
      }
      add('✕', `Delete ${name}`, `Delete ${name}, after a question that says what is lost`, (button) => void askDelete(name, button))
      return line
    })
    return [node('h3', title), ...items]
  }
  element('branches').replaceChildren(
    ...group(
      'Local',
      current.branches.filter((branch) => !branch.remote),
    ),
    ...group(
      'Remote',
      current.branches.filter((branch) => branch.remote),
    ),
    ...tagGroup(current.tags),
    aboutSection(current.repository),
  )
}

const TAGS_OPEN_KEY = 'chade-tags-open'
const TAGS_SHOWN = 20
// starts the tag section collapsed and shows only the newest tags first because repositories can have hundreds
let allTags = false

function tagsOpen(): boolean {
  try {
    return localStorage.getItem(TAGS_OPEN_KEY) === 'true'
  } catch {
    return false
  }
}

// renders tags newest first under a collapsible heading that remembers open state
function tagGroup(tags: Tag[]): HTMLElement[] {
  if (tags.length === 0) return []
  const open = tagsOpen()
  const toggle = node('button', `Tags (${tags.length})`, `group-toggle${open ? ' open' : ''}`)
  toggle.setAttribute('aria-expanded', String(open))
  toggle.addEventListener('click', () => {
    try {
      localStorage.setItem(TAGS_OPEN_KEY, String(!open))
    } catch {
      // ignores storage errors when persisting whether the tag list is expanded
    }
    if (detail) renderBranches(detail)
  })
  const heading = node('h3')
  heading.append(toggle)
  if (!open) return [heading]
  const shown = allTags ? tags : tags.slice(0, TAGS_SHOWN)
  const items: HTMLElement[] = shown.map((tag) => {
    const item = node('button', '', 'tag-item')
    item.append(node('span', tag.name, 'branch-name'))
    item.title = `${tag.name}, at ${tag.commit.slice(0, 10)}`
    item.addEventListener('click', () => choose(tag.commit, true))
    return item
  })
  if (shown.length < tags.length) {
    const more = node('button', `Show all ${tags.length} tags`, 'more')
    more.addEventListener('click', () => {
      allTags = true
      if (detail) renderBranches(detail)
    })
    items.push(more)
  }
  return [heading, ...items]
}

// opens a file's diff from a commit or working-tree section in place of history
function open(from: string, path: string | undefined): void {
  if (!detail) return
  const group = from === 'staged' || from === 'unstaged' || from === 'untracked' ? from : undefined
  location.hash = address({ system: detail.repository.system, path: detail.repository.path, commit: group ? WORKING_TREE : from, group, file: path })
}

// configures per-file stage or unstage buttons in the working-tree panel
interface FileAction {
  text: string
  title: string
  action: 'stage' | 'unstage'
}

// renders the changed file list where each file opens its patch in place of history
function fileIndex(diff: Diff, from: string, change?: FileAction): HTMLElement[] {
  return fileItems(`${key}\n${from}`, diff.files, (file) => {
    const entry = node('button', '', 'file-link')
    entry.append(statusOf(file.status), node('span', label(file), 'file-path'), ...counts(file))
    entry.classList.toggle('selected', shownFile?.path === file.path && shownFile.from === from)
    entry.addEventListener('click', () => open(from, file.path))
    const item = node('li')
    item.append(entry)
    if (change) {
      const done = change.action === 'stage' ? `Staged ${file.path}` : `Unstaged ${file.path}`
      const button = actionButton(change.text, `${change.title} ${file.path}`, (pressed) => void act({ action: change.action, files: [file.path] }, done, pressed))
      button.setAttribute('aria-label', `${change.title} ${file.path}`)
      item.append(button)
    }
    return item
  })
}

function fileList(title: string, files: FileChange[], letter: string): HTMLElement[] {
  if (files.length === 0) return []
  const list = node('ul', '', 'files')
  for (const file of files) {
    const item = node('li')
    item.append(node('span', letter, 'status'), node('span', label(file), 'file-path'))
    list.append(item)
  }
  return [node('h3', `${title} (${files.length})`), list]
}

async function filesOf(current: Loaded, of: string): Promise<Diff> {
  const cached = diffs.get(of)
  if (cached) return cached
  const diff = await get<Diff>('diff', { system: current.repository.system, path: current.repository.path, target: of })
  // caches only commit diffs because working-tree groups change on every refresh
  if (diff.commit) diffs.set(of, diff)
  return diff
}

// classifies working-tree files into staged, unstaged (including conflicts) and untracked groups
const inStaged = (file: FileChange): boolean => file.staged !== ' ' && file.staged !== 'U'
const inConflict = (file: FileChange): boolean => file.staged === 'U' || file.unstaged === 'U'
const inUnstaged = (file: FileChange): boolean => file.unstaged !== ' ' && file.unstaged !== '?' && file.unstaged !== 'U' && file.staged !== 'U'
const inUntracked = (file: FileChange): boolean => file.unstaged === '?'
const GROUPS: [string, (file: FileChange) => boolean][] = [
  ['unstaged', (file) => inUnstaged(file) || inConflict(file)],
  ['staged', inStaged],
  ['untracked', inUntracked],
]

// locates a working-tree file's current group after staging, unstaging, committing or reverting
function groupOf(current: Loaded, path: string, from: string): string | undefined {
  const change = current.changes.find((file) => file.path === path)
  if (!change) return undefined
  return GROUPS.find(([name, holds]) => name === from && holds(change))?.[0] ?? GROUPS.find(([, holds]) => holds(change))?.[0]
}

const fileId = (): string | undefined => shownFile && `${key}\n${shownFile.from}\n${shownFile.path}`

// loads and renders the selected file's patch in place of history until closed
async function renderFile(current: Loaded): Promise<void> {
  const view = element('diff')
  const shown = shownFile
  const id = fileId()
  element('history').hidden = shown !== undefined
  view.hidden = shown === undefined
  if (!shown) {
    renderedFile = undefined
    return view.replaceChildren()
  }
  // follows a working-tree file to its new group or closes the viewer when no change remains
  if (!/^[0-9a-f]{40}$/.test(shown.from)) {
    const group = groupOf(current, shown.path, shown.from)
    if (group !== shown.from) return location.replace(address({ system: current.repository.system, path: current.repository.path, commit: WORKING_TREE, group, file: group && shown.path }))
  }
  const same = renderedFile === id
  // skips re-rendering an already open commit file patch to preserve expanded lines and scroll position
  if (same && /^[0-9a-f]{40}$/.test(shown.from)) return
  renderedFile = id
  const close = (): void => open(shown.from, undefined)
  const head = (): HTMLElement => fileHead(close, node('span', shown.path, 'file-path'))
  if (!same) view.replaceChildren(head(), node('p', 'Reading the changes…', 'empty'))
  try {
    const { system, path } = current.repository
    const answer = await get<FilePatch>('diff', { system, path, target: shown.from, file: shown.path })
    const pictures = await pictureViews(answer)
    // drops stale responses if the user switched files before the patch arrived
    if (id !== fileId()) return
    const { file } = answer
    const scrolled = same ? view.scrollTop : 0
    view.replaceChildren(fileHead(close, statusOf(file.status), node('span', label(file), 'file-path'), ...counts(file)), ...pictures, ...diffLines(answer))
    // restores scroll position after refreshing an open working-tree file patch
    view.scrollTop = scrolled
  } catch (error) {
    if (id !== fileId()) return
    renderedFile = undefined
    view.replaceChildren(head(), node('p', error instanceof Error ? error.message : String(error), 'error'))
  }
}

async function workingTreeBlocks(current: Loaded): Promise<HTMLElement[]> {
  const created: HTMLElement[] = []
  const staged = current.changes.filter(inStaged)
  const conflicts = current.changes.filter(inConflict)
  const unstaged = current.changes.filter(inUnstaged)
  const untracked = current.changes.filter(inUntracked)
  created.push(node('h2', 'Uncommitted changes'))
  if (current.changes.length === 0) created.push(node('p', 'The working tree is clean.', 'empty'))
  created.push(...fileList('In conflict', conflicts, 'U'))
  // renders a working-tree group header beside its bulk stage or unstage button
  const title = (text: string, button?: HTMLButtonElement): HTMLElement => {
    const heading = node('h3', text, 'with-action')
    if (button) heading.append(button)
    return heading
  }
  const paths = (files: FileChange[]): string[] => files.map((file) => file.path)
  const stage: FileAction = { text: '+', title: 'Stage', action: 'stage' }
  stagedCount = staged.length
  last = current.last
  updateCommit()
  created.push(commitForm)
  if (staged.length > 0) {
    const all = actionButton('Unstage all', 'Take every file out of the index', (button) => void act({ action: 'unstage' }, 'Unstaged every file', button))
    created.push(title(`Staged (${staged.length})`, all), ...fileIndex(await filesOf(current, 'staged'), 'staged', { text: '−', title: 'Unstage', action: 'unstage' }))
  }
  if (unstaged.length + conflicts.length > 0) {
    const all = unstaged.length > 0 ? actionButton('Stage all', 'Stage every changed file', (button) => void act({ action: 'stage', files: paths(unstaged) }, 'Staged the changed files', button)) : undefined
    // distinguishes the two Stage all buttons by accessible label for unstaged versus untracked files
    all?.setAttribute('aria-label', 'Stage all changed files')
    created.push(title(`Not staged (${unstaged.length + conflicts.length})`, all), ...fileIndex(await filesOf(current, 'unstaged'), 'unstaged', stage))
  }
  if (untracked.length > 0) {
    const all = actionButton('Stage all', 'Stage every file not tracked', (button) => void act({ action: 'stage', files: paths(untracked) }, 'Staged the new files', button))
    all.setAttribute('aria-label', 'Stage all new files')
    created.push(title(`Untracked (${untracked.length})`, all), ...fileIndex(await filesOf(current, 'untracked'), 'untracked', stage))
  }
  return created
}

async function commitBlocks(current: Loaded, shown: string): Promise<HTMLElement[]> {
  const created: HTMLElement[] = []
  const diff = await filesOf(current, shown)
  const [subject, ...body] = (diff.commit?.message ?? '').split('\n')
  created.push(node('h2', subject))
  if (body.join('\n').trim()) created.push(node('pre', body.join('\n').trim(), 'body'))
  const facts = node('p', '', 'facts')
  const hash = copyHash(shown)
  facts.append(hash, node('span', diff.commit?.author ?? ''), node('span', diff.commit ? new Date(diff.commit.date).toLocaleString() : ''))
  created.push(facts)
  const fact = node('p', '', 'check-fact')
  fact.dataset.hash = shown
  paintFact(fact, shown)
  created.push(fact)
  if (diff.files.length === 0) created.push(node('p', 'This commit changes no file.', 'empty'))
  else created.push(node('h3', 'Files'), ...fileIndex(diff, shown))
  return created
}

async function renderDetail(current: Loaded): Promise<void> {
  const panel = element('detail')
  for (const [name, line] of rows) line.classList.toggle('selected', name === target)
  void renderFile(current)
  revealTarget(current)
  if (!target) {
    panel.replaceChildren(node('p', 'Choose a commit to see what it changed.', 'empty'))
    return
  }
  const shown = target
  try {
    const created = shown === WORKING_TREE ? await workingTreeBlocks(current) : await commitBlocks(current, shown)
    // drops stale responses if the user selected another commit meanwhile
    if (shown !== target) return
    // preserves focus and caret position in the commit message textarea across panel re-renders
    const writing = document.activeElement === message ? [message.selectionStart, message.selectionEnd] : undefined
    // saves scroll position because moving the commit form into a rebuilt container resets scrollTop
    const scrolled = panel.scrollTop
    panel.replaceChildren(...created)
    panel.scrollTop = scrolled
    if (writing && message.isConnected) {
      message.focus({ preventScroll: true })
      message.setSelectionRange(writing[0], writing[1])
    }
  } catch (error) {
    if (shown === target) panel.replaceChildren(node('p', error instanceof Error ? error.message : String(error), 'error'))
  }
}

// links to the remote's web page only for http/https URLs so links never navigate to local paths
function showWeb(web: string | undefined): void {
  const link = element<HTMLAnchorElement>('repository-web')
  const url = web ? new URL(web) : undefined
  link.hidden = !url || (url.protocol !== 'https:' && url.protocol !== 'http:')
  if (!url || link.hidden) return link.removeAttribute('href')
  link.href = url.href
  link.textContent = `${url.host} ↗`
  link.title = `Open ${url.href}`
}

function render(current: Loaded): void {
  element('repository-name').textContent = current.repository.name
  element('repository-path').textContent = current.repository.path
  showWeb(current.web)
  const state = element('repository-state')
  state.replaceChildren()
  if (current.repository.branch) state.append(node('span', current.repository.branch, 'branch'))
  else if (current.repository.head) state.append(node('span', `detached at ${current.repository.head}`, 'branch detached'))
  if (current.repository.error === undefined) state.append(...badges([...sync(current.repository), ...changes(current.repository)], 'span').children)
  renderBranches(current)
  renderHistory(current)
  void renderDetail(current)
}

resizable('resize', 'history', 'diff')
resizableSide('resize-side', 'branches', 'history', 'diff', 'detail')

for (const button of actionButtons()) {
  const action = button.dataset.action as string
  const done: Record<string, string> = { fetch: 'Fetched', pull: 'Pulled', push: 'Pushed' }
  button.addEventListener('click', () => void act({ action }, done[action], button))
}

function actionButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('#actions [data-action]')]
}

// wires the inline new-branch form supporting Create/Enter to submit and Cancel/Escape to close
{
  const form = element<HTMLFormElement>('branch-form')
  const name = element<HTMLInputElement>('branch-name')
  const close = (): void => {
    form.hidden = true
    name.value = ''
  }
  element('new-branch').addEventListener('click', () => {
    form.hidden = false
    name.focus()
  })
  element('branch-cancel').addEventListener('click', close)
  name.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      close()
      event.stopPropagation()
    }
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const branch = name.value.trim()
    if (branch === '') return
    void act({ action: 'branch', branch }, `Created ${branch}`, form.querySelector<HTMLElement>('[type=submit]') ?? undefined).then((succeeded) => {
      if (succeeded) close()
    })
  })
}

// tracks the branch pending deletion and how many unique commits would be lost
let doomed: { name: string; lost: number } | undefined

function closeDelete(): void {
  doomed = undefined
  element('delete-form').hidden = true
}

function deleteQuestion(name: string, lost: number): string {
  if (lost === 0) return `Delete ${name}? Its commits stay, in another branch or under a tag.`
  if (lost === 1) return `Delete ${name}? 1 commit is in no other branch or tag, and is lost with it.`
  return `Delete ${name}? ${lost} commits are in no other branch or tag, and are lost with it.`
}

// requires a two-step confirmation for branch deletion after querying how many commits would be lost
async function askDelete(name: string, button: HTMLElement): Promise<void> {
  if (!detail || acting) return
  const { system, path } = detail.repository
  button.classList.add('running')
  try {
    const { lost } = await get<{ lost: number }>('branch', { system, path, name })
    // drops stale responses if the user left this repository meanwhile
    if (`${system}\n${path}` !== key) return
    doomed = { name, lost }
    const form = element('delete-form')
    form.classList.toggle('loss', lost > 0)
    element('delete-text').textContent = deleteQuestion(name, lost)
    form.hidden = false
    // focuses Cancel by default when deletion would lose commits so pressing Enter aborts safely
    element(lost > 0 ? 'delete-cancel' : 'delete-submit').focus()
  } catch (error) {
    notify('Delete did not go through', error instanceof Error ? error.message : String(error), 'failed')
  } finally {
    button.classList.remove('running')
  }
}

{
  const form = element<HTMLFormElement>('delete-form')
  element('delete-cancel').addEventListener('click', closeDelete)
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeDelete()
      event.stopPropagation()
    }
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (!doomed) return
    const { name, lost } = doomed
    // closes the inline confirmation even on refusal, because the notice explains the error and a retry re-queries lost commits
    void act({ action: 'delete', branch: name, force: lost > 0 }, `Deleted ${name}`, element('delete-submit')).then(closeDelete)
  })
}

// invalidates cached repository state when the list page pulls or pushes it
document.addEventListener(CHANGED_EVENT, (event) => {
  if ((event as CustomEvent<string>).detail === key) detail = undefined
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && shownFile && !repository.section.hidden) open(shownFile.from, undefined)
})

// renders the single-repository page with branches, commit graph and file diffs
export const repository = {
  section: element('repository'),
  // uses the final path segment as the tab title regardless of platform path separator
  title: (params: URLSearchParams): string => (params.get('path') ?? '').split(/[\\/]/).findLast(Boolean) ?? 'Repository',
  loaded: (): boolean => detail !== undefined,
  clear: (): void => {
    detail = undefined
  },
  async show(params: URLSearchParams): Promise<{ machine: string; version: string; scannedAt: string } | void> {
    element<HTMLAnchorElement>('back').href = listAddress()
    const asked = `${params.get('system')}\n${params.get('path')}`
    target = params.get('commit') ?? undefined
    const file = params.get('file')
    const from = target === WORKING_TREE ? params.get('group') : target
    shownFile = file && from ? { path: file, from } : undefined
    if (detail && asked === key) return void renderDetail(detail)
    // resets view state when switching repositories so nothing from the previous repository leaks over
    key = asked
    limit = PAGE
    detail = undefined
    diffs.clear()
    renderedFile = undefined
    checks = {}
    hidden = readHidden()
    allTags = false
    message.value = ''
    element('branch-form').hidden = true
    closeDelete()
    for (const id of ['branches', 'history', 'diff', 'detail', 'repository-state']) element(id).replaceChildren()
    element('repository-name').textContent = ''
    element('repository-path').textContent = params.get('path') ?? ''
    showWeb(undefined)
    return this.reload()
  },
  async reload(): Promise<{ machine: string; version: string; scannedAt: string }> {
    const [system, path] = key.split('\n')
    const loaded = await get<Loaded>('repository', { system, path, limit: String(limit), hide: [...hidden] })
    // drops stale responses if the user left this repository meanwhile
    if (`${system}\n${path}` !== key) return loaded
    detail = loaded
    // drops hidden branch names that no longer exist so a recreated branch of the same name stays visible
    const names = new Set(loaded.branches.map((branch) => branch.name))
    if ([...hidden].some((name) => !names.has(name))) {
      hidden = new Set([...hidden].filter((name) => names.has(name)))
      saveHidden()
    }
    render(detail)
    void loadChecks(system, path)
    void readAbout().then(() => {
      if (detail === loaded) renderBranches(loaded)
    })
    return detail
  },
}
