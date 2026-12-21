import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './fixtures.js'

test('each system is a tab, with its repositories and how many have something to do @layout', async ({ repositories }, testInfo) => {
  await expect(repositories.machineName).toHaveText('E2E-PC')
  await expect(repositories.tabs).toHaveText(['windows21', 'wsl-ubuntu97', /^sandbox2/])
  // selects the first system tab by default until the user chooses another
  await expect(repositories.tab('windows')).toHaveAttribute('aria-selected', 'true')
  await expect(repositories.names).toHaveText(['local-only', 'portal'])
  await expect(repositories.summary).toHaveText('2 repositories, 1 without upstream')
  await expect(repositories.repository('local-only').forge).toHaveAttribute('title', 'No remote')
  await expect(repositories.repository('local-only').forgeImage).toHaveCount(0)
  await expect(repositories.warnings).toHaveText([/wsl-ubuntu: the repository folder .*missing does not exist/])
  await repositories.shot(testInfo, 'windows')
})

test('a repository shows its branch, what there is to push and pull, and the state of its working tree @layout', async ({ repositories }, testInfo) => {
  await repositories.showSystem('wsl-ubuntu')
  await expect(repositories.names).toHaveText(['ahead', 'behind', 'clean', 'conflict', 'detached', 'dirty', 'group/feature', 'history', 'interrupted'])
  await expect(repositories.summary).toHaveText('9 repositories, 3 with changes, 3 ahead, 1 behind, 1 without upstream, 1 unreadable')

  const clean = repositories.repository('clean')
  await expect(clean.branch).toHaveText('main')
  await expect(clean.upstream).toHaveText('in sync')
  await expect(clean.workingTree).toHaveText('clean')
  await expect(clean.lastCommit).toHaveText('Start clean')
  await expect(clean.path).toHaveText(/wsl-ubuntu.clean$/)
  await expect(clean.row).toHaveClass('quiet')
  // displays the host forge mark, a git mark for folder remotes, and no icon without a remote
  await expect(clean.forge).toHaveClass('forge git')
  await expect(clean.forgeImage).toHaveCount(1)
  await expect(repositories.repository('dirty').forge).toHaveAttribute('title', 'origin on Azure DevOps')
  await expect(repositories.repository('ahead').forge).toHaveAttribute('title', 'origin on GitLab')
  await expect(repositories.repository('history').forge).toHaveAttribute('title', 'origin on GitHub')

  const ahead = repositories.repository('ahead')
  await expect(ahead.upstream).toHaveText('↑ 2Push')
  await expect(ahead.row).toHaveClass('info')
  // renders HTML-like commit subjects strictly as plain text
  await expect(ahead.lastCommit).toHaveText('Change the file, which <b>is not</b> markup')

  await expect(repositories.repository('behind').upstream).toHaveText('↓ 1Pull')
  await expect(repositories.repository('dirty').workingTree).toHaveText('1 changed2 untracked')
  await expect(repositories.repository('dirty').row).toHaveClass('warn')
  await expect(repositories.repository('group/feature').branch).toHaveText('feature/never-pushed')
  await expect(repositories.repository('group/feature').upstream).toHaveText('no upstreamPush')
  await expect(repositories.repository('detached').branch).toHaveText(/^detached at [0-9a-f]{7}$/)
  await expect(repositories.repository('conflict').workingTree).toHaveText('1 in conflict')
  await expect(repositories.repository('conflict').row).toHaveClass('bad')
  await expect(repositories.repository('interrupted').error).toContainText('not a git repository')
  await repositories.shot(testInfo, 'wsl-ubuntu')
})

test('the system chosen stays chosen when the page is loaded again', async ({ repositories }) => {
  await repositories.showSystem('wsl-ubuntu')
  await repositories.reload()
  await expect(repositories.tab('wsl-ubuntu')).toHaveAttribute('aria-selected', 'true')
  await expect(repositories.names).toHaveCount(9)
})

test('the filter keeps the repositories holding every word, and the checkbox those with something to do @layout', async ({ repositories }, testInfo) => {
  await repositories.showSystem('wsl-ubuntu')
  await repositories.onlyThoseWithSomethingToDo()
  await expect(repositories.names).toHaveText(['ahead', 'behind', 'conflict', 'dirty', 'group/feature', 'history', 'interrupted'])
  await repositories.shot(testInfo, 'something-to-do')
  await repositories.onlyThoseWithSomethingToDo(false)

  await repositories.filter('never GROUP')
  await expect(repositories.names).toHaveText(['group/feature'])
  await repositories.filter('nothing like this')
  await expect(repositories.names).toHaveCount(0)
  await expect(repositories.empty).toHaveText('No repository matches.')
  // keeps the system summary count intact while the text filter narrows visible rows
  await expect(repositories.summary).toContainText('9 repositories')
})

test('a change made in a repository shows at the next read', async ({ repositories, server }) => {
  await repositories.showSystem('wsl-ubuntu')
  await expect(repositories.repository('clean').workingTree).toHaveText('clean')
  const file = join(server.root, 'wsl-ubuntu', 'clean', 'draft.txt')
  writeFileSync(file, 'not tracked\n')
  try {
    await repositories.refresh()
    await expect(repositories.repository('clean').workingTree).toHaveText('1 untracked')
    await expect(repositories.tab('wsl-ubuntu')).toHaveText('wsl-ubuntu98')
    await expect(repositories.age).toHaveText('Read just now')
  } finally {
    rmSync(file)
  }
  await repositories.refresh()
  await expect(repositories.repository('clean').workingTree).toHaveText('clean')
})

test('the page reads again by itself when its tab comes back to the front', async ({ repositories, server }) => {
  await repositories.showSystem('wsl-ubuntu')
  const file = join(server.root, 'wsl-ubuntu', 'clean', 'draft.txt')
  writeFileSync(file, 'not tracked\n')
  try {
    await repositories.comeBack()
    await expect(repositories.repository('clean').workingTree).toHaveText('1 untracked')
  } finally {
    rmSync(file)
  }
})

test('a server that stops answering leaves the repositories on the page, and says the read failed', async ({ repositories }) => {
  await repositories.cutOff('state')
  await repositories.refreshButton.click()
  await expect(repositories.age).toHaveText(/^No answer, last read /)
  await expect(repositories.names).toHaveCount(2)
  await repositories.restore('state')
  await repositories.refresh()
  await expect(repositories.age).toHaveText('Read just now')
})
