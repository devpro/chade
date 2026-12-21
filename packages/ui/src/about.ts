import type { FindingCount, Repository, UpdateCount } from '@chade/daemon'
// imports only browser-safe daemon modules, because the rest of the daemon targets Node.js
import { TECHNOLOGIES } from '@chade/daemon/technologies'
import { address, get } from './api.js'
import { node } from './dom.js'

// keys the updates of the last inventory and the findings of the last scan by the system and the path of each repository
let updates = new Map<string, UpdateCount>()
let findings = new Map<string, FindingCount>()

const keyOf = (one: { system: string; path: string }): string => `${one.system}\n${one.path}`

// reads the updates and the findings apart, so that a failure of one still shows the other
export async function readAbout(): Promise<void> {
  const [read, found] = await Promise.allSettled([get<{ updates: UpdateCount[] }>('updates'), get<{ findings: FindingCount[] }>('findings')])
  if (read.status === 'fulfilled') updates = new Map(read.value.updates.map((one) => [keyOf(one), one]))
  if (found.status === 'fulfilled') findings = new Map(found.value.findings.map((one) => [keyOf(one), one]))
}

function updatesLink(found: UpdateCount): HTMLElement {
  const link = node('a', found.count === 1 ? '1 update' : `${found.count} updates`, found.fixes > 0 ? 'updates fixes' : 'updates') as HTMLAnchorElement
  link.href = address({ page: 'updates', system: found.system, repository: found.path })
  link.title = found.fixes > 0 ? `${found.fixes} of them fix a known vulnerability` : 'Newer versions of the dependencies'
  return link
}

// names the vulnerabilities in one count and the malicious packages apart, as no update fixes those, and gives each level in the title
function findingsLink(found: FindingCount): HTMLElement {
  const vulnerabilities = Object.values(found.severities).reduce((sum, count) => sum + count, 0)
  const parts = [
    ...(found.malicious > 0 ? [found.malicious === 1 ? '1 malicious package' : `${found.malicious} malicious packages`] : []),
    ...(vulnerabilities > 0 ? [vulnerabilities === 1 ? '1 vulnerability' : `${vulnerabilities} vulnerabilities`] : []),
  ]
  const { critical, high } = found.severities
  let tone = ''
  if (found.malicious > 0 || critical > 0) tone = 'bad'
  else if (high > 0) tone = 'warn'
  const link = node('a', parts.join(', '), `findings ${tone}`.trim()) as HTMLAnchorElement
  link.href = address({ page: 'security', system: found.system, repository: found.path })
  link.title = Object.entries(found.severities)
    .filter(([, count]) => count > 0)
    .map(([level, count]) => `${count} ${level}`)
    .join(', ')
  return link
}

// shows the technologies of a repository, and links to its updates and its findings, at the end of its left pane
export function aboutSection(repository: Repository): HTMLElement {
  const section = node('section', '', 'about')
  const names = TECHNOLOGIES.filter(({ id }) => repository.technologies?.includes(id)).map(({ name }) => name)
  if (names.length > 0) {
    const badges = node('div', '', 'technology-badges')
    badges.append(...names.map((name) => node('span', name, 'technology')))
    section.append(node('h3', 'Technologies'), badges)
  }
  const found = updates.get(keyOf(repository))
  if (found) section.append(node('h3', 'Dependencies'), updatesLink(found))
  const vulnerable = findings.get(keyOf(repository))
  if (vulnerable) section.append(node('h3', 'Security'), findingsLink(vulnerable))
  return section
}
