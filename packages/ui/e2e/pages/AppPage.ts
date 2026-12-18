import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import type { Alert } from '@chade/daemon/alerts'
import { shot } from '../shot.js'

export type PageName = 'Repositories' | 'Store' | 'Report' | 'Disk' | 'Security' | 'Updates' | 'Inventory' | 'Logs' | 'Docs'

// What every page of the interface has, and the tab of the browser that shows it.
// The tab stays protected, so that a spec reaches the page only through a page object.
export class AppPage {
  readonly machineName: Locator
  readonly message: Locator
  readonly age: Locator
  readonly home: Locator
  readonly icon: Locator
  readonly refreshButton: Locator
  // The count in the header for what needs an action now, and the panel it opens.
  readonly alertsButton: Locator
  readonly alertsPanel: Locator
  readonly alertItems: Locator
  readonly allFindings: Locator
  readonly checkAgain: Locator

  constructor(protected readonly page: Page) {
    this.machineName = page.locator('#machine')
    this.message = page.locator('#message')
    this.age = page.locator('#scanned')
    this.home = page.getByRole('link', { name: 'chade' })
    this.icon = page.locator('link[rel="icon"]')
    this.refreshButton = page.getByRole('button', { name: 'Refresh' })
    this.alertsButton = page.locator('#alerts-button')
    this.alertsPanel = page.locator('#alerts')
    this.alertItems = this.alertsPanel.locator('.alert-item')
    this.allFindings = this.alertsPanel.getByRole('link', { name: 'All findings' })
    this.checkAgain = this.alertsPanel.getByRole('button', { name: 'Check again' })
  }

  // gives another page object over the same tab, for the page that a click went on to
  as<T>(kind: new (page: Page) => T): T {
    return new kind(this.page)
  }

  // A link of the top of the page, which every page shows.
  menu(name: PageName): Locator {
    return this.page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name, exact: true })
  }

  async visit(address: string): Promise<void> {
    await this.page.goto(address)
  }

  // Opens the page without the address that signs in.
  async openWithoutSignIn(): Promise<void> {
    await this.visit('/')
  }

  async reload(): Promise<void> {
    await this.page.reload()
  }

  async goBack(): Promise<void> {
    await this.page.goBack()
  }

  async goForward(): Promise<void> {
    await this.page.goForward()
  }

  address(): string {
    return this.page.url()
  }

  async expectAddress(pattern: RegExp): Promise<void> {
    await expect(this.page).toHaveURL(pattern)
  }

  async expectNotAddress(pattern: RegExp): Promise<void> {
    await expect(this.page).not.toHaveURL(pattern)
  }

  async expectTitle(title: string): Promise<void> {
    await expect(this.page).toHaveTitle(title)
  }

  async historyLength(): Promise<number> {
    return this.page.evaluate(() => history.length)
  }

  // tells the page that its tab comes back to the front
  async comeBack(): Promise<void> {
    await this.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  }

  async forgetSignIn(): Promise<void> {
    await this.page.evaluate(() => sessionStorage.clear())
  }

  // tells whether the page fits its width, without a scroll sideways
  async fitsWidth(): Promise<boolean> {
    return this.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
  }

  // gives the pixels a part of the page is wider than the space it is shown in
  async overflow(view: Locator): Promise<number> {
    return view.evaluate((shown) => shown.scrollWidth - shown.clientWidth)
  }

  async scrollTop(view: Locator): Promise<number> {
    return view.evaluate((shown) => shown.scrollTop)
  }

  async scroll(view: Locator, top: number): Promise<void> {
    await view.evaluate((shown, to) => (shown.scrollTop = to), top)
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key)
  }

  async type(text: string): Promise<void> {
    await this.page.keyboard.type(text)
  }

  async clickAt(x: number, y: number): Promise<void> {
    await this.page.mouse.click(x, y)
  }

  async allowClipboard(): Promise<void> {
    await this.page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  }

  async clipboard(): Promise<string> {
    return this.page.evaluate(() => navigator.clipboard.readText())
  }

  // delays the answers of an API path, as a slow server or network does, so that a test sees the page while it waits
  async slowDown(path: string, milliseconds: number): Promise<void> {
    await this.page.route(`**/api/${path}`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, milliseconds))
      await route.fallback()
    })
  }

  alertName(name: string): Locator {
    return this.alertItems.getByRole('link', { name, exact: true })
  }

  // gives the page these alerts, and others once it asks for a new check
  async giveAlerts(alerts: Alert[], checked: Alert[] = []): Promise<void> {
    let current = alerts
    await this.page.route('**/api/alerts', async (route) => {
      if (route.request().method() === 'POST') current = checked
      await route.fulfill({ json: { alerts: current } })
    })
  }

  // fails the requests to an API path, as a server that stops answering does
  async cutOff(path: string): Promise<void> {
    await this.page.route(`**/api/${path}`, (route) => route.abort())
  }

  // ends what slowDown or cutOff did to an API path
  async restore(path: string): Promise<void> {
    await this.page.unroute(`**/api/${path}`)
  }

  // gives the next answer of an API path, to await once the page has asked
  answer(path: string): Promise<unknown> {
    return this.page.waitForResponse((response) => new URL(response.url()).pathname === `/api/${path}`)
  }

  // gives the status an API path answers from the page, with the token given or with none
  async apiStatus(path: string, token?: string): Promise<number> {
    return this.page.evaluate(async ([to, given]) => (await fetch(to, given ? { headers: { Authorization: `Bearer ${given}` } } : {})).status, [`api/${path}`, token] as const)
  }

  // gives the status and the type of a file the server serves
  async served(path: string): Promise<{ status: number; type: string | undefined }> {
    const response = await this.page.request.get(path)
    return { status: response.status(), type: response.headers()['content-type'] }
  }

  // saves what the page shows, for review, when SCREENSHOTS=1
  async shot(testInfo: TestInfo, name: string): Promise<void> {
    await shot(this.page, testInfo, name)
  }
}
