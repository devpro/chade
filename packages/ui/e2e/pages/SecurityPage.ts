import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// wraps one expandable scan place card on the Security page
export class ScanPlace {
  readonly label: Locator
  readonly meta: Locator
  readonly badges: Locator
  readonly notes: Locator
  readonly packages: Locator
  readonly names: Locator
  readonly fixes: Locator
  readonly tools: Locator
  readonly clean: Locator
  readonly command: Locator
  readonly copied: Locator

  constructor(readonly place: Locator) {
    this.label = place.locator('summary .place-label')
    this.meta = place.locator('summary .place-meta')
    this.badges = place.locator('summary .badge')
    this.notes = place.locator('summary .note')
    this.packages = place.locator('.findings tbody tr')
    this.names = this.packages.locator('.package')
    this.fixes = this.packages.locator('.fix')
    // locates partial-detection scanner badges shown when another scanner missed the finding
    this.tools = this.packages.locator('.tools')
    this.clean = place.locator('.clean')
    this.command = this.clean.locator('code')
    this.copied = this.clean.getByRole('button', { name: 'Copied' })
  }

  // locates advisory links for a package row by zero-based index
  advisories(index: number): Locator {
    return this.packages.nth(index).locator('.advisory-line')
  }

  // locates a specific advisory link by identifier
  advisory(name: string): Locator {
    return this.packages.getByRole('link', { name })
  }

  // locates the copy button for the place removal command
  copy(command: string): Locator {
    return this.clean.getByRole('button', { name: `Copy ${command}` })
  }

  async open(): Promise<void> {
    await this.place.locator('summary').click()
    await expect(this.place).toHaveAttribute('open', '')
  }
}

// wraps the Security page grouping scan findings by place kind
export class SecurityPage extends AppPage {
  readonly state: Locator
  readonly alert: Locator
  readonly tabs: Locator
  readonly systems: Locator
  readonly levels: Locator
  readonly pressedLevels: Locator
  readonly filter: Locator
  readonly scan: Locator
  readonly places: Locator
  readonly labels: Locator
  readonly empty: Locator
  readonly skipped: Locator
  readonly scanners: Locator
  readonly guide: Locator
  readonly accepted: Locator

  constructor(page: Page) {
    super(page)
    this.state = page.locator('#security-state')
    this.alert = page.locator('#security-alert li')
    this.tabs = page.locator('#security-tabs .tab')
    this.systems = page.getByRole('group', { name: 'System' }).getByRole('button')
    this.levels = page.getByRole('group', { name: 'Level' }).getByRole('button')
    this.pressedLevels = this.levels.and(page.locator('[aria-pressed="true"]'))
    this.filter = page.getByRole('searchbox', { name: 'Filter the scan' })
    this.scan = page.getByRole('button', { name: 'Scan', exact: true })
    this.places = page.locator('#security-content .place')
    this.labels = this.places.locator('summary .place-label')
    this.empty = page.locator('#security-content .empty')
    this.skipped = page.locator('#security .skipped li')
    this.scanners = page.locator('#security .scanners li')
    this.guide = page.locator('#security .skipped .guide')
    this.accepted = page.locator('#security-content .accepted tbody tr')
  }

  async signIn(url: string): Promise<void> {
    await this.page.goto(url.replace('#', '#security?'))
    await expect(this.state).toHaveText(/^Scanned /)
  }

  tab(name: string): Locator {
    return this.tabs.filter({ has: this.page.locator('span', { hasText: new RegExp(`^${name}$`) }) })
  }

  system(name: string): Locator {
    return this.systems.filter({ hasText: new RegExp(`^${name}$`) })
  }

  level(name: string): Locator {
    return this.levels.filter({ hasText: new RegExp(`^${name}\\d+$`) })
  }

  // finds the chip of the one repository shown, which a click lets go
  repositoryChip(name: string): Locator {
    return this.page.getByRole('button', { name: `${name} ✕` })
  }

  place(label: string): ScanPlace {
    return new ScanPlace(this.places.filter({ has: this.page.locator('summary .place-label', { hasText: label }) }))
  }
}
