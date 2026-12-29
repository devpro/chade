import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './fixtures.js'

test('the name of a repository opens its page, and the link back returns to the system it was listed under', async ({ repositories }) => {
  await repositories.showSystem('wsl-ubuntu')
  const history = await repositories.openRepository('history')
  await history.expectOpen('history')
  await expect(history.path).toHaveText(/wsl-ubuntu.history$/)
  await history.expectTitle('history · Chade')
  // links the GitHub remote to the checked-out branch in a new browser tab
  await expect(history.web).toHaveAttribute('href', 'https://github.com/chade-e2e/history/tree/main')
  await expect(history.web).toHaveAttribute('target', '_blank')
  await history.back()
  await expect(repositories.tab('wsl-ubuntu')).toHaveAttribute('aria-selected', 'true')
  await expect(repositories.names).toHaveCount(9)
  // verifies browser Back returns to the repository page
  await repositories.goBack()
  await history.expectOpen('history')
})

test('a click anywhere on the row of a repository opens its page', async ({ repositories }) => {
  await repositories.showSystem('wsl-ubuntu')
  const history = await repositories.openRow('history')
  await history.expectOpen('history')
})

test('a repository whose remote is a folder links to no page on the web', async ({ repositories }) => {
  await repositories.showSystem('wsl-ubuntu')
  const clean = await repositories.openRepository('clean')
  await clean.expectOpen('clean')
  await expect(clean.web).toBeHidden()
})

test('a file of a commit opens its changes in place of the history, and another file of the list takes its place', async ({ history }) => {
  await history.workingTree.click()
  await expect(history.files).toHaveText(['Astaged.txt+1', 'MREADME.md+2', 'Anotes.txt+1'])
  await history.openFile('staged.txt')
  await expect(history.history).toBeHidden()
  await expect(history.comparison.added).toHaveText(['ready'])
  await expect(history.files.filter({ hasText: 'staged.txt' })).toHaveClass(/selected/)
  // keeps the file list visible beside the diff so users can step directly between files
  await history.openFile('README.md')
  await expect(history.comparison.added).toHaveText(['', 'Edited, not staged.'])
  await expect(history.files.filter({ hasText: 'staged.txt' })).not.toHaveClass(/selected/)
  // persists the open file in the URL so reloading reopens it
  await history.reload()
  await expect(history.comparison.path).toHaveText('README.md')
  await history.comparison.close()
  await expect(history.history).toBeVisible()
  await expect(history.comparison.view).toBeHidden()
  await expect(history.heading).toHaveText('Uncommitted changes')
})

test('the Escape key and another commit both leave the changes of a file for the history', async ({ history }) => {
  await history.choose('Change the guide')
  await history.openFile('guide.md')
  await history.press('Escape')
  await expect(history.history).toBeVisible()
  await history.openFile('guide.md')
  await history.branch('feature/graph').click()
  await expect(history.history).toBeVisible()
  await expect(history.heading).toHaveText('Draw the graph')
})

test('the bar between the history and the changes resizes them, and the width is kept @layout', async ({ history }, testInfo) => {
  await history.choose('Change the guide')
  const before = await history.historyWidth()
  await history.resizeHistory(-260)
  const narrowed = await history.historyWidth()
  expect(narrowed).toBeGreaterThan(before - 275)
  expect(narrowed).toBeLessThan(before - 245)
  await history.shot(testInfo, 'history-narrowed')
  await history.reload()
  await history.expectOpen('history')
  expect(await history.historyWidth()).toBe(narrowed)
  // prevents dragging the splitter from collapsing either pane to zero width
  await history.resizeHistory(-2000)
  expect(await history.historyWidth()).toBe(240)
  await history.resizer.dblclick()
  expect(await history.historyWidth()).toBe(before)
})

test('the bar between the branches and the history widens the branches, and the width is kept', async ({ history }) => {
  const before = await history.branchesWidth()
  await history.resizeBranches(120)
  const widened = await history.branchesWidth()
  expect(widened).toBeGreaterThan(before + 105)
  expect(widened).toBeLessThan(before + 135)
  await history.reload()
  await history.expectOpen('history')
  expect(await history.branchesWidth()).toBe(widened)
  // prevents dragging the branch splitter from collapsing the sidebar to zero width
  await history.resizeBranches(-2000)
  expect(await history.branchesWidth()).toBe(120)
  await history.sideResizer.dblclick()
  expect(await history.branchesWidth()).toBe(before)
})

test('a repository shows its state, its branches, and its history from the newest commit @layout', async ({ history }, testInfo) => {
  await expect(history.state).toHaveText('main↑ 12 changed1 untracked')
  await expect(history.branches).toHaveText(['feature/graph', 'main↑1', 'origin/main'])
  await expect(history.branch('main')).toHaveClass(/head/)
  await expect(history.tagsToggle).toHaveText('Tags (1)')
  await expect(history.tags).toHaveCount(0)
  await expect(history.workingTree).toHaveText('Uncommitted changes3 files')
  await expect(history.subjects).toContainText(['Rename the guide', 'Merge feature/graph'])
  await expect(history.commits).toHaveCount(6)
  await expect(history.commits.last()).toContainText('Start history')
  // decorates each commit with its checked-out, local, remote and tag labels
  await expect(history.refs('Rename the guide')).toHaveText(['main'])
  await expect(history.refs('Merge feature/graph')).toHaveText(['v1.0', 'origin/main'])
  await expect(history.refs('Draw the graph')).toHaveText(['feature/graph'])
  // verifies every commit draws a node and the merge draws two outgoing lines
  await expect(history.graphDots).toHaveCount(6)
  // adds a working-tree row tied to HEAD above the commit graph
  await expect(history.workingTreeDots).toHaveCount(1)
  await expect(history.workingTreeLines).toHaveCount(1)
  await expect(history.lines('Merge feature/graph')).toHaveCount(3)
  await expect(history.changes).toHaveText('Choose a commit to see what it changed.')
  await history.shot(testInfo, 'repository')
})

test('a commit shows its message and its files, stays chosen when the page is loaded again, and a file shows the lines changed @layout', async ({ history }, testInfo) => {
  await history.choose('Change the guide')
  await expect(history.heading).toHaveText('Change the guide')
  await expect(history.body).toHaveText('The second step has a shorter name, and the last one was missing.')
  await expect(history.files).toHaveText(['Mguide.md+2−1'])
  await history.shot(testInfo, 'commit')
  expect(new URL(history.address()).hash).toMatch(/commit=[0-9a-f]{40}$/)
  await history.reload()
  await expect(history.heading).toHaveText('Change the guide')
  await expect(history.commit('Change the guide')).toHaveClass(/selected/)
  await history.openFile('guide.md')
  await expect(history.comparison.status).toHaveText('M')
  await expect(history.comparison.removed).toHaveText(['Configure'])
  await expect(history.comparison.added).toHaveText(['Set up', 'Stop'])
  await history.shot(testInfo, 'file')
})

test('the short hash of a commit copies its full hash, for a pipeline or a command that needs it', async ({ history }) => {
  await history.allowClipboard()
  await history.choose('Change the guide')
  const full = new URL(history.address()).hash.match(/commit=([0-9a-f]{40})$/)?.[1] ?? ''
  await expect(history.hash).toHaveText(full.slice(0, 10))
  await history.hash.click()
  await expect(history.hash).toHaveText('Copied')
  expect(await history.clipboard()).toBe(full)
  await expect(history.hash).toHaveText(full.slice(0, 10))
})

test('a merge shows what the branch brought, and a rename the two names of the file', async ({ history }) => {
  await history.choose('Merge feature/graph')
  await expect(history.files).toHaveText(['Agraph.txt+1'])
  await history.openFile('graph.txt')
  await expect(history.comparison.added).toHaveText(['lanes'])
  await history.comparison.close()
  await history.choose('Rename the guide')
  await expect(history.files).toHaveText(['Rguide.md → manual.md'])
  await history.openFile('manual.md')
  await expect(history.comparison.path).toHaveText('guide.md → manual.md')
  await expect(history.comparison.note).toHaveText('Renamed, with no change of content.')
})

test('the uncommitted changes show what is staged, what is not, and the files not tracked @layout', async ({ history }, testInfo) => {
  await history.workingTree.click()
  await expect(history.heading).toHaveText('Uncommitted changes')
  await expect(history.parts).toHaveText([/^Staged \(1\)/, /^Not staged \(1\)/, /^Untracked \(1\)/])
  await expect(history.files).toHaveText(['Astaged.txt+1', 'MREADME.md+2', 'Anotes.txt+1'])
  // renders an untracked file's full content as added lines
  await history.openFile('notes.txt')
  await expect(history.comparison.added).toHaveText(['not tracked'])
  await history.comparison.close()
  await history.shot(testInfo, 'working-tree')
})

test('a branch chooses the commit it points at', async ({ history }) => {
  await history.branch('feature/graph').click()
  await expect(history.heading).toHaveText('Draw the graph')
  await expect(history.commit('Draw the graph')).toHaveClass(/selected/)
})

test('a tag chooses the commit it points at', async ({ history }) => {
  await history.tagsToggle.click()
  await history.tags.filter({ hasText: 'v1.0' }).click()
  await expect(history.heading).toHaveText('Merge feature/graph')
  await expect(history.commit('Merge feature/graph')).toHaveClass(/selected/)
})

test('a branch or a tag scrolls the history to its commit, read further when it is older than the commits shown', async ({ repository: long, server }) => {
  await long.signIn(server.url, 'sandbox', join(server.root, 'sandbox', 'long'))
  await long.expectOpen('long')
  await expect(long.commits).toHaveCount(300)
  await long.branch('old').click()
  await expect(long.commit('Start long')).toHaveClass(/selected/)
  await expect(long.commit('Start long')).toBeInViewport()
  await expect(long.commit('Start long')).toBeFocused()
  // jumps back to main, then to the oldest tag already paged into history
  await long.branch('main').click()
  await expect(long.commit('Step 320')).toBeInViewport()
  await long.tagsToggle.click()
  await long.tags.filter({ hasText: 'v0.0' }).click()
  await expect(long.commit('Start long')).toBeInViewport()
  // re-scrolls to the selected commit when clicked again after scrolling away
  await long.scroll(long.history, 0)
  await expect(long.commit('Start long')).not.toBeInViewport()
  await long.tags.filter({ hasText: 'v0.0' }).click()
  await expect(long.commit('Start long')).toBeInViewport()
})

test('the tags start closed, show the newest once opened, all on demand, and stay open after a reload', async ({ repository: clean, server }) => {
  await clean.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'clean'))
  await clean.expectOpen('clean')
  await expect(clean.tagsToggle).toHaveText('Tags (25)')
  await expect(clean.tagsToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(clean.tags).toHaveCount(0)
  await clean.tagsToggle.click()
  await expect(clean.tags).toHaveCount(20)
  await clean.more('Show all 25 tags').click()
  await expect(clean.tags).toHaveCount(25)
  // remembers the expanded tag section across reloads while reverting to the first 20 tags
  await clean.reload()
  await clean.expectOpen('clean')
  await expect(clean.tagsToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(clean.tags).toHaveCount(20)
  await clean.tagsToggle.click()
  await expect(clean.tags).toHaveCount(0)
})

test('a hidden branch leaves the history, stays listed as hidden after a reload, and is shown again @layout', async ({ repository: conflict, server }, testInfo) => {
  await conflict.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'conflict'))
  await conflict.expectOpen('conflict')
  await expect(conflict.commit('Rename to theirs')).toHaveCount(1)
  // delays the repository reload so the branch spinner stays visible during the test
  await conflict.slowDown('repository?**', 400)
  const height = await conflict.branchLineHeight('theirs')
  await conflict.toggleBranch('theirs', 'Hide')
  await expect(conflict.branchRunning('theirs')).toHaveCount(1)
  expect(await conflict.branchLineHeight('theirs')).toBe(height)
  await expect(conflict.commit('Rename to theirs')).toHaveCount(0)
  await expect(conflict.branch('theirs')).toHaveText('theirshidden')
  await conflict.restore('repository?**')
  await conflict.shot(testInfo, 'hidden-branch')
  await conflict.reload()
  await conflict.expectOpen('conflict')
  await expect(conflict.commit('Rename to theirs')).toHaveCount(0)
  await expect(conflict.branch('theirs')).toHaveClass(/hidden-branch/)
  await conflict.toggleBranch('theirs', 'Show')
  await expect(conflict.commit('Rename to theirs')).toHaveCount(1)
  await expect(conflict.branch('theirs')).not.toHaveClass(/hidden-branch/)
})

test('a commit subject and a line of a file are text, whatever they hold', async ({ repository: ahead, server }) => {
  await ahead.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'ahead'))
  await ahead.expectOpen('ahead')
  await ahead.choose('Change the file, which <b>is not</b> markup')
  await expect(ahead.heading).toHaveText('Change the file, which <b>is not</b> markup')
  await ahead.openFile('a.txt')
  await expect(ahead.comparison.added).toHaveText(['two'])
  await expect(ahead.boldMarkup).toHaveCount(0)
})

test('a folder that is no repository of the machine is refused', async ({ repository: outside, server }) => {
  await outside.signIn(server.url, 'wsl-ubuntu', join(server.root, 'remotes'))
  await expect(outside.message).toHaveText(/remotes is not a repository under the repos folders of wsl-ubuntu/)
  await expect(outside.commits).toHaveCount(0)
})

test('a repository git cannot read says why, in place of its history', async ({ repository: interrupted, server }) => {
  await interrupted.signIn(server.url, 'wsl-ubuntu', join(server.root, 'wsl-ubuntu', 'interrupted'))
  await expect(interrupted.name).toHaveText('interrupted')
  await expect(interrupted.historyError).toContainText('not a git repository')
})

test('a large commit lists its every file and shows its every line, in steps', async ({ repository: long, server }, testInfo) => {
  await long.signIn(server.url, 'sandbox', join(server.root, 'sandbox', 'long'))
  await long.expectOpen('long')
  await long.branch('large').click()
  await expect(long.heading).toHaveText('Add many files')
  // wraps long URLs in commit messages instead of widening the details pane
  await expect(long.body).toContainText('https://example.test/')
  expect(await long.overflow(long.changes)).toBe(0)
  await expect(long.files).toHaveCount(500)
  await expect(long.files.first()).toHaveText('Aapp.min.js+1')
  await long.more('Show all 512 files').click()
  await expect(long.files).toHaveCount(512)
  await long.openFile('app.min.js')
  await expect(long.comparison.added).toHaveText(/Show 2,498,000 more characters$/)
  await long.shot(testInfo, 'large-line')
  await long.more('Show 2,498,000 more characters').click()
  expect((await long.comparison.added.textContent())?.length).toBe(2_500_000)
  // verifies the last file after large diffs still opens with the full file list intact
  await long.openFile('lines.txt')
  await expect(long.files).toHaveCount(512)
  await expect(long.comparison.added).toHaveCount(9999)
  await long.more('Show 10,000 more lines of the 15,001 left').click()
  await long.more('Show the last 5,001 lines').scrollIntoViewIfNeeded()
  await long.shot(testInfo, 'large-lines')
  await long.more('Show the last 5,001 lines').click()
  await expect(long.comparison.added).toHaveCount(25_000)
})

test('an image is shown in place of its lines, before and after its change, and an SVG file with its lines @layout', async ({ repository: long, server }, testInfo) => {
  await long.signIn(server.url, 'sandbox', join(server.root, 'sandbox', 'long'))
  await long.expectOpen('long')
  await long.choose('Add the logo')
  await long.openFile('logo.png')
  await expect(long.comparison.pictures).toHaveCount(1)
  // names no side for an image that has only one
  await expect(long.comparison.pictureNames).toHaveCount(0)
  await expect(long.comparison.note).toHaveCount(0)
  await long.comparison.close()
  await long.choose('Change the logo')
  await long.openFile('logo.png')
  await expect(long.comparison.pictureNames).toHaveText(['Before', 'After'])
  expect((await long.comparison.pictureWidths()).map(({ natural }) => natural)).toEqual([320, 400])
  await long.shot(testInfo, 'image')
  await long.openFile('icon.svg')
  await expect(long.comparison.pictures).toHaveCount(1)
  expect((await long.comparison.pictureWidths())[0].drawn).toBeGreaterThan(100)
  await expect(long.comparison.added).toHaveCount(3)
  await long.shot(testInfo, 'image-svg')
  await long.openFile('broken.jpg')
  await expect(long.comparison.note).toHaveText('The image cannot be read.')
  await expect(long.comparison.pictures).toHaveCount(0)
})

test('the list of uncommitted changes and the file shown keep their scroll positions when a file is chosen and when the page is read again', async ({ repository: long, server }) => {
  const folder = join(server.root, 'sandbox', 'long')
  const names = Array.from({ length: 80 }, (_, index) => `new-${String(index).padStart(2, '0')}.txt`)
  for (const name of names) writeFileSync(join(folder, name), 'line\n'.repeat(400))
  try {
    await long.signIn(server.url, 'sandbox', folder)
    await long.expectOpen('long')
    await long.workingTree.click()
    await expect(long.files).toHaveCount(80)
    await long.scroll(long.changes, 900)
    for (const name of ['new-40.txt', 'new-42.txt', 'new-45.txt']) {
      const before = await long.scrollTop(long.changes)
      expect(before).toBe(900)
      await long.openFile(name)
      await expect(long.comparison.added).toHaveCount(400)
      await expect(long.selectedFile).toContainText(name)
      expect(await long.scrollTop(long.changes)).toBe(before)
      // resets diff scroll position to line 1 when opening another file
      expect(await long.scrollTop(long.comparison.view)).toBe(0)
      await long.scroll(long.comparison.view, 600)
    }
    await long.refreshRedrawn([long.changes, long.comparison.view])
    expect(await long.scrollTop(long.changes)).toBe(900)
    expect(await long.scrollTop(long.comparison.view)).toBe(600)
  } finally {
    for (const name of names) rmSync(join(folder, name))
  }
})
