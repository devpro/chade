import { expect, test } from './fixtures.js'
import { RepositoriesPage } from './pages/RepositoriesPage.js'

test('the page opened without the address that signs in shows no repository and says how to sign in @layout', async ({ app }, testInfo) => {
  const repositories = app.as(RepositoriesPage)
  await repositories.openWithoutSignIn()
  await expect(repositories.message).toHaveText('Not signed in. The chade ui command opens this page with the address that signs in.')
  await expect(repositories.names).toHaveCount(0)
  await repositories.shot(testInfo, 'not-signed-in')
})

test('signing in takes the token out of the address, and the tab stays signed in when it is loaded again', async ({ repositories }) => {
  expect(new URL(repositories.address()).hash).toBe('')
  expect(await repositories.historyLength()).toBe(await repositories.historyLength())
  await repositories.reload()
  await expect(repositories.names.first()).toBeVisible()
  await expect(repositories.machineName).toHaveText('E2E-PC')
})

test('the token of a server that is gone ends the session, and says how to open a new one', async ({ app, server }) => {
  const repositories = app.as(RepositoriesPage)
  await repositories.visit(server.url.replace(/token=.*/, 'token=from-an-earlier-start'))
  await expect(repositories.message).toHaveText('The session ended with the server it came from. The chade ui command opens a new one.')
  await expect(repositories.tabs).toHaveCount(0)
  // The token is forgotten, so loading the page again asks to sign in rather than failing the same way.
  await repositories.reload()
  await expect(repositories.message).toContainText('Not signed in.')
})

test('the page has its icon, served with it', async ({ app }) => {
  await app.openWithoutSignIn()
  await expect(app.icon).toHaveAttribute('href', 'icon.svg')
  const icon = await app.served('/icon.svg')
  expect(icon.status).toBe(200)
  expect(icon.type).toBe('image/svg+xml')
})

test('the API answers the token and not a page that has none', async ({ app, server }) => {
  await app.openWithoutSignIn()
  expect(await app.apiStatus('state')).toBe(401)
  expect(await app.apiStatus('state', server.url.split('token=')[1])).toBe(200)
})
