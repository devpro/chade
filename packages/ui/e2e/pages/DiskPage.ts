import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// matches a name as it is written, the dots and the backslashes of Windows included
function exactly(text: string): string {
  return text.replaceAll(/[.\\()]/g, String.raw`\$&`)
}

// The page of the disk: a tab for each system, the folder shown, and what it holds, largest first.
export class DiskPage extends AppPage {
  readonly summary: Locator
  readonly state: Locator
  readonly measure: Locator
  readonly path: Locator
  readonly crumbs: Locator
  readonly tabs: Locator
  readonly notes: Locator
  readonly rows: Locator
  readonly names: Locator
  readonly sizes: Locator
  readonly shares: Locator

  constructor(page: Page) {
    super(page)
    this.summary = page.locator('#disk-summary')
    this.state = page.locator('#disk-state')
    this.measure = page.locator('#disk').getByRole('button', { name: 'Measure', exact: true })
    this.path = page.getByRole('navigation', { name: 'Folder shown' })
    this.crumbs = this.path.locator('.disk-crumb')
    this.tabs = page.locator('#disk-tabs').getByRole('tab')
    this.notes = page.locator('#disk-notes p')
    this.rows = page.locator('#disk .disk-row')
    this.names = this.rows.locator('.disk-name')
    this.sizes = this.rows.locator('.disk-size')
    this.shares = this.rows.locator('.disk-share')
  }

  // Opens the address chade ui gives, going on to the disk, and waits for it to be measured.
  async signIn(url: string): Promise<void> {
    await this.page.goto(url.replace('#', '#disk?'))
    await this.expectMeasured()
  }

  async expectMeasured(): Promise<void> {
    await expect(this.rows.first()).toBeVisible()
    await expect(this.state).toHaveText(/^Measured /)
  }

  row(name: string): Locator {
    return this.rows.filter({ has: this.page.locator('.disk-name', { hasText: new RegExp(`^${exactly(name)}$`) }) })
  }

  // The link that opens a folder of the list, absent from a file and from a folder of small things only.
  link(name: string): Locator {
    return this.row(name).getByRole('link')
  }

  size(name: string): Locator {
    return this.row(name).locator('.disk-size')
  }

  // opens a folder of the list, whose name ends with the separator of its system
  async open(name: string): Promise<void> {
    const folder = this.rows.filter({ has: this.page.locator('.disk-name', { hasText: new RegExp(`^${exactly(name)}[/\\\\]$`) }) })
    await folder.getByRole('link').click()
    await expect(this.path.locator('.disk-here')).toHaveText(name)
  }

  tab(system: string): Locator {
    return this.tabs.filter({ hasText: new RegExp(`^${system}$`) })
  }

  async showSystem(system: string): Promise<void> {
    await this.tab(system).click()
    await expect(this.tab(system)).toHaveAttribute('aria-selected', 'true')
  }

  // A folder above the one shown, in the path at the top.
  async up(name: string): Promise<void> {
    await this.path.getByRole('link', { name, exact: true }).click()
    await expect(this.path.locator('.disk-here')).toHaveText(name)
  }

  // lists each read of the disk the page asks from now on, the saved one or one measured again
  reads(): ('saved' | 'measured')[] {
    const reads: ('saved' | 'measured')[] = []
    this.page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/disk') reads.push(url.searchParams.get('fresh') === '1' ? 'measured' : 'saved')
    })
    return reads
  }

  async refresh(): Promise<void> {
    await this.refreshButton.click()
  }
}
