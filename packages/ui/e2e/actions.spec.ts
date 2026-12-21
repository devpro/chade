import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './fixtures.js'
import { RepositoryPage } from './pages/RepositoryPage.js'

// runs serially on a shared mutable repository because each test starts from the state left by the previous one,
// running only on the primary screen so a second screen does not see mutated state
test.describe.configure({ mode: 'serial' })

let work: RepositoryPage
let folder: string

const git = (...args: string[]): string => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim()

test.beforeEach(async ({ repository, server }) => {
  folder = join(server.root, 'sandbox', 'work')
  work = repository
  await work.signIn(server.url, 'sandbox', folder)
  await work.expectOpen('work')
})

test('a fetch shows what the remote has, and a pull brings it to the branch', async ({}, testInfo) => {
  await expect(work.state).toHaveText('mainin sync1 changed1 untracked')
  await expect(work.branches).toHaveText(['main', 'origin/main'])
  await work.run('Fetch', 'Fetched')
  await expect(work.state).toHaveText('main↓ 11 changed1 untracked')
  await expect(work.branches).toHaveText(['main↓1', 'origin/main', 'origin/review'])
  await expect(work.refs('Add a file from another machine')).toHaveText(['origin/main'])
  await work.shot(testInfo, 'fetched')
  await work.run('Pull', 'Pulled')
  await expect(work.state).toHaveText('mainin sync1 changed1 untracked')
  await expect(work.refs('Add a file from another machine')).toHaveText(['main', 'origin/main'])
  expect(git('log', '-1', '--format=%s')).toBe('Add a file from another machine')
})

test('files are staged and unstaged one by one or all at once, and committed with a message', async ({}, testInfo) => {
  await work.workingTree.click()
  await expect(work.part('Not staged')).toHaveText(['README.md'])
  await expect(work.part('Untracked')).toHaveText(['draft.txt'])
  // disables commit when nothing is staged and the message is empty
  await expect(work.commitButton).toBeDisabled()
  await work.stage('draft.txt')
  await expect(work.part('Staged')).toHaveText(['draft.txt'])
  await expect(work.parts).toHaveText([/^Staged \(1\)/, /^Not staged \(1\)/])
  await work.unstage('draft.txt')
  await expect(work.part('Untracked')).toHaveText(['draft.txt'])
  // verifies an open file diff follows the file as it moves into the index
  await work.openFile('README.md')
  await work.stage('README.md')
  await expect(work.part('Staged')).toHaveText(['README.md'])
  await expect(work.comparison.path).toHaveText('README.md')
  await expect(work.files.filter({ hasText: 'README.md' })).toHaveClass(/selected/)
  await work.stageAll.click()
  await expect(work.part('Staged')).toHaveText(['README.md', 'draft.txt'])
  await expect(work.commitButton).toBeDisabled()
  await work.commitMessage.fill('Describe the work\n\nAnd keep the draft.')
  await expect(work.commitButton).toBeEnabled()
  await work.shot(testInfo, 'ready-to-commit')
  await work.commitButton.click()
  await expect(work.notice).toHaveText('Committed')
  // closes the file diff once no change remains instead of showing an empty view or error
  await expect(work.comparison.view).toBeHidden()
  await expect(work.history).toBeVisible()
  // verifies the new commit sits at the top, the working tree clears, and the message box resets
  await expect(work.subjects.first()).toHaveText('mainDescribe the work')
  await expect(work.workingTree).toHaveCount(0)
  await expect(work.state).toHaveText('main↑ 1clean')
  await expect(work.commitMessage).toHaveValue('')
  expect(git('log', '-1', '--format=%B')).toBe('Describe the work\n\nAnd keep the draft.')
  expect(git('status', '--porcelain')).toBe('')
})

test('a message being written stays, with its caret, while the page reads the repository again', async () => {
  writeFileSync(join(folder, 'later.txt'), 'later\n')
  await work.refresh()
  await work.workingTree.click()
  await work.commitMessage.fill('Half a mess')
  // creates a commit outside the browser to verify periodic or manual refresh picks it up
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test', 'commit', '--quiet', '--allow-empty', '--message', 'An empty commit')
  await work.comeBack()
  await expect(work.subjects.first()).toContainText('An empty commit')
  await expect(work.commitMessage).toBeFocused()
  await work.type('age')
  await expect(work.commitMessage).toHaveValue('Half a message')
})

test('an amend puts what is staged into the last commit, under the message it starts from', async ({}, testInfo) => {
  writeFileSync(join(folder, 'forgotten.txt'), 'forgotten\n')
  await work.refresh()
  await work.workingTree.click()
  await work.stage('forgotten.txt')
  await work.amend.check()
  await expect(work.commitMessage).toHaveValue('An empty commit')
  await work.commitMessage.fill('Add the forgotten file')
  await work.shot(testInfo, 'ready-to-amend')
  await work.amendButton.click()
  await expect(work.notice).toHaveText('Amended')
  await expect(work.subjects.first()).toHaveText('mainAdd the forgotten file')
  await expect(work.state).toHaveText('main↑ 21 untracked')
  await expect(work.commitMessage).toHaveValue('')
  await expect(work.amend).not.toBeChecked()
  expect(git('show', '--format=%s', '--name-only', 'HEAD')).toBe('Add the forgotten file\n\nforgotten.txt')
  // verifies unchecking Amend clears the prefilled previous commit message
  await work.amend.check()
  await work.amend.uncheck()
  await expect(work.commitMessage).toHaveValue('')
})

test('a push sends the commits, and the branch is in sync again, its last commit no longer amended', async () => {
  await expect(work.state).toHaveText('main↑ 21 untracked')
  await work.run('Push', 'Pushed')
  await expect(work.state).toHaveText('mainin sync1 untracked')
  expect(git('rev-list', '--count', 'origin/main..main')).toBe('0')
  await work.workingTree.click()
  await expect(work.amend).toBeDisabled()
})

test('a new branch is checked out as it is created, and its first push gives it an upstream', async ({}, testInfo) => {
  await work.createBranch('feature/new')
  await expect(work.notice).toHaveText('Created feature/new')
  await expect(work.branch('feature/new')).toHaveClass(/head/)
  await expect(work.state).toHaveText('feature/newno upstream1 untracked')
  await work.run('Push', 'Pushed')
  await expect(work.state).toHaveText('feature/newin sync1 untracked')
  await expect(work.branches).toHaveText(['feature/new', 'main', 'origin/feature/new', 'origin/main', 'origin/review'])
  await work.shot(testInfo, 'new-branch')
})

test('a branch is checked out from the list, a remote one as the local branch that tracks it', async () => {
  await work.checkOut('main')
  await expect(work.branch('main')).toHaveClass(/head/)
  await work.checkOut('origin/review')
  await expect(work.branch('review')).toHaveClass(/head/)
  await expect(work.state).toHaveText('reviewin sync1 untracked')
  expect(git('branch', '--show-current')).toBe('review')
  await work.checkOut('main')
})

test('a branch that is not checked out is pulled where it is, the working tree untouched', async ({ server }, testInfo) => {
  // pushes a remote commit on review from another clone so pulling advances it
  const elsewhere = join(server.root, 'elsewhere')
  execFileSync('git', ['-C', elsewhere, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test', 'commit', '--quiet', '--allow-empty', '--message', 'Answer the review'])
  execFileSync('git', ['-C', elsewhere, 'push', '--quiet'])
  await work.run('Fetch', 'Fetched')
  await expect(work.branch('review')).toHaveText('review↓1')
  await work.branch('review').hover()
  await work.shot(testInfo, 'branch-actions')
  await work.pullBranch('review')
  await expect(work.branch('review')).toHaveText('review')
  await expect(work.refs('Answer the review')).toHaveText(['origin/review', 'review'])
  expect(git('branch', '--show-current')).toBe('main')
  expect(git('status', '--porcelain')).toBe('?? later.txt')
})

test('a branch is deleted after a question, which says the commits that would be lost with it', async ({}, testInfo) => {
  // deletes a pushed branch whose commits exist on its remote
  await work.askDelete('feature/new')
  await expect(work.deleteQuestion).toHaveText('Delete feature/new? Its commits stay, in another branch or under a tag.')
  await work.confirmDelete('feature/new')
  await expect(work.branches).toHaveText(['main', 'review', 'origin/feature/new', 'origin/main', 'origin/review'])
  // simulates a squash-merged branch whose commits no other branch holds
  git('branch', 'squashed')
  git('switch', '--quiet', 'squashed')
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test', 'commit', '--quiet', '--allow-empty', '--message', 'Work that was squashed')
  git('switch', '--quiet', 'main')
  await work.refresh()
  await work.askDelete('squashed')
  await expect(work.deleteQuestion).toHaveText('Delete squashed? 1 commit is in no other branch or tag, and is lost with it.')
  await work.shot(testInfo, 'delete-branch')
  await work.cancel.click()
  await expect(work.deleteQuestion).toBeHidden()
  expect(git('branch', '--list', 'squashed')).toContain('squashed')
  await work.askDelete('squashed')
  await work.confirmDelete('squashed')
  await expect(work.branch('squashed')).toHaveCount(0)
  expect(git('branch', '--list', 'squashed')).toBe('')
  // verifies the checked-out branch exposes no delete button
  await expect(work.deleteButton('main')).toHaveCount(0)
})

test('what git refuses is said in its own words, and stays until dismissed', async ({}, testInfo) => {
  await work.createBranch('two words')
  await expect(work.notice).toHaveText('Branch did not go through')
  await expect(work.noticeText).toHaveText('two words is not a valid branch name')
  await work.shot(testInfo, 'refused')
  // preserves the invalid branch name in the input so the user can edit it
  await expect(work.newBranchName).toHaveValue('two words')
  await work.dismiss.click()
  await expect(work.notice).toBeHidden()
  await work.cancel.click()
  await expect(work.newBranchName).toBeHidden()
  expect(git('branch', '--show-current')).toBe('main')
})

test('while git works, the button that asked turns and the notice says what is running', async () => {
  // slows the action endpoint to simulate network latency during push or pull
  await work.slowDown('action', 600)
  const fetch = work.action('Fetch')
  await fetch.click()
  await expect(work.notice).toHaveText('Fetching…')
  await expect(fetch).toHaveClass(/running/)
  await expect(work.action('Push')).toBeDisabled()
  await expect(work.notice).toHaveText('Fetched')
  await expect(fetch).not.toHaveClass(/running/)
  await expect(fetch).toBeEnabled()
})

test('the list shows a repository as an action or a terminal left it, without asking', async ({ repositories }) => {
  await work.home.click()
  await repositories.showSystem('sandbox')
  await expect(repositories.repository('work').upstream).toHaveText('in sync')
  await repositories.openRow('work')
  await work.expectOpen('work')
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test', 'commit', '--quiet', '--allow-empty', '--message', 'One more commit')
  await work.back()
  await expect(repositories.repository('work').upstream).toHaveText('↑ 1Push')
})

test('the list pushes and pulls a repository in one click, the button turning until git answers', async ({ repositories, server }, testInfo) => {
  await work.home.click()
  await repositories.showSystem('sandbox')
  const row = repositories.repository('work')
  await expect(row.upstream).toHaveText('↑ 1Push')
  await expect(row.sync('Pull')).toHaveCount(0)
  // slows the action endpoint to simulate network latency during push or pull
  await work.slowDown('action', 600)
  await row.sync('Push').click()
  await expect(work.notice).toHaveText('Pushing work…')
  await expect(row.sync('Push')).toHaveClass(/running/)
  await work.shot(testInfo, 'list-pushing')
  await expect(work.notice).toHaveText('Pushed work')
  await expect(row.upstream).toHaveText('in sync')
  expect(git('rev-list', '--count', 'origin/main..main')).toBe('0')
  // pushes a commit from another clone and fetches it in the terminal so the row shows Pull
  const elsewhere = join(server.root, 'elsewhere')
  const there = (...args: string[]): string => execFileSync('git', ['-C', elsewhere, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test', ...args], { encoding: 'utf8' })
  there('switch', '--quiet', 'main')
  there('pull', '--quiet', '--no-rebase')
  there('commit', '--quiet', '--allow-empty', '--message', 'One more from elsewhere')
  there('push', '--quiet')
  git('fetch', '--quiet')
  await repositories.refresh()
  await expect(row.upstream).toHaveText('↓ 1Pull')
  await row.sync('Pull').click()
  await expect(work.notice).toHaveText('Pulled work')
  await expect(row.upstream).toHaveText('in sync')
  expect(git('log', '-1', '--format=%s')).toBe('One more from elsewhere')
  // verifies the repository page refreshes after a pull from the list page
  await repositories.openRow('work')
  await expect(work.subjects.first()).toContainText('One more from elsewhere')
})

test('Fetch beside the filter fetches the repositories listed, and the list shows what their remotes have', async ({ repositories, server }, testInfo) => {
  await work.home.click()
  await repositories.showSystem('sandbox')
  const row = repositories.repository('work')
  await expect(row.upstream).toHaveText('in sync')
  const elsewhere = join(server.root, 'elsewhere')
  execFileSync('git', ['-C', elsewhere, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test', 'commit', '--quiet', '--allow-empty', '--message', 'Fetched from the list'])
  execFileSync('git', ['-C', elsewhere, 'push', '--quiet'])
  await repositories.filter('work')
  const fetch = repositories.fetchListed
  await expect(fetch).toHaveText('Fetch')
  await expect(fetch).toHaveAttribute('title', /^Fetch the 1 repository listed/)
  // delays the answer, as a fetch over the network does, so that the test sees the button while it turns
  await repositories.slowDown('fetch', 600)
  await fetch.click()
  await expect(work.notice).toHaveText('Fetching 1 repository…')
  await expect(fetch).toHaveClass(/running/)
  await expect(fetch).toHaveText('Cancel')
  await expect(fetch).toBeEnabled()
  await work.shot(testInfo, 'list-fetching')
  await expect(work.notice).toHaveText('Fetched 1 of 1 repository')
  await expect(row.upstream).toHaveText('↓ 1Pull')
  await expect(fetch).toHaveText('Fetch')
  await row.sync('Pull').click()
  await expect(work.notice).toHaveText('Pulled work')
  await repositories.filter('')
})
