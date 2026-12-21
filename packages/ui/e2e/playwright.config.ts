import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'

// picks an ephemeral port unless E2E_PORT is set so runs never collide with a developer's chade ui,
// storing it in env so Playwright workers read the same server
if (!process.env.E2E_PORT) {
  const script = "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close() })"
  process.env.E2E_PORT = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }).trim()
}
const port = process.env.E2E_PORT
const baseURL = `http://127.0.0.1:${port}`
// points to the temp JSON file where serve.ts writes its sign-in URL and fixture paths for tests to read
process.env.E2E_STATE ??= join(tmpdir(), `chade-e2e-${port}.json`)

// models the two target displays (1920x1200 and 2560x1440 at 125% Windows scaling, giving 1536x960 and 2048x1152 CSS pixels)
const screen1536 = { ...devices['Desktop Chrome'], viewport: { width: 1536, height: 960 }, deviceScaleFactor: 1.25 }
const screen2048 = { ...devices['Desktop Chrome'], viewport: { width: 2048, height: 1152 }, deviceScaleFactor: 1.25 }

// adds wide-screen and dark-theme @layout runs only when capturing review screenshots, because width and theme change styles alone
const screenshots = process.env.SCREENSHOTS === '1'

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  // disables full parallelism because tests mutate repositories served by the single server instance
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  outputDir: fileURLToPath(new URL('./test-results', import.meta.url)),
  use: {
    baseURL,
    colorScheme: 'light',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node --import tsx e2e/serve.ts',
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    url: baseURL,
    // refuses any pre-existing server because it would not serve this run's fixture repositories
    reuseExistingServer: false,
    // shuts down gracefully with SIGTERM so serve.ts removes its temporary fixture repositories
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
  projects: [
    { name: 'screen-1536', use: screen1536 },
    ...(screenshots
      ? [
          { name: 'screen-2048', grep: /@layout/, use: screen2048 },
          { name: 'screen-1536-dark', grep: /@layout/, use: { ...screen1536, colorScheme: 'dark' as const } },
        ]
      : []),
  ],
})
