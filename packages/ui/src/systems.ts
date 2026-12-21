import { node } from './dom.js'

// persists the active system tab across pages so switching pages keeps the same system selected
const TAB_KEY = 'chade-system'

export interface SystemTab {
  system: string
  count: number
  todo: number
}

// returns the last selected system if present on this page, otherwise the first available system
export function chosenSystem(systems: string[]): string | undefined {
  const chosen = sessionStorage.getItem(TAB_KEY)
  return chosen !== null && systems.includes(chosen) ? chosen : systems[0]
}

export function chooseSystem(system: string): void {
  sessionStorage.setItem(TAB_KEY, system)
}

export function systemTabs(tabs: SystemTab[], shown: string | undefined, chosen: () => void): HTMLElement[] {
  return tabs.map(({ system, count, todo }) => {
    const tab = node('button', '', 'tab')
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-selected', String(system === shown))
    tab.append(node('span', system), node('span', String(count), 'count'))
    if (todo > 0) {
      const mark = node('span', String(todo), 'count todo')
      mark.title = `${todo} with something to do`
      tab.append(mark)
    }
    tab.addEventListener('click', () => {
      chooseSystem(system)
      chosen()
    })
    return tab
  })
}
