import { expect, test } from './fixtures.js'
import { CompliancePage } from './pages/CompliancePage.js'
import { RepositoryPage } from './pages/RepositoryPage.js'
import { SecurityPage } from './pages/SecurityPage.js'

test('the compliance opens on the scores of the whole machine, and the rules the least followed first @layout', async ({ repositories }, testInfo) => {
  await repositories.menu('Compliance').click()
  const compliance = repositories.as(CompliancePage)
  await compliance.expectAddress(/#compliance$/)
  await compliance.expectTitle('Compliance · Chade')
  await expect(compliance.scores).toHaveText([
    'Workstation45%5 of 11 checks compliant',
    'windows50%1 of 2 rules of the system',
    'wsl-ubuntu50%1 of 2 rules of the system',
    'Repositories42%1 of 3 follow every rule',
  ])
  await expect(compliance.titles).toHaveText(['Security updates', 'One copy of each tool', 'Firewall', 'Repository packages', 'Non-root images', 'Shared pipelines'])
  await expect(compliance.state('Security updates')).toHaveText('0 of 2 systems')
  await expect(compliance.state('Firewall')).toHaveText('Compliant')
  // never counts an unknown repository as a compliant one
  await expect(compliance.state('Non-root images')).toHaveText('1 of 3 repositories')
  await expect(compliance.content).toContainText('git cannot list the files')
  await compliance.open('Security updates')
  await expect(compliance.checks('Security updates')).toHaveText([/^wsl-ubuntuapt/, /^windowsUnknown/])
  await compliance.open('Non-root images')
  await expect(compliance.checks('Non-root images')).toHaveText([/^cleanwsl-ubuntu.*sets no user.*runs as root$/, /^historyUnknown/])
  await expect(compliance.passed('Non-root images')).toHaveText('Compliant: ahead')
  // gives the jobs left to share in a compliant repository too
  await compliance.open('Shared pipelines')
  await expect(compliance.checks('Shared pipelines')).toHaveText([/^history.*the job build/, /^cleanCompliant.*the job test/])
  await compliance.shot(testInfo, 'compliance')
  // keeps the rule open when the page reads again
  await compliance.refreshButton.click()
  await expect(compliance.passed('Non-root images')).toBeVisible()
})

test('the compliance gives the score of each repository, and one system alone, which the address keeps @layout', async ({ repositories }, testInfo) => {
  await repositories.menu('Compliance').click()
  const compliance = repositories.as(CompliancePage)
  await compliance.view('Repositories').click()
  await expect(compliance.titles).toHaveText(['history', 'clean', 'ahead'])
  await expect(compliance.state('clean')).toHaveText('33%, 1 of 3 rules')
  await expect(compliance.state('ahead')).toHaveText('100%, 2 of 2 rules')
  await compliance.open('clean')
  await expect(compliance.checks('clean')).toHaveText([/^Non-root images.*runs as root$/, /^Repository packages/])
  await expect(compliance.passed('clean')).toHaveText('Compliant: Shared pipelines')
  await compliance.shot(testInfo, 'compliance-repositories')
  await compliance.system('windows').click()
  await expect(compliance.content).toHaveText('Nothing to compare')
  await compliance.view('Rules').click()
  await expect(compliance.state('Security updates')).toHaveText('Unknown')
  await compliance.expectAddress(/#compliance\?system=windows$/)
  await compliance.reload()
  await expect(compliance.titles).toHaveText(['Security updates', 'Firewall'])
  // keeps the scores of the whole machine
  await expect(compliance.scores).toHaveCount(4)
})

test('a rule leads to the repository, or to the page that gives its detail', async ({ repositories }) => {
  await repositories.menu('Compliance').click()
  const compliance = repositories.as(CompliancePage)
  await compliance.open('Repository packages')
  await compliance.link('Repository packages', 'clean').click()
  const security = repositories.as(SecurityPage)
  await expect(security.labels).toHaveText(['~/repos/portal/node_modules'])
  await security.goBack()
  await compliance.open('Security updates')
  await compliance.link('Security updates', 'windows').click()
  await expect(security.labels).toHaveText(['Windows Update'])
  await security.goBack()
  await compliance.open('Shared pipelines')
  await compliance.link('Shared pipelines', 'history').click()
  await repositories.as(RepositoryPage).expectOpen('history')
})
