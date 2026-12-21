import type { Alert } from '@chade/daemon/alerts'
import { expect, test } from './fixtures.js'

const node: Alert = {
  reason: 'critical',
  severity: 'critical',
  ecosystem: 'Node.js',
  package: 'Node.js',
  version: '26.14.0',
  fixed: '26.15.1',
  ids: ['CVE-2026-143945'],
  summary: "Node.js: V8's JSON parser has a use-after-free",
  places: [{ system: 'windows', kind: 'runtime', label: String.raw`C:\Program Files\nodejs\node.exe`, running: ['process 4120'], command: 'winget upgrade --id OpenJS.NodeJS.LTS --exact' }],
}
const windows: Alert = {
  reason: 'exploited',
  severity: 'critical',
  ecosystem: 'Windows Update',
  package: '2026-12 .NET Framework Security Update',
  version: '',
  fixed: 'KB5137299',
  ids: ['CVE-2026-142748', 'CVE-2026-1'],
  summary: '.NET Framework Remote Code Execution Vulnerability',
  places: [{ system: 'windows', kind: 'system', label: 'Windows Update' }],
}

test('nothing to act on shows no count', async ({ repositories }) => {
  await expect(repositories.alertsButton).toBeHidden()
  await expect(repositories.alertsPanel).toBeHidden()
})

test('the header counts what needs an action now, and opens it in a panel, until a check finds it done @layout', async ({ repositories }, testInfo) => {
  await repositories.giveAlerts([windows, node, ...['1', '2', '3'].map((version) => ({ ...node, version }))])
  await repositories.refreshButton.click()
  await expect(repositories.alertsButton).toHaveText('5 alerts')
  await expect(repositories.alertsPanel).toBeHidden()
  await repositories.alertsButton.click()
  await expect(repositories.alertItems).toHaveCount(5)
  await expect(repositories.alertItems.nth(0)).toHaveText(/Security Update.*used in attacks.*install KB5137299 with Windows Update.*CVE-2026-142748 and 1 more/)
  await expect(repositories.alertItems.nth(1)).toHaveText(/Node\.js 26\.14\.0.*critical.*update to 26\.15\.1.*CVE-2026-143945.*node\.exe.*running.*winget upgrade/)
  expect(await repositories.fitsWidth()).toBe(true)
  await repositories.shot(testInfo, 'alerts')
  await repositories.press('Escape')
  await expect(repositories.alertsPanel).toBeHidden()
  await repositories.alertsButton.click()
  await repositories.checkAgain.click()
  await expect(repositories.alertsButton).toBeHidden()
  await expect(repositories.alertsPanel).toBeHidden()
})

test('the panel leads to every finding, and leaves', async ({ repositories }) => {
  await repositories.giveAlerts([node])
  await repositories.refreshButton.click()
  await expect(repositories.alertsButton).toHaveText('1 alert')
  await repositories.alertsButton.click()
  await repositories.allFindings.click()
  await repositories.expectAddress(/#security$/)
  await expect(repositories.alertsPanel).toBeHidden()
})

test('the name of an alert opens the tab it is on, filtered on its advisory, whatever the page showed before', async ({ security }) => {
  await security.giveAlerts([windows, node])
  await security.refreshButton.click()
  await security.tab('Images').click()
  await security.alertsButton.click()
  await security.alertName('Node.js 26.14.0').click()
  await expect(security.alertsPanel).toBeHidden()
  await expect(security.tab('Runtimes')).toHaveAttribute('aria-selected', 'true')
  await expect(security.filter).toHaveValue('CVE-2026-143945')
  await expect(security.labels).toHaveText([/node\.exe$/])
  await security.alertsButton.click()
  await security.alertName('2026-12 .NET Framework Security Update').click()
  await expect(security.tab('System')).toHaveAttribute('aria-selected', 'true')
  await expect(security.labels).toHaveText(['Windows Update'])
})
