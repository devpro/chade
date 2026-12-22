import { join } from 'node:path'
import { expect, test } from './fixtures.js'
import { UpdatesPage } from './pages/UpdatesPage.js'

test('the packages with a newer version show at once, those that fix a vulnerability first @layout', async ({ updates }, testInfo) => {
  await expect(updates.tabs).toHaveText(['Packages2', 'Images1', 'Tools3', 'Unknown1'])
  await expect(updates.names).toHaveText(['lodash', 'typescript'])
  const lodash = updates.update('lodash')
  await expect(lodash.badges).toHaveText(['fixes 2 vulnerabilities', 'patch'])
  await lodash.open()
  await expect(lodash.users).toHaveText(['clean', 'history'])
  await expect(lodash.commands).toHaveText(['npm install lodash@4.17.21', 'npm install lodash@4.17.21'])
  expect(await updates.fitsWidth()).toBe(true)
  await updates.shot(testInfo, 'updates-packages')
  await updates.chip('major').click()
  await expect(updates.names).toHaveText(['typescript'])
  // persists the active filter in the URL so reloading preserves it
  await updates.expectAddress(/tab=packages&change=major$/)
  await updates.reload()
  await expect(updates.names).toHaveText(['typescript'])
  await updates.chip('major').click()
  await updates.expectAddress(/tab=packages$/)
  await updates.filter.fill('history')
  await expect(updates.names).toHaveText(['lodash'])
})

test('the images, the tools and what is unknown have their tabs', async ({ updates }, testInfo) => {
  await updates.open('Images')
  await expect(updates.update('node').badges).toHaveText(['rebuilt'])
  await updates.open('Tools')
  await expect(updates.tools).toHaveText(['flux', 'trivy', 'trivy'])
  await expect(updates.lines.last()).toContainText('8 apt packages to upgrade')
  await expect(updates.tool(0).release('2.10.1')).toHaveAttribute('href', 'https://github.com/fluxcd/flux2/releases/tag/v2.10.1')
  await expect(updates.tool(1).copy(/^Copy sudo apt update/)).toBeVisible()
  await updates.shot(testInfo, 'updates-tools')
  await updates.alsoUpToDate.click()
  await expect(updates.tools).toHaveText(['flux', 'trivy', 'trivy', 'terraform'])
  await updates.open('Unknown')
  await expect(updates.problems).toHaveText(['private/app:1.0 in history: docker.io answered 401'])
})

test('Tools warns of a package on hold, and gives how to remove the copies of a tool @layout', async ({ updates }, testInfo) => {
  await updates.open('Tools')
  await expect(updates.held).toHaveText(['terraform1.17.2-1 → 1.17.3-1on hold, so apt does not upgrade itsudo apt-mark unhold terraform'])
  await expect(updates.copies).toContainText('1 tool has several copies')
  await expect(updates.copyLines.first()).toBeHidden()
  await updates.toggleCopies()
  await expect(updates.copyLines).toHaveText(['0.76.1/home/e2e/.local/bin/trivyrunsPuppet installs it', '0.75.0/usr/bin/trivysudo apt remove trivy'])
  expect(await updates.fitsWidth()).toBe(true)
  await updates.shot(testInfo, 'updates-copies')
  // keeps the list open when the page draws again
  await updates.alsoUpToDate.click()
  await expect(updates.copyLines.first()).toBeVisible()
})

test('one button writes the newer versions of Puppet into the data, and the page gives the commands', async ({ updates }, testInfo) => {
  await updates.open('Tools')
  const puppet = updates.provisioning
  await expect(puppet.line).toHaveText(/^Puppet 8\.34\.0, module 0\.1\.0, last run 2 hours ago, unchanged$/)
  await expect(puppet.line).toHaveAttribute('title', /^Command: puppet\nModules: \/home\/e2e\/\.puppetlabs\/etc\/code\/modules\nLast run: /)
  await expect(puppet.panel).not.toContainText('The PATH does not have puppet')
  const managed = updates.tool(2)
  await expect(managed.source).toContainText('Puppet')
  await expect(managed.update).toBeEmpty()
  await expect(updates.tool(1).row).toContainText('another copy runs')
  await expect(puppet.panel).toContainText('IstarCI tip: Puppet does not manage /usr/local/bin/gitleaks, which IstarCI runs')
  // gives the line of the newer module, which chade does not run
  await expect(puppet.panel).toContainText('The module 0.1.2 is released, and this line installs it:')
  await expect(puppet.commands.first()).toHaveText('curl -fsSL https://raw.githubusercontent.com/devpro/puppet-workstation/v0.1.2/scripts/install.sh | bash')
  await updates.shot(testInfo, 'updates-puppet')
  await puppet.write('Write 1 newer version and the profiles into the data')
  await expect(puppet.panel).toContainText('trivy 0.76.2, the profiles base, security written to /home/e2e/store/E2E-PC/wsl-ubuntu/provisioning/puppet.yaml')
  await expect(puppet.commands).toHaveText([/^curl -fsSL /, /^puppet apply --noop /, /^puppet apply --hiera_config /])
  await expect(puppet.writeButtons).toHaveCount(0)
  await expect(managed.row).toContainText('The data asks for 0.76.2')
  await updates.shot(testInfo, 'updates-puppet-written')
})

test('a data that Puppet does not read gets its hiera.yaml from one button', async ({ app, server }, testInfo) => {
  const updates = app.as(UpdatesPage)
  await updates.signIn(server.url, 'windows')
  await updates.open('Tools')
  const puppet = updates.provisioning
  await expect(puppet.panel).toContainText('Puppet does not read the data, as hiera.yaml is missing beside it')
  await expect(puppet.panel).not.toContainText('is released')
  // gives the full path in the commands, and how to put Puppet on the PATH, because a new Command Prompt does not find it
  await expect(puppet.panel).toContainText(String.raw`The PATH does not have puppet: add C:\Ruby32-x64\bin to the PATH`)
  await expect(puppet.commands).toHaveText([/^C:\\Ruby32-x64\\bin\\puppet\.bat apply --noop /, /^C:\\Ruby32-x64\\bin\\puppet\.bat apply --hiera_config /])
  await updates.shot(testInfo, 'updates-puppet-unread')
  await puppet.write('Write hiera.yaml')
  await expect(puppet.panel).toContainText('hiera.yaml written, so that Puppet reads /home/e2e/store/E2E-PC/windows/provisioning/puppet.yaml')
  await expect(puppet.panel).not.toContainText('does not read the data')
  await expect(puppet.writeButtons).toHaveCount(0)
})

test('the page of a repository shows its technologies and links to its own updates', async ({ repository, server }, testInfo) => {
  await repository.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'clean'))
  await repository.expectOpen('clean')
  await expect(repository.technologies).toHaveText(['Node.js', 'Terraform', 'Docker'])
  const link = repository.updatesLink('3 updates')
  await expect(link).toHaveClass(/fixes/)
  await repository.shot(testInfo, 'repository-technologies')
  await link.click()
  const updates = repository.as(UpdatesPage)
  await expect(updates.tabs.first()).toHaveText('Packages2')
  await updates.update('lodash').open()
  await expect(updates.update('lodash').commands).toHaveCount(1)
  await updates.repositoryChip('clean').click()
  await updates.expectNotAddress(/repository=/)
  await expect(updates.update('lodash').commands).toHaveCount(2)
})

test('Check asks the registries again behind the page', async ({ updates }) => {
  await updates.check.click()
  await expect(updates.state).toHaveText(/^Asking the registries/)
  await expect(updates.state).toHaveText(/^Checked /)
  await expect(updates.age).toHaveText('Read just now')
})
