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
  // The address chade ui opens, with the token in its fragment.
  url: string
  // Folder of the repositories the server reads, one subfolder per system.
  root: string
  // Folder of the store the server reads.
  store: string
  // Address of the IstarCI the server reads the runs from.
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
  // Chromium aborts its requests with ERR_NETWORK_CHANGED when a network interface of the machine changes.
  // A container that starts or stops changes one, so a test failed at random while IstarCI ran.
  // The sockets of Node.js stay open, so Node.js sends the requests in place of Chromium.
  context: async ({ context }, use) => {
    await context.route('**/*', async (route) => {
      // A page that closes or goes elsewhere leaves requests without a reader.
      await route
        .fetch()
        .then((response) => route.fulfill({ response }))
        .catch(() => route.abort().catch(() => undefined))
    })
    await use(context)
    await context.unrouteAll({ behavior: 'ignoreErrors' })
  },
  // The tab, before any address opens in it, for a test that signs in its own way or not at all.
  app: async ({ page }, use) => {
    await use(new AppPage(page))
  },
  // The page of the repositories, signed in the way chade ui signs in.
  repositories: async ({ page, server }, use) => {
    const repositories = new RepositoriesPage(page)
    await repositories.signIn(server.url)
    await use(repositories)
  },
  // The page of a repository, before any address opens in it, for a test that signs in to the repository it chooses.
  repository: async ({ page }, use) => {
    await use(new RepositoryPage(page))
  },
  // The page of the repository named history, which has a branch merged, a tag and uncommitted changes.
  history: async ({ page, server }, use) => {
    const history = new RepositoryPage(page)
    await history.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'history'))
    await history.expectOpen('history')
    await use(history)
  },
  // The page of the store, which has two machines, the one of the run with three snapshots.
  store: async ({ page, server }, use) => {
    const store = new StorePage(page)
    await store.signIn(server.url)
    await use(store)
  },
  // The documentation, on its first page.
  docs: async ({ page, server }, use) => {
    const docs = new DocsPage(page)
    await docs.signIn(server.url)
    await use(docs)
  },
  // The page of the report, once measured.
  report: async ({ page, server }, use) => {
    const report = new ReportPage(page)
    await report.signIn(server.url)
    await use(report)
  },
  // The page of the disk, once measured, on the whole file system.
  disk: async ({ page, server }, use) => {
    const disk = new DiskPage(page)
    await disk.signIn(server.url)
    await use(disk)
  },
  // The page of the scan, on the last one.
  security: async ({ page, server }, use) => {
    const security = new SecurityPage(page)
    await security.signIn(server.url)
    await use(security)
  },
  // The page of the updates of wsl-ubuntu, once checked.
  updates: async ({ page, server }, use) => {
    const updates = new UpdatesPage(page)
    await updates.signIn(server.url)
    await use(updates)
  },
})

export { expect } from '@playwright/test'
