import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'
import { RepositoryPage } from './RepositoryPage.js'

// The cells of one repository, by what the column says.
export class RepositoryRow {
  constructor(readonly row: Locator) {}

  get path(): Locator {
    return this.row.locator('.path')
  }

  // The mark of the host of the remote, named by its title.
  get forge(): Locator {
    return this.row.locator('.forge')
  }

  // The drawing of the mark, which a repository without a remote has not.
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

  // What IstarCI said last about the repository, a link to it.
  get check(): Locator {
    return this.row.locator('td.ci a')
  }

  get error(): Locator {
    return this.row.locator('td.error')
  }

  // The button of the row that pulls or pushes the branch checked out.
  sync(action: 'Pull' | 'Push'): Locator {
    return this.row.getByRole('button', { name: new RegExp(`^${action} `) })
  }
}

// The one page of the interface: the systems as tabs, and the repositories of the system chosen.
export class RepositoriesPage extends AppPage {
  readonly summary: Locator
  readonly warnings: Locator
  readonly empty: Locator
  readonly names: Locator
  readonly tabs: Locator
  // The counts of repositories of the tabs, without those with something to do.
  readonly counts: Locator
  readonly filterBox: Locator
  // The button beside the filter that fetches the repositories listed.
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

  // Opens the address chade ui gives, and waits for the repositories it signs in to.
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

  // The title of a column of the list.
  column(name: string): Locator {
    return this.page.getByRole('columnheader', { name })
  }

  // Opens the page of a repository, through the link of its name.
  async openRepository(name: string): Promise<RepositoryPage> {
    await this.page.getByRole('link', { name, exact: true }).click()
    return this.as(RepositoryPage)
  }

  // Opens the page of a repository by a click anywhere else on its row.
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

  // Reads the repositories again, and waits for the answer.
  async refresh(): Promise<void> {
    const answer = this.answer('state')
    await this.refreshButton.click()
    await answer
    await expect(this.refreshButton).toBeEnabled()
  }
}
