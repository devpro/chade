import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// One package or image with a newer version, opened on the repositories that use it.
export class Update {
  readonly badges: Locator
  readonly users: Locator
  readonly commands: Locator

  constructor(readonly item: Locator) {
    this.badges = item.locator('summary .badge')
    this.users = item.locator('.uses a')
    this.commands = item.locator('.uses code')
  }

  async open(): Promise<void> {
    await this.item.locator('summary').click()
  }
}

// One tool of the table of the tools, by what the column says.
export class ToolRow {
  constructor(readonly row: Locator) {}

  get source(): Locator {
    return this.row.locator('td').nth(3)
  }

  get update(): Locator {
    return this.row.locator('td').nth(4)
  }

  // The link of a version to its release.
  release(version: string): Locator {
    return this.row.getByRole('link', { name: version })
  }

  // The button that copies a command of the row, by its name or by the start of it.
  copy(command: string | RegExp): Locator {
    return this.row.getByRole('button', { name: typeof command === 'string' ? `Copy ${command}` : command })
  }
}

// What Puppet does with the tools: its version, its data and the commands that apply it.
export class ProvisioningPanel {
  readonly line: Locator
  readonly commands: Locator
  readonly writeButtons: Locator

  constructor(readonly panel: Locator) {
    this.line = panel.locator('.apt-line')
    this.commands = panel.locator('.command code')
    this.writeButtons = panel.getByRole('button', { name: /^Write/ })
  }

  async write(name: string): Promise<void> {
    await this.panel.getByRole('button', { name }).click()
  }
}

// The page of the updates: the packages, the images and the tools.
export class UpdatesPage extends AppPage {
  readonly state: Locator
  readonly tabs: Locator
  readonly updates: Locator
  readonly names: Locator
  readonly rows: Locator
  readonly tools: Locator
  readonly lines: Locator
  readonly problems: Locator
  readonly content: Locator
  readonly provisioning: ProvisioningPanel
  readonly check: Locator
  readonly filter: Locator
  readonly alsoUpToDate: Locator

  constructor(page: Page) {
    super(page)
    this.state = page.locator('#updates-state')
    this.tabs = page.locator('#updates-tabs').getByRole('tab')
    this.content = page.locator('#updates-content')
    this.updates = this.content.locator('details')
    this.names = this.updates.locator('.place-label')
    this.rows = this.content.locator('tbody tr')
    this.tools = this.rows.locator('strong')
    this.lines = this.content.locator('.apt-line')
    this.problems = this.content.locator('.skipped li')
    this.provisioning = new ProvisioningPanel(this.content.locator('.provisioning'))
    this.check = page.getByRole('button', { name: 'Check', exact: true })
    this.filter = page.getByRole('searchbox', { name: 'Filter the updates' })
    this.alsoUpToDate = page.getByRole('button', { name: 'Also up to date' })
  }

  async signIn(url: string, system = 'wsl-ubuntu'): Promise<void> {
    await this.page.goto(url.replace('#', `#updates?system=${system}&`))
    await expect(this.state).toHaveText(/^Checked /)
  }

  async open(name: string): Promise<void> {
    await this.tabs.filter({ hasText: name }).click()
  }

  chip(name: string): Locator {
    return this.page.getByRole('group', { name: 'Change' }).getByRole('button', { name })
  }

  // The chip of the repository the updates are narrowed to, which ends the narrowing.
  repositoryChip(name: string): Locator {
    return this.page.getByRole('button', { name: `${name} ✕` })
  }

  update(name: string): Update {
    return new Update(this.updates.filter({ has: this.page.locator('.place-label', { hasText: new RegExp(`^${name}$`) }) }))
  }

  tool(index: number): ToolRow {
    return new ToolRow(this.rows.nth(index))
  }
}
