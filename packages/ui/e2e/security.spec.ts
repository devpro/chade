import { join } from 'node:path'
import { expect, test } from './fixtures.js'
import { DocsPage } from './pages/DocsPage.js'
import { SecurityPage } from './pages/SecurityPage.js'

test('the top of the page opens the security page, on the last scan', async ({ repositories }) => {
  await repositories.menu('Security').click()
  const security = repositories.as(SecurityPage)
  await security.expectAddress(/#security$/)
  await expect(repositories.menu('Security')).toHaveAttribute('aria-current', 'page')
  await expect(security.state).toHaveText(/^Scanned /)
  await expect(security.age).toHaveText('Read 2 hours ago')
})

test('the malicious packages show above a tab for each kind of place, each place by its worst finding, opened on its packages @layout', async ({ security }, testInfo) => {
  // displays malicious packages above every tab with their location to remove
  await expect(security.alert).toHaveText(['@zalastax/nolb-_extri 1.0.0MAL-2025-10000in ~/repos/portal/node_modules, wsl-ubuntu'])
  // opens on the first tab with something to show, the updates of the systems first, the scanners counting what is missing
  await expect(security.tabs).toHaveText(['System2', 'Runtimes1', 'Repositories2', 'Installed1', 'Caches1', 'Images1', 'Accepted1', 'Scanners2'])
  await expect(security.tab('System')).toHaveAttribute('aria-selected', 'true')
  await security.tab('Repositories').click()
  await expect(security.levels).toHaveText(['malicious1', 'critical2', 'high2', 'medium1', 'low0', 'unknown1', 'unused1'])
  // orders most critical places first, omitting repeated kind labels and showing system when mixed
  await expect(security.labels).toHaveText(['~/repos/portal/node_modules', '~/repos/infra/.terraform'])
  const portal = security.place('~/repos/portal/node_modules')
  await expect(portal.meta).toHaveText('wsl-ubuntu · 371 packages')
  await expect(portal.badges).toHaveText(['1 malicious', '1 critical', '1 high', '1 medium'])
  await expect(portal.packages).toHaveCount(0)
  await portal.open()
  // groups findings by package version with malicious packages first and fix versions shown
  await expect(portal.names).toHaveText(['@zalastax/nolb-_extri 1.0.0', 'next 15.3.2', 'lodash 4.17.15'])
  await expect(portal.fixes).toHaveText(['remove it', 'update to 15.3.6', 'update to 4.17.21'])
  await expect(portal.advisories(2)).toHaveText(['highGHSA-35jh-r3h4-6jhmCommand Injection in lodash', 'mediumGHSA-29mw-wpgm-hmr9Regular Expression Denial of Service (ReDoS) in lodash'])
  // names detecting scanners only when another scanner missed the finding, as OSV alone detects malicious packages
  await expect(portal.tools).toHaveText(['only osv-scanner'])
  await expect(portal.advisory('MAL-2025-10000')).toHaveAttribute('href', 'https://osv.dev/vulnerability/MAL-2025-10000')
  // shows the place removal command for critical packages in unused folders
  const infra = security.place('~/repos/infra/.terraform')
  await expect(infra.badges).toHaveText(['1 critical', '1 high', '1 unknown', 'unused · 412.0 MB'])
  await infra.open()
  await expect(infra.clean).toHaveText('Nothing uses it: no commit, no change and no install for 94 days. Removing it ends its 3 finding(s), 412.0 MB.rm -rf /home/e2e/repos/infra/.terraform')
  // keeps the page within viewport width regardless of path or summary length
  expect(await security.fitsWidth()).toBe(true)
  await security.shot(testInfo, 'security')
})

test('the page of a repository links to the findings of what it installed, which the page shows alone until let go', async ({ repository, server }, testInfo) => {
  await repository.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'clean'))
  await repository.expectOpen('clean')
  const link = repository.findingsLink('1 malicious package, 3 vulnerabilities')
  await expect(link).toHaveClass(/bad/)
  await expect(link).toHaveAttribute('title', '1 critical, 1 high, 1 medium')
  await repository.shot(testInfo, 'repository-findings')
  await link.click()
  const security = repository.as(SecurityPage)
  await security.expectAddress(/#security\?system=wsl-ubuntu&repository=/)
  await expect(security.tabs).toHaveText(['System0', 'Runtimes0', 'Repositories1', 'Installed0', 'Caches0', 'Images0', 'Accepted0', 'Scanners2'])
  await expect(security.labels).toHaveText(['~/repos/portal/node_modules'])
  await security.repositoryChip('clean').click()
  await security.expectNotAddress(/repository=/)
  await expect(security.labels).toHaveText(['~/repos/portal/node_modules', '~/repos/infra/.terraform'])
})

test('the system tab gives each security update that a system has not installed, with the CVEs it fixes, which the filter finds', async ({ security }, testInfo) => {
  await expect(security.labels).toHaveText(['Windows Update', 'apt'])
  const windows = security.place('Windows Update')
  await expect(windows.badges).toHaveText(['1 critical', '1 high', '1 medium'])
  await windows.open()
  // gives one row for each update, as installing it fixes every CVE it names
  await expect(windows.names).toHaveText(['2026-12 .NET Framework Security Update', '2026-12 Security Update (26300.10248)'])
  await expect(windows.fixes).toHaveText(['install KB5137299', 'install KB5135566'])
  await expect(windows.advisory('CVE-2026-142748')).toHaveAttribute('href', 'https://msrc.microsoft.com/update-guide/vulnerability/CVE-2026-142748')
  // gives the pocket of an apt update, as apt names no advisory
  const apt = security.place('apt')
  await expect(apt.notes).toHaveText(['the package lists are 10 days old, so a newer update is not known: sudo apt update reads them again'])
  await apt.open()
  await expect(apt.names).toHaveText(['libssl3t64 3.0.13-0ubuntu3.6'])
  await expect(apt.fixes).toHaveText(['update to 3.0.13-0ubuntu3.7'])
  await expect(apt.advisories(0)).toHaveText(['A security update of noble-security'])
  await security.shot(testInfo, 'security-system')
  // finds a CVE by its name, with the update that fixes it
  await security.filter.fill('CVE-2026-142748')
  await expect(security.labels).toHaveText(['Windows Update'])
  await expect(windows.names).toHaveText(['2026-12 .NET Framework Security Update'])
})

test('the images tab gives the notes of each image, and the scanners tab each scanner of each system', async ({ security }, testInfo) => {
  await security.tab('Images').click()
  const registry = security.place('registry:2')
  await expect(registry.notes).toHaveText(['alpine 3.18.12 is past its end of life, so its packages get no more fixes'])
  await expect(registry.badges).toHaveText(['1 medium', 'unused · 25.4 MB'])
  await registry.open()
  await expect(registry.command).toHaveText('docker image rm registry:2')
  await security.shot(testInfo, 'security-images')
  await security.tab('Scanners').click()
  await expect(security.levels).toHaveCount(0)
  await expect(security.filter).toBeHidden()
  await expect(security.scanners).toHaveText([
    'wsl-ubuntu packagesosv-scanner 2.7.1trivy 0.76.2grype 0.122.1',
    'wsl-ubuntu imagesosv-scanner 2.7.1trivy 0.76.2grype 0.122.1',
    'windows packagesosv-scanner 2.7.0trivy 0.76.2grype: not installed',
    'wsl-ubuntu updatesapt',
    'windows updatesWindows UpdateMSRC',
    'wsl-ubuntu organizationchade.example.org',
  ])
  await expect(security.guide).toHaveAttribute('href', '#docs?name=scan&at=installing-the-scanners')
  await security.shot(testInfo, 'security-scanners')
  await security.guide.click()
  await expect(security.as(DocsPage).heading('Installing the scanners')).toBeInViewport()
})

test('an incident of a publisher shows what was installed during it, to check with the publisher', async ({ security }, testInfo) => {
  await security.tab('Repositories').click()
  await security.filter.fill('HCSEC-2026-64')
  await expect(security.labels).toHaveText(['~/repos/infra/.terraform'])
  const infra = security.place('~/repos/infra/.terraform')
  await infra.open()
  await expect(infra.names).toHaveText(['registry.terraform.io/hashicorp/aws 6.75.1'])
  await expect(infra.fixes).toHaveText(['check it with its publisher'])
  // names no scanner, because chade finds it by itself
  await expect(infra.tools).toHaveCount(0)
  await expect(infra.advisory('HCSEC-2026-64')).toHaveAttribute('href', 'https://discuss.hashicorp.com/t/78844')
  await security.shot(testInfo, 'security-incident')
})

test('what the organization accepts has its own tab, with its reason and its last day', async ({ security }, testInfo) => {
  await security.tab('Accepted').click()
  await expect(security.accepted).toHaveText(['highgithub.com/moby/go-archive 0.1.0CVE-2026-171062027-01-31No release of the tool has the fix yetregistry:2'])
  await expect(security.levels).toHaveCount(0)
  await expect(security.filter).toBeHidden()
  expect(await security.fitsWidth()).toBe(true)
  await security.shot(testInfo, 'security-accepted')
  await security.system('windows').click()
  await expect(security.empty).toHaveText('Nothing accepted here')
})

test('the system, the levels, unused and the filter narrow the places', async ({ security }, testInfo) => {
  await security.system('windows').click()
  await expect(security.system('windows')).toHaveAttribute('aria-pressed', 'true')
  await expect(security.tabs).toHaveText(['System1', 'Runtimes1', 'Repositories0', 'Installed1', 'Caches0', 'Images0', 'Accepted0', 'Scanners2'])
  await expect(security.alert).toHaveCount(0)
  await security.tab('Installed').click()
  // omits the system label on individual places when filtered to a single system
  await expect(security.place(String.raw`%USERPROFILE%\AppData\Roaming\npm\node_modules`).meta).toHaveText('748 packages')
  await security.system('All systems').click()
  await security.tab('Repositories').click()
  // toggles level chips from single-select on first click, additive on subsequent clicks, back to all on deselect
  await security.level('critical').click()
  await expect(security.level('critical')).toHaveAttribute('aria-pressed', 'true')
  await expect(security.place('~/repos/portal/node_modules').badges).toHaveText(['1 critical'])
  await expect(security.tabs).toHaveText(['System1', 'Runtimes1', 'Repositories2', 'Installed1', 'Caches0', 'Images0', 'Accepted1', 'Scanners2'])
  await security.level('high').click()
  await security.tab('Caches').click()
  await expect(security.labels).toHaveText(['~/.nuget/packages'])
  await security.tab('Repositories').click()
  // filters down to unused places holding critical packages
  await security.level('unused').click()
  await expect(security.labels).toHaveText(['~/repos/infra/.terraform'])
  await security.shot(testInfo, 'security-filtered')
  await security.level('high').click()
  await security.level('critical').click()
  await expect(security.pressedLevels).toHaveText(['unused1'])
  await security.level('unused').click()
  // matches text filters against place names, package names and advisories while narrowing displayed packages
  await security.filter.fill('lodash')
  await expect(security.labels).toHaveText(['~/repos/portal/node_modules'])
  await security.place('~/repos/portal/node_modules').open()
  await expect(security.place('~/repos/portal/node_modules').names).toHaveText(['lodash 4.17.15'])
  await security.filter.fill('GO-2026-6859')
  await expect(security.labels).toHaveText(['~/repos/infra/.terraform'])
  await security.filter.fill('nothing like it')
  await expect(security.empty).toHaveText('Nothing here with these filters')
})

test('Scan reads the disk again behind the page, and says it is scanning until it is done', async ({ security }) => {
  await security.scan.click()
  await expect(security.state).toHaveText('Scanning the disk, which takes minutes, and waits first while the machine is busy…')
  await expect(security.scan).toBeDisabled()
  await expect(security.state).toHaveText(/^Scanned /)
  await expect(security.scan).toBeEnabled()
  await expect(security.age).toHaveText('Read just now')
})

test('a command is copied whole', async ({ security }) => {
  await security.allowClipboard()
  await security.tab('Repositories').click()
  const infra = security.place('~/repos/infra/.terraform')
  await infra.open()
  await infra.copy('rm -rf /home/e2e/repos/infra/.terraform').click()
  await expect(infra.copied).toBeVisible()
  expect(await security.clipboard()).toBe('rm -rf /home/e2e/repos/infra/.terraform')
})
