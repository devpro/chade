import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// wraps the bundled Docs page, its page list and current section headings
export class DocsPage extends AppPage {
  readonly pages: Locator
  readonly article: Locator
  readonly title: Locator
  readonly headings: Locator
  readonly images: Locator
  readonly noteTitles: Locator

  constructor(page: Page) {
    super(page)
    this.pages = page.getByRole('navigation', { name: 'Documentation' }).getByRole('link')
    this.article = page.locator('#docs-page')
    this.title = this.article.locator('h1')
    this.headings = page.getByRole('navigation', { name: 'On this page' }).getByRole('link')
    this.images = this.article.locator('img')
    this.noteTitles = this.article.locator('blockquote strong')
  }

  // opens the Docs page using the sign-in URL
  async signIn(url: string): Promise<void> {
    await this.page.goto(url.replace('#', '#docs?'))
    await expect(this.title).toBeVisible()
  }

  async open(title: string): Promise<void> {
    await this.pages.filter({ hasText: title }).click()
    await expect(this.pages.filter({ hasText: title })).toHaveAttribute('aria-current', 'page')
  }

  heading(text: string): Locator {
    return this.article.getByRole('heading', { name: text, exact: true })
  }

  // locates a link inside the current documentation page by label
  link(name: string, exact = false): Locator {
    return this.article.getByRole('link', { name, exact })
  }

  // locates the code block inside a numbered step by zero-based index
  stepCode(index: number): Locator {
    return this.article.locator('ol > li').nth(index).locator('pre')
  }

  // locates an inline code cell inside a documentation table by exact text
  cellCode(text: string): Locator {
    return this.article.locator('td code', { hasText: new RegExp(`^${text.replaceAll('.', String.raw`\.`)}$`) })
  }
}
