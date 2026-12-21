import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, TestInfo } from '@playwright/test'

export const SCREENSHOT_DIR = fileURLToPath(new URL('./screenshots', import.meta.url))

// captures full-page screenshots prefixed by project name when SCREENSHOTS=1 so screen and theme variants sit side by side
export async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (process.env.SCREENSHOTS !== '1') return
  // hides the blinking caret so repeated captures of the same state stay identical
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${testInfo.project.name}--${name}.png`), fullPage: true, animations: 'disabled', caret: 'hide' })
}
