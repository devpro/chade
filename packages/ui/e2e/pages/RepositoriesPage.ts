import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'
import { RepositoryPage } from './RepositoryPage.js'

// wraps one repository table row with column-based locators
export class RepositoryRow {
  constructor(readonly row: Locator) {}

  get path(): Locator {
    return this.row.locator('.path')
  }

  // locates the remote forge icon element named by its title
  get forge(): Locator {
    return this.row.locator('.forge')
  }

  // locates the SVG forge icon, absent when a repository has no remote
  get forgeImage(): Locator {
    return this.row.locator('.forge svg')
  }

  get branch(): Locator {
    return this.row.locator('td').nth(2)
  }

  get upstream(): Locator {
    return this.row.locator('td').nth(3)
  }

  get workingTree(): Locator {
    return this.row.locator('td').nth(4)
  }

  get lastCommit(): Locator {
    return this.row.locator('.subject')
  }

  // locates the latest IstarCI status link for the repository
  get check(): Locator {
    return this.row.locator('td.ci a')
  }

  get error(): Locator {
    return this.row.locator('td.error')
  }

  // locates the inline Pull or Push button for the checked-out branch
  sync(action: 'Pull' | 'Push'): Locator {
    return this.row.getByRole('button', { name: new RegExp(`^${action} `) })
  }
}

// wraps the Repositories page with system tabs and the repository table
export class RepositoriesPage extends AppPage {
  readonly summary: Locator
  readonly warnings: Locator
  readonly empty: Locator
  readonly names: Locator
  readonly tabs: Locator
  // locates the total repository counts inside system tabs, excluding attention badges
  readonly counts: Locator
  readonly filterBox: Locator
  // locates the Fetch button beside the filter bar
  readonly fetchListed: Locator

  constructor(page: Page) {
    super(page)
    this.summary = page.locator('#summary')
    this.warnings = page.locator('#warnings li')
    this.empty = page.locator('#content p')
    this.names = page.locator('tbody .name')
    this.tabs = page.getByRole('tab')
    this.counts = this.tabs.locator('.count:not(.todo)')
    this.filterBox = page.getByRole('searchbox', { name: 'Filter the repositories' })
    this.fetchListed = page.locator('#fetch-listed')
  }

  // signs in through the token URL and waits for the repository table to load
  async signIn(url: string): Promise<void> {
    await this.page.goto(url)
    await expect(this.names.first()).toBeVisible()
  }

  technology(name: string): Locator {
    return this.page.getByRole('group', { name: 'Technology' }).getByRole('button', { name })
  }

  tab(system: string): Locator {
    return this.page.getByRole('tab', { name: system })
  }

  async showSystem(system: string): Promise<void> {
    await this.tab(system).click()
    await expect(this.tab(system)).toHaveAttribute('aria-selected', 'true')
  }

  // locates a repository table column header by label
  column(name: string): Locator {
    return this.page.getByRole('columnheader', { name })
  }

  // opens a repository page by clicking its name link
  async openRepository(name: string): Promise<RepositoryPage> {
    await this.page.getByRole('link', { name, exact: true }).click()
    return this.as(RepositoryPage)
  }

  // opens a repository page by clicking elsewhere on its row
  async openRow(name: string): Promise<RepositoryPage> {
    await this.repository(name).lastCommit.click()
    return this.as(RepositoryPage)
  }

  repository(name: string): RepositoryRow {
    return new RepositoryRow(this.page.locator('tbody tr').filter({ has: this.page.locator('.name', { hasText: new RegExp(`^${name}$`) }) }))
  }

  async filter(text: string): Promise<void> {
    await this.filterBox.fill(text)
  }

  async onlyThoseWithSomethingToDo(only = true): Promise<void> {
    await this.page.getByLabel('Only those with something to do').setChecked(only)
  }

  // triggers Refresh and waits for the repository state response
  async refresh(): Promise<void> {
    const answer = this.answer('state')
    await this.refreshButton.click()
    await answer
    await expect(this.refreshButton).toBeEnabled()
  }
}
