import { type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// wraps the Compliance page: the scores, then a row for each rule or each repository
export class CompliancePage extends AppPage {
  readonly content: Locator
  readonly scores: Locator
  readonly titles: Locator

  constructor(page: Page) {
    super(page)
    this.content = page.locator('#compliance-content')
    this.scores = page.locator('#compliance-scores .score')
    this.titles = this.content.locator('.rule-title')
  }

  view(name: 'Rules' | 'Repositories'): Locator {
    return this.page.locator('#compliance-tabs').getByRole('tab', { name })
  }

  system(name: string): Locator {
    return this.page.locator('#compliance-systems').getByRole('button', { name })
  }

  // gives the row of a rule or of a repository by its title
  private row(title: string): Locator {
    return this.content.locator('details').filter({ has: this.page.locator('.rule-title').getByText(title, { exact: true }) })
  }

  async open(title: string): Promise<void> {
    await this.row(title).locator('summary').click()
  }

  // gives the state of a rule on one system, or the share of what follows it
  state(title: string): Locator {
    return this.row(title).locator('.rule-state, .rule-share')
  }

  // gives what is to fix, then what is unknown
  checks(title: string): Locator {
    return this.row(title).locator('.rule-check')
  }

  passed(title: string): Locator {
    return this.row(title).locator('.rule-passed')
  }

  link(title: string, name: string): Locator {
    return this.row(title).getByRole('link', { name })
  }
}
