import { expect, test } from './fixtures.js'
import { LogsPage } from './pages/LogsPage.js'

test('the logs show the steps of the jobs, the newest first, and one job alone when chosen @layout', async ({ repositories }, testInfo) => {
  await repositories.menu('Logs').click()
  const logs = repositories.as(LogsPage)
  await expect(logs.lines).toHaveText(['image 1 of 58: node:24, 1.1 GB', 'started', 'failed after 1 min 0 s: no registry answered', 'started'])
  await expect(logs.failures).toHaveCount(1)
  await logs.shot(testInfo, 'logs')
  await logs.job('scan').click()
  await expect(logs.lines).toHaveText(['image 1 of 58: node:24, 1.1 GB', 'started'])
  await logs.expectAddress(/#logs\?job=scan$/)
  await logs.reload()
  await expect(logs.lines).toHaveCount(2)
})
