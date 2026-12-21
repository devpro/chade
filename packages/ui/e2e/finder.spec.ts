import { expect, test } from './fixtures.js'
import { Finder } from './pages/Finder.js'

test('t opens a search over the repositories of every system, and Enter opens the one selected @layout', async ({ repositories, history }, testInfo) => {
  await repositories.menu('Repositories').click()
  await expect(repositories.names.first()).toBeVisible()
  const finder = repositories.as(Finder)
  await finder.open()
  await expect(finder.options).toHaveCount(await repositories.counts.allTextContents().then((counts) => counts.reduce((sum, count) => sum + Number(count), 0)))
  await finder.shot(testInfo, 'finder')
  await finder.type('hist')
  await expect(finder.names).toHaveText(['history'])
  await expect(finder.selected).toContainText('wsl-ubuntu')
  await finder.press('Enter')
  await expect(finder.dialog).toBeHidden()
  await history.expectOpen('history')
})

test('the arrows select a repository, and a click opens another from the page of the first', async ({ history }) => {
  const finder = history.as(Finder)
  await finder.open()
  // loads the repository list on demand when the finder opens from a single repository page
  await expect(finder.names.first()).toBeVisible()
  const second = await finder.names.nth(1).textContent()
  await finder.press('ArrowDown')
  await expect(finder.selectedName).toHaveText(second ?? '')
  await finder.press('ArrowUp')
  await finder.press('ArrowUp')
  await expect(finder.options.last()).toHaveAttribute('aria-selected', 'true')
  await finder.input.fill('clean')
  await finder.options.first().click()
  await expect(finder.dialog).toBeHidden()
  await history.expectOpen('clean')
})

test('Escape and a click outside close the search, and leave the page behind as it was', async ({ history }) => {
  await history.workingTree.click()
  await history.openFile('staged.txt')
  await expect(history.comparison.view).toBeVisible()
  const finder = history.as(Finder)
  await finder.open()
  await finder.press('Escape')
  await expect(finder.dialog).toBeHidden()
  await expect(history.comparison.view).toBeVisible()
  await finder.open()
  await finder.clickAt(20, 500)
  await expect(finder.dialog).toBeHidden()
  await expect(history.comparison.view).toBeVisible()
})

test('a search without a match says so, and Enter then does nothing', async ({ repositories }) => {
  await expect(repositories.names.first()).toBeVisible()
  const finder = repositories.as(Finder)
  await finder.open()
  await finder.type('no such repository')
  await expect(finder.note).toHaveText('No repository matches.')
  await finder.press('Enter')
  await expect(finder.dialog).toBeVisible()
})

test('t stays a letter in a field, and Ctrl+T stays with the browser', async ({ repositories }) => {
  const finder = repositories.as(Finder)
  const filter = repositories.filterBox
  await filter.focus()
  await repositories.type('portal t')
  await expect(filter).toHaveValue('portal t')
  await expect(finder.dialog).toBeHidden()
  await filter.blur()
  expect(await finder.takesCtrlT()).toBe(false)
  await expect(finder.dialog).toBeHidden()
  await expect(repositories.names.first()).toBeVisible()
})

test('a search without a sign-in says how to sign in', async ({ app }) => {
  await app.openWithoutSignIn()
  const finder = app.as(Finder)
  await finder.open()
  await expect(finder.note).toContainText('Not signed in.')
})
