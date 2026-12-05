import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// One thing the report measures, with its sizes and what to do about them.
export class ReportCard {
  readonly labels: Locator
  readonly sizes: Locator
  readonly bars: Locator
  readonly advice: Locator
  readonly commands: Locator
  readonly guide: Locator
  readonly copied: Locator

  constructor(readonly card: Locator) {
    this.labels = card.locator('.measure-label')
    this.sizes = card.locator('.measure-size')
    this.bars = card.locator('.measure-bar')
    this.advice = card.locator('.advice')
    this.commands = card.locator('.commands div')
    this.guide = card.getByRole('link', { name: 'How to, step by step' })
    this.copied = card.getByRole('button', { name: 'Copied' })
  }

  measure(label: string): Locator {
    return this.card.locator('.measure').filter({ has: this.card.page().locator('.measure-label', { hasText: new RegExp(`^${label}$`) }) })
  }

  // The button that copies a command of the advice.
  copy(command: string): Locator {
    return this.card.getByRole('button', { name: `Copy ${command}` })
  }
}

// The page of the report: what takes disk and memory on the machine, and what to clean.
export class ReportPage extends AppPage {
  readonly tabs: Locator
  readonly titles: Locator
  readonly summary: Locator
  readonly state: Locator
  readonly measure: Locator

  constructor(page: Page) {
    super(page)
    this.tabs = page.locator('#report-tabs').getByRole('tab')
    this.titles = page.locator('#report .card h3')
    this.summary = page.locator('#report-summary')
    this.state = page.locator('#report-state')
    this.measure = page.getByRole('button', { name: 'Measure', exact: true })
  }

  // Opens the address chade ui gives, going on to the report, and waits for it to be measured.
  async signIn(url: string): Promise<void> {
    await this.page.goto(url.replace('#', '#report?'))
    await this.expectMeasured()
  }

  async expectMeasured(): Promise<void> {
    await expect(this.titles.first()).toBeVisible()
    await expect(this.state).toHaveText(/^Measured /)
  }

  card(title: string): ReportCard {
    return new ReportCard(this.page.locator('#report .card').filter({ has: this.page.locator('h3', { hasText: new RegExp(`^${title}$`) }) }))
  }

  tab(system: string): Locator {
    return this.tabs.filter({ hasText: new RegExp(`^${system}`) })
  }

  async showSystem(system: string): Promise<void> {
    await this.tab(system).click()
    await expect(this.tab(system)).toHaveAttribute('aria-selected', 'true')
  }

  // lists each read of the report the page asks from now on, the saved one or one measured again
  reads(): ('saved' | 'measured')[] {
    const reads: ('saved' | 'measured')[] = []
    this.page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/report') reads.push(url.searchParams.get('fresh') === '1' ? 'measured' : 'saved')
    })
    return reads
  }

  async refresh(): Promise<void> {
    await this.refreshButton.click()
  }

  async back(): Promise<void> {
    await this.menu('Repositories').click()
  }
}
