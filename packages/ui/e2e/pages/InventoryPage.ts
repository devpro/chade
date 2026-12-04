import { type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// The page of the inventory: how many repositories of the system use each technology.
export class InventoryPage extends AppPage {
  readonly content: Locator
  readonly rows: Locator

  constructor(page: Page) {
    super(page)
    this.content = page.locator('#inventory-content')
    this.rows = this.content.locator('tbody tr')
  }

  // Lists the repositories of a technology, through the link of its row.
  async showRepositories(technology: string): Promise<void> {
    await this.page.getByRole('link', { name: `Show the ${technology} repositories` }).click()
  }
}
