import { type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// wraps the Inventory page listing technology counts across repositories
export class InventoryPage extends AppPage {
  readonly content: Locator
  readonly rows: Locator

  constructor(page: Page) {
    super(page)
    this.content = page.locator('#inventory-content')
    this.rows = this.content.locator('tbody tr')
  }

  // navigates to the filtered repository list for a technology via its row link
  async showRepositories(technology: string): Promise<void> {
    await this.page.getByRole('link', { name: `Show the ${technology} repositories` }).click()
  }
}
