import { expect, test } from './fixtures.js'
import { RepositoriesPage } from './pages/RepositoriesPage.js'
import { ReportPage } from './pages/ReportPage.js'

test('the top of the page opens the report, which says it measures, then shows what it measured', async ({ repositories }) => {
  await repositories.menu('Report').click()
  const report = repositories.as(ReportPage)
  await report.expectAddress(/#report$/)
  await expect(report.state).toHaveText('Measuring the machine, which can take a minute…')
  await expect(report.age).toHaveText('Measuring…')
  await report.expectMeasured()
  await expect(report.age).toHaveText('Read just now')
  // verifies leaving and returning to Report keeps the measured values without re-measuring
  const measured = await report.card('Memory').measure('RAM').textContent()
  await report.back()
  await expect(repositories.names.first()).toBeVisible()
  await repositories.menu('Report').click()
  await expect(report.card('Memory').measure('RAM')).toHaveText(measured ?? '')
  await expect(report.state).toHaveText(/^Measured /)
})

test('the report shows each thing measured with its sizes, and what to clean with its commands @layout', async ({ report }, testInfo) => {
  await expect(report.titles).toHaveText(['Windows disk', 'Memory', 'Caches'])
  await expect(report.tabs).toHaveText(['windows32', 'wsl-ubuntu41'])
  await expect(report.tab('windows')).toHaveAttribute('aria-selected', 'true')
  await expect(report.age).toHaveText('Read just now')
  await expect(report.summary).toHaveText('2 sections with something to clean')
  const disk = report.card('Windows disk')
  await expect(disk.card).toHaveClass(/todo/)
  await expect(disk.measure('C:')).toContainText('615.8 GB used of 1.0 TB, 406.3 GB free')
  await expect(disk.measure('Ubuntu disk image')).toContainText('352.5 GB')
  // renders advice sentences as prose and indented commands as copyable command lines
  await expect(disk.advice).toHaveText(['Ubuntu uses 275.9 GB of an image of 352.5 GB on C:, so 76.6 GB come back once trimmed and compacted:', 'Then, from an administrator prompt on Windows:'])
  await expect(disk.commands).toHaveText(['sudo fstrim -av', 'wsl --shutdown', 'diskpart', /^select vdisk file=/, 'attach vdisk readonly', 'compact vdisk', 'detach vdisk', 'exit'])
  // wraps long commands inside the card without horizontal overflow
  expect(await report.overflow(disk.card)).toBeLessThanOrEqual(0)
  await expect(disk.guide).toHaveAttribute('href', '#docs?name=cleanup&at=disk-image-compaction')
  await expect(report.card('Memory').measure('RAM')).toContainText('50.1 GB used of 68.1 GB')
  await report.shot(testInfo, 'report-windows')
  await report.showSystem('wsl-ubuntu')
  await expect(report.titles).toHaveText(['Memory', 'Docker', 'Journal', 'Repositories'])
  await expect(report.summary).toHaveText('1 section with something to clean')
  await expect(report.card('Docker').advice).toHaveText([
    '22.5 GB of untagged images, left by rebuilds, are unused, and removed with:',
    '8.5 GB of tagged images are unused and older than a week, and removed with:',
  ])
  await expect(report.card('Docker').commands).toHaveText(['docker image prune -f', 'docker image prune -a --filter until=168h -f'])
  await expect(report.card('Docker').guide).toHaveAttribute('href', '#docs?name=cleanup&at=docker-data')
  const memory = report.card('Memory')
  await expect(memory.card).not.toHaveClass(/todo/)
  // places short non-byte values inline and longer details below their label
  await expect(memory.sizes).toHaveText(['', '0 B used of 12.9 GB', '1.2 GB', '1.1 GB', '2.3 GB', '410.0 MB'])
  await expect(memory.bars).toHaveCount(2)
  // omits comparison bars when a section has only one byte measure
  await expect(report.card('Journal').bars).toHaveCount(0)
  await expect(memory.guide).toHaveCount(0)
  await expect(report.card('Repositories').labels).toHaveText(['3 repositories', '~/repos/chade', '~/repos/istarci', '~/repos/notes'])
  await report.shot(testInfo, 'report')
})

test('each command of the report has a button that copies it', async ({ report }) => {
  await report.allowClipboard()
  const disk = report.card('Windows disk')
  await disk.copy('sudo fstrim -av').click()
  await expect(disk.copied).toBeVisible()
  expect(await report.clipboard()).toBe('sudo fstrim -av')
})

test('the report and the repositories open on the system chosen last on either page', async ({ report }) => {
  const repositories = report.as(RepositoriesPage)
  await report.showSystem('wsl-ubuntu')
  await report.back()
  await expect(repositories.tab('wsl-ubuntu')).toHaveAttribute('aria-selected', 'true')
  await repositories.showSystem('windows')
  await repositories.menu('Report').click()
  await expect(report.tab('windows')).toHaveAttribute('aria-selected', 'true')
})

test('Measure measures again, and Refresh reads the saved report without measuring', async ({ report }) => {
  await report.showSystem('wsl-ubuntu')
  const ram = report.card('Memory').measure('RAM')
  const reads = report.reads()
  // keeps the report as measured when the tab regains focus while other pages refresh
  await report.comeBack()
  await report.refresh()
  await expect.poll(() => reads).toEqual(['saved'])
  await expect(report.state).toHaveText(/^Measured /)
  const before = await ram.textContent()
  await report.measure.click()
  await expect(report.state).toHaveText('Measuring the machine, which can take a minute…')
  await expect(report.measure).toBeDisabled()
  await expect(report.state).toHaveText(/^Measured /)
  await expect(report.measure).toBeEnabled()
  await expect(ram).not.toHaveText(before ?? '')
  expect(reads).toEqual(['saved', 'measured'])
})

test('the report opened by its address names the machine at once, and without the address that signs in says how to sign in', async ({ app, server }) => {
  const report = app.as(ReportPage)
  // delays the measure, so that the test sees the page while it measures
  await report.slowDown('report*', 600)
  await report.visit(server.url.replace('#', '#report?'))
  await expect(report.machineName).toHaveText('E2E-PC')
  await expect(report.state).toHaveText('Measuring the machine, which can take a minute…')
  await report.expectMeasured()
  await report.forgetSignIn()
  await report.reload()
  await expect(report.message).toHaveText(/^Not signed in\./)
  await expect(report.titles).toHaveCount(0)
})
