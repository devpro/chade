import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The page of the store: the machine, a tile for each kind of thing it holds, and a view of each in place of the tiles.
export class StorePage extends AppPage {
  readonly path: Locator
  readonly machines: Locator
  readonly machineName: Locator
  readonly systems: Locator
  readonly age: Locator
  readonly changes: Locator
  readonly history: Locator
  readonly searchBox: Locator
  readonly tiles: Locator
  readonly tileLabels: Locator
  readonly note: Locator
  readonly view: Locator
  readonly viewTitle: Locator
  readonly tabs: Locator
  readonly groups: Locator
  readonly body: Locator
  readonly content: Locator
  readonly empty: Locator
  readonly hint: Locator

  constructor(page: Page) {
    super(page)
    this.path = page.locator('#store-path')
    this.machines = page.locator('#store-machines .tab')
    this.machineName = page.locator('.store-machine')
    this.systems = page.locator('.store-title .segment')
    this.age = page.locator('.store-age')
    this.changes = page.locator('.store-actions button.store-button')
    this.history = page.locator('.store-actions a.store-button')
    this.searchBox = page.locator('#store-search')
    this.tiles = page.locator('#store-body .tile')
    this.tileLabels = this.tiles.locator('.tile-label')
    this.note = page.locator('#store-body .store-note')
    this.body = page.locator('#store-body')
    this.view = this.body.locator('.detail-bar')
    this.viewTitle = this.view.locator('.detail-title')
    this.tabs = this.body.locator('.detail-tabs .tab')
    this.groups = this.body.locator('.detail-group-title')
    this.content = this.body.locator('.line .text')
    this.empty = page.locator('#store-content > .empty')
    this.hint = page.locator('#store-hint')
  }

  // answers as a server whose configuration names no store, which the server of the run always has
  async withoutStore(): Promise<void> {
    await this.page.route('**/api/store', async (route) => {
      const { version, machine, scannedAt } = (await (await route.fetch()).json()) as Record<string, unknown>
      await route.fulfill({ json: { version, machine, scannedAt, machines: [] } })
    })
  }

  // Opens the address chade ui gives, going on to the store.
  async signIn(url: string): Promise<void> {
    await this.page.goto(url.replace('#', '#store?'))
    await this.expectOpen()
  }

  async expectOpen(): Promise<void> {
    await expect(this.machineName).toBeVisible()
    await expect(this.tiles.first()).toBeVisible()
  }

  machine(name: string): Locator {
    return this.machines.filter({ hasText: new RegExp(`^${name}$`) })
  }

  async chooseMachine(name: string): Promise<void> {
    await this.machine(name).click()
    await expect(this.machineName).toHaveText(name)
  }

  system(name: string): Locator {
    return this.systems.filter({ hasText: new RegExp(`^${name}$`) })
  }

  async chooseSystem(name: string): Promise<void> {
    await this.system(name).click()
    await expect(this.system(name)).toHaveAttribute('aria-pressed', 'true')
  }

  tile(label: string): Locator {
    return this.tiles.filter({ has: this.page.locator('.tile-label', { hasText: new RegExp(`^${label}$`) }) })
  }

  // What the last snapshot changed of a tile, counted by kind.
  deltas(label: string): Locator {
    return this.tile(label).locator('.delta')
  }

  async openTile(label: string): Promise<void> {
    await this.tile(label).click()
    await expect(this.viewTitle).toHaveText(label)
  }

  tab(name: string): Locator {
    return this.tabs.filter({ has: this.page.locator('span:first-child', { hasText: new RegExp(`^${escaped(name)}$`) }) })
  }

  // The items of a section of the view, or its settings.
  itemsOf(group: string): Locator {
    return this.body
      .locator('.detail-group')
      .filter({ has: this.page.locator('.detail-group-title', { hasText: new RegExp(`^${escaped(group)}$`) }) })
      .locator('.item, .pair')
  }

  async openItem(text: string): Promise<void> {
    await this.body.locator('.item-button', { hasText: text }).click()
    await expect(this.body.locator('.file-bar')).toBeVisible()
  }

  async openSource(group: string): Promise<void> {
    await this.body.locator('.detail-group').filter({ hasText: group }).locator('.detail-source').click()
    await expect(this.body.locator('.file-bar')).toBeVisible()
  }

  async showChanges(): Promise<void> {
    await this.changes.click()
    await expect(this.view).toBeVisible()
  }

  async back(): Promise<void> {
    await this.body.locator('.detail-back').click()
  }

  async search(text: string): Promise<void> {
    await this.searchBox.fill(text)
  }

  async toRepositories(): Promise<void> {
    await this.menu('Repositories').click()
  }
}
