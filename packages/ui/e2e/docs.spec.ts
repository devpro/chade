import { expect, test } from './fixtures.js'
import { DocsPage } from './pages/DocsPage.js'

test('the documentation shows the pages of the repository, with tables, code and the headings of the page @layout', async ({ docs }, testInfo) => {
  await expect(docs.pages).toHaveText(['User guide', 'Installation', 'Commands', 'Configuration', 'Web interface', 'Compliance', 'System clean-up', 'Packages and images', 'Inventory', 'Provisioning', 'Organization', 'Linux, Windows and WSL', 'Contributor guide'])
  await expect(docs.title).toHaveText('Chade')
  await expect(docs.machineName).toHaveText('E2E-PC')
  await expect(docs.headings.first()).toHaveText('Requirements')
  // verifies numbered list steps keep nested code blocks and tables render their cells
  await expect(docs.stepCode(0)).toHaveText('npm install --global @devprofr/chade')
  // omits remote images so bundled docs load nothing from external sites
  await expect(docs.images).toHaveCount(0)
  await docs.shot(testInfo, 'docs')
  await docs.headings.filter({ hasText: 'Documentation' }).click()
  await docs.expectAddress(/#docs\?at=documentation$/)
  await expect(docs.heading('Documentation')).toBeInViewport()
  await docs.open('Configuration')
  await expect(docs.cellCode('store')).toBeVisible()
})

test('a link to another page of the documentation opens it in the interface, at the heading it names', async ({ docs }) => {
  await docs.link('Web interface', true).click()
  await docs.expectAddress(/#docs\?name=web-interface$/)
  await expect(docs.title).toHaveText('Web interface')
  await docs.link('daily run').first().click()
  await docs.expectAddress(/#docs\?name=web-interface&at=daily-runs$/)
  await expect(docs.heading('Daily runs')).toBeInViewport()
  await docs.link('system clean-up').first().click()
  await expect(docs.title).toHaveText('System clean-up')
  await expect(docs.pages.filter({ hasText: 'System clean-up' })).toHaveAttribute('aria-current', 'page')
  await docs.open('Contributor guide')
  await expect(docs.title).toHaveText('Contributor guide')
  await docs.expectTitle('Contributor guide · Chade')
  // renders GitHub alert syntax as a titled note block
  await expect(docs.noteTitles.first()).toHaveText('Note')
  await docs.goBack()
  await expect(docs.title).toHaveText('System clean-up')
})

test('what the report advises links to its step in the documentation', async ({ report }) => {
  // delays ping so scrolling to the heading happens only after the section becomes visible
  await report.slowDown('ping', 100)
  await report.card('Windows disk').guide.click()
  const docs = report.as(DocsPage)
  await expect(docs.title).toHaveText('System clean-up')
  await expect(docs.heading('Disk image compaction')).toBeInViewport()
})

test('the provisioning page says how to install, detect, configure and use Puppet, and update its module', async ({ docs }, testInfo) => {
  await docs.open('Provisioning')
  await expect(docs.headings).toHaveText(['How it works', 'Install', 'Detect', 'Configure', 'Use', 'Update the module', 'IstarCI', 'Files', 'Develop the module', 'Ansible later'])
  await expect(docs.cellCode('provisioning.linux.profiles')).toBeVisible()
  await docs.shot(testInfo, 'docs-provisioning')
})
