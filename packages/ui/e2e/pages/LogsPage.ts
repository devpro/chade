import { type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// wraps the Logs page displaying job activity lines
export class LogsPage extends AppPage {
  readonly lines: Locator
  readonly failures: Locator

  constructor(page: Page) {
    super(page)
    this.lines = page.locator('#logs-content .log-text')
    this.failures = page.locator('#logs-content tr.bad')
  }

  // locates the filter chip for one job type
  job(name: string): Locator {
    return this.page.getByRole('group', { name: 'Job' }).getByRole('button', { name })
  }
}
