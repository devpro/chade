import { readFileSync } from 'node:fs'
import { test as base } from '@playwright/test'
import { join } from 'node:path'
import { AppPage } from './pages/AppPage.js'
import { RepositoriesPage } from './pages/RepositoriesPage.js'
import { RepositoryPage } from './pages/RepositoryPage.js'
import { DiskPage } from './pages/DiskPage.js'
import { DocsPage } from './pages/DocsPage.js'
import { ReportPage } from './pages/ReportPage.js'
import { SecurityPage } from './pages/SecurityPage.js'
import { StorePage } from './pages/StorePage.js'
import { UpdatesPage } from './pages/UpdatesPage.js'

export interface Server {
  // holds the sign-in URL with the bearer token in its fragment
  url: string
  // holds the test repositories root with one subfolder per system
  root: string
  // holds the test store folder
  store: string
  // holds the mock IstarCI base URL
  istarci: string
}

export const test = base.extend<{
  server: Server
  app: AppPage
  repositories: RepositoriesPage
  repository: RepositoryPage
  history: RepositoryPage
  store: StorePage
  report: ReportPage
  disk: DiskPage
  docs: DocsPage
  security: SecurityPage
  updates: UpdatesPage
}>({
  server: async ({}, use) => {
    const file = process.env.E2E_STATE
    if (!file) throw new Error('E2E_STATE is set by the Playwright configuration')
    await use(JSON.parse(readFileSync(file, 'utf8')) as Server)
  },
  // proxies browser requests through Node.js sockets because Chromium aborts with ERR_NETWORK_CHANGED whenever a Docker container alters host interfaces
  context: async ({ context }, use) => {
    await context.route('**/*', async (route) => {
      // ignores route errors caused by a tab closing or navigating away mid-request
      await route
        .fetch()
        .then((response) => route.fulfill({ response }))
        .catch(() => route.abort().catch(() => undefined))
    })
    await use(context)
    await context.unrouteAll({ behavior: 'ignoreErrors' })
  },
  // provides a blank tab before navigation for tests that handle sign-in explicitly
  app: async ({ page }, use) => {
    await use(new AppPage(page))
  },
  // opens the Repositories page signed in through the token fragment
  repositories: async ({ page, server }, use) => {
    const repositories = new RepositoriesPage(page)
    await repositories.signIn(server.url)
    await use(repositories)
  },
  // provides an unnavigated repository page object for tests that choose their own target
  repository: async ({ page }, use) => {
    await use(new RepositoryPage(page))
  },
  // opens the history fixture repository with a merged branch, tag and uncommitted changes
  history: async ({ page, server }, use) => {
    const history = new RepositoryPage(page)
    await history.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'history'))
    await history.expectOpen('history')
    await use(history)
  },
  // opens the Store page seeded with two machines and three snapshots
  store: async ({ page, server }, use) => {
    const store = new StorePage(page)
    await store.signIn(server.url)
    await use(store)
  },
  // opens the Docs page on its default guide
  docs: async ({ page, server }, use) => {
    const docs = new DocsPage(page)
    await docs.signIn(server.url)
    await use(docs)
  },
  // opens the Report page after its initial measurement settles
  report: async ({ page, server }, use) => {
    const report = new ReportPage(page)
    await report.signIn(server.url)
    await use(report)
  },
  // opens the Disk page after its initial measurement settles
  disk: async ({ page, server }, use) => {
    const disk = new DiskPage(page)
    await disk.signIn(server.url)
    await use(disk)
  },
  // opens the Security page on the fixture scan
  security: async ({ page, server }, use) => {
    const security = new SecurityPage(page)
    await security.signIn(server.url)
    await use(security)
  },
  // opens the Updates page on wsl-ubuntu after loading its inventory
  updates: async ({ page, server }, use) => {
    const updates = new UpdatesPage(page)
    await updates.signIn(server.url)
    await use(updates)
  },
})

export { expect } from '@playwright/test'
