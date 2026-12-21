import { expect, test } from './fixtures.js'
import { StorePage } from './pages/StorePage.js'

test('the top of the page opens the store and marks it, and returns to the repositories', async ({ repositories }) => {
  // verifies system tabs list only repository systems and exclude the store
  await expect(repositories.tabs).toHaveCount(3)
  await expect(repositories.menu('Repositories')).toHaveAttribute('aria-current', 'page')
  // verifies the browser tab title reflects the active page
  await repositories.expectTitle('Repositories · Chade')
  await repositories.menu('Store').click()
  await repositories.expectTitle('Store · Chade')
  await expect(repositories.menu('Store')).toHaveAttribute('aria-current', 'page')
  await expect(repositories.menu('Repositories')).not.toHaveAttribute('aria-current', 'page')
  const store = repositories.as(StorePage)
  await store.expectOpen()
  await store.expectAddress(/#store$/)
  await store.toRepositories()
  await expect(repositories.names.first()).toBeVisible()
})

test('without a store in the configuration, the page names the command that sets one @layout', async ({ repositories }, testInfo) => {
  const store = repositories.as(StorePage)
  await store.withoutStore()
  await repositories.menu('Store').click()
  await expect(store.empty).toHaveText(/^No store yet\. The chade config set store <path> command/)
  await expect(store.path).toHaveText('')
  await expect(store.machines).toHaveCount(0)
  await expect(store.hint).toBeHidden()
  await store.shot(testInfo, 'store-none')
})

test('the store opens on the machine of the run, a tile for each kind of thing its last snapshot holds @layout', async ({ server, store }, testInfo) => {
  await expect(store.path).toHaveText(server.store)
  await expect(store.hint).toHaveText('In a terminal: chade snapshot takes a snapshot')
  await expect(store.machines).toHaveText(['E2E-PC', 'OLD-LAPTOP'])
  await expect(store.machineName).toHaveText('E2E-PC')
  await expect(store.systems).toHaveText(['windows', 'wsl-ubuntu'])
  await store.chooseSystem('wsl-ubuntu')
  await expect(store.tileLabels).toHaveText(['Packages', 'VS Code extensions', 'Configuration files', 'Services and jobs', 'Git'])
  // verifies each tile displays a summary count and sentence rather than full item lists
  await expect(store.tile('Packages')).toContainText('19')
  await expect(store.tile('Packages')).toContainText('16 APT · 1 Snap · 2 npm')
  await expect(store.tile('Git')).toContainText('E2E Tester')
  await expect(store.tile('Git')).toContainText('e2e@example.test · 2 repositories')
  // verifies snapshot change counters appear on their matching tiles
  await expect(store.deltas('Packages')).toHaveText(['+2', '~1', '−1'])
  await expect(store.note).toHaveText('Empty in this snapshot: Crontab')
  // verifies History stays hidden when the store lives outside configured repos roots
  await expect(store.history).toHaveCount(0)
  await expect(store.view).toHaveCount(0)
  await store.shot(testInfo, 'store')
})

test('a tile opens its view in place of the tiles, each entry read as people name it @layout', async ({ store }, testInfo) => {
  await store.chooseSystem('wsl-ubuntu')
  await store.openTile('Packages')
  await store.expectAddress(/#store\?machine=E2E-PC&system=wsl-ubuntu&open=packages$/)
  await expect(store.tabs).toHaveText(['All19', 'APT16', 'Snap1', 'npm2'])
  await expect(store.itemsOf('APT')).toHaveCount(16)
  await expect(store.itemsOf('npm')).toHaveText(['npm11.0.0', 'tsx4.20.0'])
  await store.shot(testInfo, 'store-packages')
  // verifies switching tabs displays only the selected list
  await store.tab('npm').click()
  await expect(store.groups).toHaveText(['npm'])
  await store.back()
  await store.openTile('Git')
  await expect(store.itemsOf('Git settings')).toHaveText(['user.nameE2E Tester', 'user.emaile2e@example.test', 'init.defaultbranchmain'])
  // verifies repositories group under their root folder with remote forge and owner
  await expect(store.itemsOf('~/repos/')).toHaveText(['cleangithub.com/e2e', 'scratchno remote'])
  await store.press('Escape')
  await expect(store.view).toHaveCount(0)
  await expect(store.tiles.first()).toBeVisible()
})

test('a configuration file opens in place of its list, named by its path on its system, and the address keeps it', async ({ store }, testInfo) => {
  await store.chooseSystem('wsl-ubuntu')
  await store.openTile('Configuration files')
  await expect(store.itemsOf('/etc/')).toHaveText(['wsl.conf'])
  await expect(store.itemsOf('~/')).toHaveText(['.bashrc'])
  await store.openItem('wsl.conf')
  await expect(store.viewTitle).toHaveText('/etc/wsl.conf')
  await expect(store.content).toHaveText(['[boot]', 'systemd=true', '', '[interop]', 'appendWindowsPath=false'])
  await store.shot(testInfo, 'store-file-content')
  await store.reload()
  await expect(store.content).toHaveText(['[boot]', 'systemd=true', '', '[interop]', 'appendWindowsPath=false'])
  // verifies Escape steps back from a file to its list and then to the tiles
  await store.press('Escape')
  await expect(store.viewTitle).toHaveText('Configuration files')
  await store.goBack()
  await expect(store.viewTitle).toHaveText('/etc/wsl.conf')
  await store.back()
  await expect(store.viewTitle).toHaveText('Configuration files')
  await store.back()
  await expect(store.tiles.first()).toBeVisible()
})

test('what the last snapshot changed reads by entry, and a changed file opens', async ({ store }) => {
  await store.chooseSystem('wsl-ubuntu')
  await expect(store.age).not.toHaveText('')
  await store.showChanges()
  await expect(store.groups).toHaveText(['Added', 'Changed', 'Removed'])
  await expect(store.itemsOf('Added')).toHaveText(['core22Snap20260101', 'tsxnpm, global4.20.0'])
  await expect(store.itemsOf('Changed')).toHaveText(['npmnpm, global10.9.0 → 11.0.0', '/etc/wsl.confConfiguration files'])
  await expect(store.itemsOf('Removed')).toHaveText(['typescriptnpm, global5.6.3', '/etc/docker/daemon.jsonConfiguration files'])
  await store.openItem('/etc/wsl.conf')
  await expect(store.content).toContainText(['appendWindowsPath=false'])
  // verifies a system with no diff states that the last snapshot changed nothing
  await store.chooseSystem('windows')
  await expect(store.changes).toHaveText('No change')
  await expect(store.changes).toBeDisabled()
})

test('the search finds entries and files across every kind of thing', async ({ store }, testInfo) => {
  await store.chooseSystem('wsl-ubuntu')
  await store.search('docker')
  await expect(store.groups).toHaveText(['APT, installed by hand', 'systemd services'])
  await expect(store.itemsOf('APT, installed by hand')).toHaveText(['docker-ce'])
  await expect(store.itemsOf('systemd services')).toHaveText(['docker'])
  await store.shot(testInfo, 'store-search')
  await store.search('nothing like it')
  await expect(store.body).toContainText('Nothing on wsl-ubuntu matches nothing like it')
  await store.search('')
  await expect(store.tiles.first()).toBeVisible()
})

test('a list opens the file it is read from, as the snapshot holds it', async ({ store }) => {
  await store.chooseSystem('wsl-ubuntu')
  await store.openTile('Git')
  await store.openSource('Git settings')
  await expect(store.viewTitle).toHaveText('Git settings')
  await expect(store.content).toHaveText(['user.name=E2E Tester', 'user.email=e2e@example.test', 'init.defaultbranch=main'])
})

test('another machine shows its own last snapshot, and a file that is not text says so', async ({ store }) => {
  await store.chooseSystem('wsl-ubuntu')
  await store.chooseMachine('OLD-LAPTOP')
  // verifies switching machines opens that machine's own system instead of carrying over the previous one
  await store.expectAddress(/#store\?machine=OLD-LAPTOP$/)
  // hides system tabs for a machine with only one captured system
  await expect(store.systems).toBeHidden()
  await expect(store.tileLabels).toHaveText(['Configuration files'])
  await store.openTile('Configuration files')
  await store.openItem('icon.bin')
  await expect(store.body).toContainText('Binary file, not shown.')
})

test('a file the store does not hold is refused, in place of the file', async ({ app, server }) => {
  const store = app.as(StorePage)
  await store.visit(`${server.url.replace('#', '#store?')}&machine=E2E-PC&system=wsl-ubuntu&file=${encodeURIComponent('E2E-PC/../../README.md')}`)
  await expect(store.body).toContainText('E2E-PC/../../README.md is not a file of that snapshot')
})
