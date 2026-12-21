import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// wraps the repository search dialog opened with the t shortcut
export class Finder extends AppPage {
  readonly dialog: Locator
  readonly input: Locator
  readonly options: Locator
  readonly names: Locator
  readonly selected: Locator
  readonly selectedName: Locator
  readonly note: Locator

  constructor(page: Page) {
    super(page)
    this.dialog = page.getByRole('dialog', { name: 'Open a repository' })
    this.input = this.dialog.getByRole('combobox')
    this.options = this.dialog.getByRole('option')
    this.names = this.dialog.locator('.finder-name')
    this.selected = this.dialog.getByRole('option', { selected: true })
    this.selectedName = this.selected.locator('.finder-name')
    this.note = this.dialog.getByRole('status')
  }

  async open(): Promise<void> {
    await this.page.keyboard.press('t')
    await expect(this.input).toBeFocused()
    await expect(this.input).toHaveValue('')
  }

  // tells whether the page keeps Ctrl+T from the browser, which opens a tab with it
  async takesCtrlT(): Promise<boolean> {
    return this.page.evaluate(() => !document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', ctrlKey: true, cancelable: true })))
  }
}
