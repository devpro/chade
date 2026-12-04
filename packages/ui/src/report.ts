import type { Measure, Report, Section } from '@chade/daemon'
import { get } from './api.js'
import { docsAddress } from './docs.js'
import { copyButton, element, node } from './dom.js'
import { bytes } from './format.js'
import { chosenSystem, systemTabs } from './systems.js'

type Loaded = Omit<Report, 'date'> & { version: string; scannedAt: string }

const SHORT = 24

let report: Loaded | undefined
let measuring = false

function measureLine(measure: Measure, largest: number): HTMLElement {
  const line = node('div', '', 'measure')
  // A short value without a size, such as a setting, sits where a size would, on the line of its label.
  const value = measure.bytes === undefined && measure.detail !== undefined && measure.detail.length <= SHORT
  line.append(node('span', measure.label, 'measure-label'))
  if (value) line.append(node('span', measure.detail, 'measure-size value'))
  else line.append(node('span', measure.bytes === undefined ? '' : bytes(measure.bytes), 'measure-size'))
  if (measure.detail && !value) line.append(node('span', measure.detail, 'measure-detail'))
  if (measure.bytes !== undefined && largest > 0) {
    const bar = node('span', '', 'measure-bar')
    const fill = node('span')
    fill.style.width = `${Math.max(1, Math.round((measure.bytes / largest) * 100))}%`
    bar.append(fill)
    line.append(bar)
  }
  return line
}

// A hint is a sentence, and the lines indented under it are the commands it gives.
function hintNodes(hints: string[]): HTMLElement[] {
  const created: HTMLElement[] = []
  let commands: HTMLElement | undefined
  for (const hint of hints) {
    if (!hint.startsWith('  ')) {
      commands = undefined
      created.push(node('p', hint, 'advice'))
      continue
    }
    if (!commands) {
      commands = node('div', '', 'commands')
      created.push(commands)
    }
    const command = hint.trimStart()
    const line = node('div')
    line.append(node('code', command), copyButton(command))
    commands.append(line)
  }
  return created
}

function card(section: Section): HTMLElement {
  const created = node('article', '', section.hints.length > 0 ? 'card todo' : 'card')
  created.append(node('h3', section.title))
  // A size reads against the largest of its section, the total when the section gives one, and a lone size has nothing to read against.
  const sized = section.measures.filter((measure) => measure.bytes !== undefined)
  const largest = sized.length > 1 ? Math.max(...sized.map((measure) => measure.bytes ?? 0)) : 0
  created.append(...section.measures.map((measure) => measureLine(measure, largest)), ...hintNodes(section.hints))
  if (section.hints.length > 0 && section.guide) {
    const guide = node('a', 'How to, step by step', 'guide') as HTMLAnchorElement
    guide.href = docsAddress('cleanup', section.guide)
    created.append(guide)
  }
  return created
}

function stateText(): string {
  if (measuring) return 'Measuring the machine, which can take a minute…'
  return report ? `Measured ${new Date(report.scannedAt).toLocaleString()}` : ''
}

function render(): void {
  const state = element('report-state')
  state.textContent = stateText()
  state.classList.toggle('measuring', measuring)
  element<HTMLButtonElement>('report-measure').disabled = measuring
  const created: HTMLElement[] = []
  if (report) {
    const { sections: all } = report
    const systems = [...new Set(all.flatMap((section) => section.system ?? []))]
    const shown = chosenSystem(systems)
    const ofSystem = (system: string | undefined): Section[] => all.filter((section) => section.system === undefined || section.system === system)
    const todoOf = (listed: Section[]): number => listed.filter((section) => section.hints.length > 0).length
    const tabs = systems.map((system) => ({ system, count: ofSystem(system).length, todo: todoOf(ofSystem(system)) }))
    element('report-tabs').replaceChildren(...systemTabs(tabs, shown, render))
    const listed = ofSystem(shown)
    const todo = todoOf(listed)
    const sections = todo === 1 ? 'section' : 'sections'
    element('report-summary').textContent = todo === 0 ? 'Nothing to clean' : `${todo} ${sections} with something to clean`
    const grid = node('div', '', 'cards')
    grid.append(...listed.map(card))
    created.push(grid)
  } else {
    element('report-summary').textContent = ''
    element('report-tabs').replaceChildren()
  }
  element('report-sections').replaceChildren(...created)
}

// A report takes the time its commands take, so it is measured behind the page, which stays free to leave.
// The page that holds the views is told the outcome, to say it as it says any read or any failure.
// The saved report when the page opens, measured again only when asked.
function measure(fresh: boolean): void {
  if (measuring) return
  measuring = true
  render()
  const done = (detail: { read?: Loaded; error?: unknown }): void => {
    measuring = false
    render()
    document.dispatchEvent(new CustomEvent('chade-measured', { detail }))
  }
  get<Loaded>('report', fresh ? { fresh: '1' } : {}).then(
    (read) => {
      report = read
      done({ read })
    },
    (error: unknown) => done({ error }),
  )
}

element('report-measure').addEventListener('click', () => measure(true))

// What chade report measures: what takes disk and memory, and what to do about it.
export const reportPage = {
  section: element('report'),
  title: (): string => 'Report',
  loaded: (): boolean => report !== undefined,
  clear: (): void => {
    report = undefined
  },
  // What the top of the page says in place of the age of the last read, while there is none to give.
  age: (): string | undefined => (measuring ? 'Measuring…' : undefined),
  async show(): Promise<{ machine: string; version: string; scannedAt?: string }> {
    render()
    if (report) return report
    measure(false)
    // The machine is named at once, without waiting for its report.
    return get<{ machine: string; version: string }>('ping')
  },
  // Read again when asked, as a terminal or the daily run may have saved a new one, and never measured by the page reading itself again.
  async reload(asked = false): Promise<Loaded | void> {
    if (!asked || measuring) return
    report = await get<Loaded>('report')
    render()
    return report
  },
}
