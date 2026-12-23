import cleanup from '../../../docs/cleanup.md'
import commands from '../../../docs/commands.md'
import compliance from '../../../docs/compliance.md'
import configuration from '../../../docs/configuration.md'
import installation from '../../../docs/installation.md'
import inventory from '../../../docs/inventory.md'
import organization from '../../../docs/organization.md'
import platforms from '../../../docs/platforms.md'
import provisioning from '../../../docs/provisioning.md'
import scan from '../../../docs/scan.md'
import webInterface from '../../../docs/web-interface.md'
import contributing from '../../../CONTRIBUTING.md'
import readme from '../../../README.md'
import { address, get } from './api.js'
import { element, node } from './dom.js'
import { markdown, slugify } from './markdown.js'

interface Page {
  slug: string
  // holds the repository-relative path that inter-document links resolve against
  file: string
  title: string
  source: string
}

// bundles repository Markdown guides into the interface so they match the installed version and work offline
const pages: Page[] = [
  { slug: 'guide', file: 'README.md', title: 'User guide', source: readme },
  { slug: 'installation', file: 'docs/installation.md', title: 'Installation', source: installation },
  { slug: 'commands', file: 'docs/commands.md', title: 'Commands', source: commands },
  { slug: 'configuration', file: 'docs/configuration.md', title: 'Configuration', source: configuration },
  { slug: 'web-interface', file: 'docs/web-interface.md', title: 'Web interface', source: webInterface },
  { slug: 'compliance', file: 'docs/compliance.md', title: 'Compliance', source: compliance },
  { slug: 'cleanup', file: 'docs/cleanup.md', title: 'System clean-up', source: cleanup },
  { slug: 'scan', file: 'docs/scan.md', title: 'Packages and images', source: scan },
  { slug: 'inventory', file: 'docs/inventory.md', title: 'Inventory', source: inventory },
  { slug: 'provisioning', file: 'docs/provisioning.md', title: 'Provisioning', source: provisioning },
  { slug: 'organization', file: 'docs/organization.md', title: 'Organization', source: organization },
  { slug: 'platforms', file: 'docs/platforms.md', title: 'Linux, Windows and WSL', source: platforms },
  { slug: 'contributing', file: 'CONTRIBUTING.md', title: 'Contributor guide', source: contributing },
]

// builds the Docs page hash URL for a slug and optional heading anchor
export const docsAddress = (slug: string, heading?: string): string => address({ page: 'docs', name: slug === pages[0].slug ? undefined : slug, at: heading })

let shown: Page | undefined

function scrollTo(heading: string | undefined): void {
  const target = heading ? document.getElementById(heading) : undefined
  if (target && element('docs-page').contains(target)) target.scrollIntoView()
  else window.scrollTo(0, 0)
}

// resolves internal doc links to hash URLs and leaves external repository files as plain text
function linker(page: Page): (target: string) => string | null {
  return (target) => {
    if (/^[a-z]+:/i.test(target)) return target
    if (target.startsWith('#')) return docsAddress(page.slug, target.slice(1))
    const url = new URL(target, `file:///${page.file}`)
    const linked = pages.find((candidate) => `/${candidate.file}` === url.pathname)
    return linked ? docsAddress(linked.slug, url.hash.slice(1) || undefined) : null
  }
}

function render(page: Page): void {
  const links = pages.map((candidate) => {
    const link = node('a', candidate.title) as HTMLAnchorElement
    link.href = docsAddress(candidate.slug)
    if (candidate === page) link.setAttribute('aria-current', 'page')
    return link
  })
  element('docs-nav').replaceChildren(node('h3', 'Documentation'), ...links)
  element('docs-page').replaceChildren(...markdown(page.source, linker(page)))
  // strips fenced code blocks before extracting headings so code comments are not listed as sections
  const headings = [...page.source.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^## (.*)$/gm)].map((match) => match[1])
  const toc = headings.map((heading) => {
    const link = node('a', heading.replaceAll('`', '')) as HTMLAnchorElement
    link.href = docsAddress(page.slug, slugify(heading))
    return link
  })
  element('docs-toc').replaceChildren(node('h3', 'On this page'), ...toc)
  element('docs-toc').hidden = toc.length === 0
}

// renders the bundled documentation with page navigation and section outline
export const docs = {
  section: element('docs'),
  loaded: (): boolean => shown !== undefined,
  clear: (): void => {
    shown = undefined
  },
  // omits a freshness timestamp because bundled docs are static
  age: (): string => '',
  title: (params: URLSearchParams): string => (pages.find((candidate) => candidate.slug === params.get('name')) ?? pages[0]).title,
  async show(params: URLSearchParams): Promise<{ machine: string; version: string }> {
    const page = pages.find((candidate) => candidate.slug === params.get('name')) ?? pages[0]
    if (page !== shown) render(page)
    shown = page
    const heading = params.get('at') ?? undefined
    const read = await this.reload()
    // defers scrolling until the next frame because hidden sections have no scroll coordinates yet
    requestAnimationFrame(() => scrollTo(heading))
    return read
  },
  // pings the server so the header still reflects session validity even though docs are bundled
  async reload(): Promise<{ machine: string; version: string }> {
    return get<{ machine: string; version: string }>('ping')
  },
}
