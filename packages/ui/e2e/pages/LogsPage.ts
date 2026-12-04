import { type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// The page of the logs: the steps of the jobs chade runs by itself.
export class LogsPage extends AppPage {
  readonly lines: Locator
  readonly failures: Locator

  constructor(page: Page) {
    super(page)
    this.lines = page.locator('#logs-content .log-text')
    this.failures = page.locator('#logs-content tr.bad')
  }

  // The chip that shows the steps of one job alone.
  job(name: string): Locator {
    return this.page.getByRole('group', { name: 'Job' }).getByRole('button', { name })
  }
}
