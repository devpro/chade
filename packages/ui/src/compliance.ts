// imports only the compliance module, because the rest of the daemon targets Node.js
import {
  overviewOf,
  repositoriesOf,
  resultsOf,
  RULES,
  type CheckState,
  type Compliance,
  type Note,
  type RepositoryResult,
  type Rule,
  type RuleCheck,
  type RuleResult,
  type Score,
} from '@chade/daemon/compliance'
import { address, get, keepAddress, route } from './api.js'
import { element, node } from './dom.js'

type View = 'rules' | 'repositories'
type Read = Compliance & { version: string; scannedAt: string }

const STATES: Record<CheckState, string> = { pass: 'Compliant', fail: 'To fix', unknown: 'Unknown' }

let read: Read | undefined
let view: View = 'rules'
// shows every system when absent, because the page is there for the whole machine
let system: string | undefined
// keeps the open rules and repositories open while the page reads again
const opened = new Set<string>()

function link(text: string, href: string, className = ''): HTMLElement {
  const created = node('a', text, className) as HTMLAnchorElement
  created.href = href
  return created
}

// leads to the page that gives the detail of the rule, on the repository when there is one, and to the repository otherwise
function detailAddress(rule: Rule, check: RuleCheck): string {
  const { repository } = check
  if (rule.page) return address({ page: rule.page.name, tab: rule.page.tab, system: check.system, repository: repository?.path })
  return address({ system: check.system, path: repository?.path })
}

function noteItem({ file, text }: Note): HTMLElement {
  const item = node('li')
  if (file !== undefined) item.append(node('span', file, 'path'))
  item.append(text)
  return item
}

function notesList(notes: Note[]): HTMLElement {
  const list = node('ul', '', 'rule-notes')
  list.append(...notes.map(noteItem))
  return list
}

// names the system beside a repository only when the page shows several
function whereOf(name: string): string[] {
  return system === undefined && systemsOf().length > 1 ? [name] : []
}

function row(name: HTMLElement, meta: string[], notes: Note[]): HTMLElement {
  const created = node('div', '', 'rule-check')
  const head = node('div')
  head.append(name)
  if (meta.length > 0) head.append(node('div', meta.join(' · '), 'place-meta'))
  created.append(head, notesList(notes))
  return created
}

// names no state on those to fix, which come first and are what the list is for
const stateOf = (check: RuleCheck): string[] => (check.state === 'fail' ? [] : [STATES[check.state]])

function checkRow(rule: Rule, check: RuleCheck): HTMLElement {
  const { repository } = check
  return row(subject(rule, check, 'name'), [...stateOf(check), ...(repository ? whereOf(check.system) : [])], check.notes)
}

function listed(title: string, items: HTMLElement[]): HTMLElement[] {
  if (items.length === 0) return []
  const line = node('p', `${title}: `, 'rule-passed')
  items.forEach((item, index) => line.append(index > 0 ? ', ' : '', item))
  return [line]
}

function barOf(passed: number, total: number): HTMLElement {
  const bar = node('span', '', 'measure-bar')
  const fill = node('span')
  fill.style.width = `${(passed / total) * 100}%`
  bar.append(fill)
  return bar
}

function share(text: string, passed: number, total: number): HTMLElement {
  const created = node('span', '', 'rule-share')
  created.append(node('span', text), barOf(passed, total))
  return created
}

function fold(key: string, title: string, text: string, facts: HTMLElement, body: HTMLElement[]): HTMLElement {
  const details = node('details', '', 'place') as HTMLDetailsElement
  const summary = node('summary')
  const main = node('span', '', 'place-main')
  main.append(node('span', title, 'rule-title'))
  if (text) main.append(node('span', text, 'place-meta'))
  summary.append(main, facts)
  const content = node('div', '', 'rule-body')
  content.append(...body)
  details.append(summary, content)
  details.open = opened.has(key)
  details.addEventListener('toggle', () => {
    if (details.open) opened.add(key)
    else opened.delete(key)
  })
  return details
}

// links a system only for a rule that has a page of its own
function subject(rule: Rule, check: RuleCheck, className = ''): HTMLElement {
  const text = check.repository?.name ?? check.system
  return check.repository || rule.page ? link(text, detailAddress(rule, check), className) : node('span', text, className)
}

function ruleFacts({ rule, checks, passed }: RuleResult): HTMLElement {
  const isSystem = rule.scope === 'system'
  const [first] = checks
  if (isSystem && checks.length === 1) return node('span', STATES[first.state], `rule-state ${first.state}`)
  const subjects = isSystem ? 'systems' : 'repositories'
  return share(`${passed} of ${checks.length} ${subjects}`, passed, checks.length)
}

function ruleRow(result: RuleResult): HTMLElement {
  const { rule, checks } = result
  // keeps a compliant check with a note among those with something to read
  const plain = checks.filter((check) => check.state === 'pass' && check.notes.length === 0)
  const body = checks.filter((check) => !plain.includes(check)).map((check) => checkRow(rule, check))
  body.push(...listed('Compliant', plain.map((check) => subject(rule, check))))
  return fold(rule.id, rule.title, rule.text, ruleFacts(result), body)
}

const ruleOf = (check: RuleCheck): Rule | undefined => RULES.find((one) => one.id === check.rule)

function repositoryRow({ system: id, path, name, checks, score }: RepositoryResult): HTMLElement {
  const left = checks.filter((check) => check.state !== 'pass')
  const body = left.flatMap((check) => {
    const rule = ruleOf(check)
    return rule ? [row(rule.page ? link(rule.title, detailAddress(rule, check), 'name') : node('span', rule.title, 'name'), stateOf(check), check.notes)] : []
  })
  const passed = checks.filter((check) => check.state === 'pass').map((check) => node('span', ruleOf(check)?.title ?? ''))
  body.push(...listed('Compliant', passed), link('Open the repository', address({ system: id, path }), 'guide'))
  return fold(`${id}\n${path}`, name, whereOf(id).join(''), share(`${score.percent}%, ${score.passed} of ${score.total} rules`, score.passed, score.total), body)
}

function scoreCard(title: string, { passed, total, percent }: Score, text: string): HTMLElement {
  const card = node('div', '', 'score')
  card.append(node('span', title, 'tile-label'), node('span', `${percent}%`, 'score-value'), barOf(passed, total), node('span', text, 'place-meta'))
  return card
}

// keeps the scores of the whole machine, whatever the system and the view chosen under them
function scoreCards(value: Compliance): HTMLElement[] {
  const { all, systems, repositories } = overviewOf(value)
  const cards = [scoreCard('Workstation', all, `${all.passed} of ${all.total} checks compliant`)]
  cards.push(...systems.map(({ system: name, score }) => scoreCard(name, score, `${score.passed} of ${score.total} rules of the system`)))
  if (repositories) cards.push(scoreCard('Repositories', repositories.score, `${repositories.compliant} of ${repositories.count} follow every rule`))
  return cards
}

function systemsOf(): string[] {
  return [...new Set([...(read?.checks ?? []), ...(read?.problems ?? [])].flatMap((one) => one.system ?? []))]
}

function systemChoice(systems: string[]): HTMLElement[] {
  if (systems.length < 2) return []
  const group = node('div', '', 'segmented')
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', 'System')
  for (const one of [undefined, ...systems]) {
    const button = node('button', one ?? 'All systems', 'segment') as HTMLButtonElement
    button.type = 'button'
    button.setAttribute('aria-pressed', String(system === one))
    button.addEventListener('click', () => {
      system = one
      render()
    })
    group.append(button)
  }
  return [group]
}

function viewTab(id: View, name: string, count: number, todo: number): HTMLElement {
  const tab = node('button', '', 'tab')
  tab.setAttribute('role', 'tab')
  tab.setAttribute('aria-selected', String(view === id))
  tab.append(node('span', name), node('span', String(count), 'count'))
  if (todo > 0) {
    const mark = node('span', String(todo), 'count todo')
    mark.title = `${todo} with something to fix`
    tab.append(mark)
  }
  tab.addEventListener('click', () => {
    view = id
    render()
  })
  return tab
}

function problemsNode(value: Compliance): HTMLElement[] {
  const problems = value.problems.filter((problem) => system === undefined || problem.system === system)
  return problems.length > 0 ? [node('h3', 'Not read'), notesList(problems.map(({ subject, reason }) => ({ file: subject, text: reason })))] : []
}

const section = (title: string, rows: HTMLElement[]): HTMLElement[] => (rows.length > 0 ? [node('h3', title), ...rows] : [])

function render(): void {
  if (!read) return
  const value = read
  const systems = systemsOf()
  if (system !== undefined && !systems.includes(system)) system = undefined
  if (route().get('page') === 'compliance') keepAddress({ page: 'compliance', view: view === 'rules' ? undefined : view, system })
  const ofSystem = resultsOf(value, system, 'system')
  const ofRepositories = resultsOf(value, system, 'repository')
  const repositories = repositoriesOf(value, system)
  const rules = [...ofSystem, ...ofRepositories]
  element('compliance-scores').replaceChildren(...(value.checks.length > 0 ? scoreCards(value) : []))
  element('compliance-tabs').replaceChildren(
    viewTab('rules', 'Rules', rules.length, rules.filter((one) => one.failed > 0).length),
    viewTab('repositories', 'Repositories', repositories.length, repositories.filter((one) => one.checks.some((check) => check.state === 'fail')).length),
  )
  element('compliance-systems').replaceChildren(...systemChoice(systems))
  const content = view === 'rules' ? [...section('Systems', ofSystem.map(ruleRow)), ...section('Repositories', ofRepositories.map(ruleRow))] : repositories.map(repositoryRow)
  if (content.length === 0) content.push(node('p', 'Nothing to compare', 'empty'))
  element('compliance-content').replaceChildren(...content, ...problemsNode(value))
}

// renders the Compliance page, the scores of the machine and what each rule and each repository has to fix
export const compliancePage = {
  section: element('compliance'),
  title: (): string => 'Compliance',
  loaded: (): boolean => read !== undefined,
  clear: (): void => {
    read = undefined
  },
  async show(params: URLSearchParams): Promise<Read | void> {
    view = params.get('view') === 'repositories' ? 'repositories' : 'rules'
    system = params.get('system') ?? undefined
    if (!read) return this.reload(true)
    render()
    return read
  },
  // compares again only when asked, because each read lists the files of every repository
  async reload(asked = false): Promise<Read | void> {
    if (!asked) return
    read = await get<Read>('compliance')
    render()
    return read
  },
}
