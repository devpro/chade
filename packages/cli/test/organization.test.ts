import assert from 'node:assert/strict'
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Finding, Place } from '@chade/daemon'
import { countsOf } from '@chade/daemon'
import { parseConfig, type Config } from '../src/config.js'
import { acceptFindings, globMatches, loadOrganization, parseOrganization, savedOrganization, withOrganization, type Organization } from '../src/organization.js'
import type { Fetch } from '../src/registries.js'
import { renderScan } from '../src/scan.js'
import { alertsFrom } from '../src/watch.js'

const bodies = {
  incidents: { override: 'stricter', values: [{ id: 'ORG-1', publishers: ['hashicorp'], from: '2026-12-04', added: 'later' }] },
  exceptions: { override: 'allow', values: [{ id: 'CVE-2026-1', until: '2026-12-31', reason: 'no release yet' }] },
  config: { scan: { override: 'allow', values: { unusedDays: 60 } }, inventory: { override: 'allow', values: {} }, checks: { override: 'deny', values: {} } },
}
const config = parseConfig('organization:\n  url: https://org.example/chade/\n', '/h')

interface Api {
  calls: { url: string; init?: RequestInit }[]
  fetch: Fetch
  fail?: Error
  status: number
}

// answers as the contract says, with an ETag for each route
function fakeApi(): Api {
  const api: Api = {
    calls: [],
    status: 200,
    fetch: async (url, init) => {
      api.calls.push({ url, init })
      if (api.fail) throw api.fail
      if (api.status !== 200) return new Response('{}', { status: api.status })
      const route = url.split('/').at(-1) as keyof typeof bodies
      const etag = `"${route}"`
      if ((init?.headers as Record<string, string>)['If-None-Match'] === etag) return new Response(null, { status: 304 })
      return new Response(JSON.stringify(bodies[route]), { headers: { ETag: etag } })
    },
  }
  return api
}

async function setup(context: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'chade-organization-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  const api = fakeApi()
  const load = (more: { offline?: boolean; config?: Config; env?: NodeJS.ProcessEnv } = {}) =>
    loadOrganization(more.config ?? config, { file: join(folder, 'organization.json'), home: folder, env: more.env ?? { CHADE_ORGANIZATION_TOKEN: 'secret' }, offline: more.offline ?? false, fetch: api.fetch, now: Date.parse('2026-12-22T10:00:00Z') })
  return { folder, api, load }
}

test('the address is HTTPS, or HTTP on this machine, and holds no secret', () => {
  const url = (value: string) => parseConfig(`organization:\n  url: ${value}\n`, '/h').organization?.url
  assert.equal(url('https://org.example/chade/'), 'https://org.example/chade')
  assert.equal(url('http://127.0.0.1:8750'), 'http://127.0.0.1:8750')
  assert.throws(() => url('http://org.example'), /starts with https/)
  assert.throws(() => url('https://user:pass@org.example'), /no user, password/)
  assert.throws(() => parseConfig('organization:\n  token: a\n', '/h'), /unknown key token/)
})

test('without an organization, nothing is asked', async (context) => {
  const { api, load } = await setup(context)
  assert.deepEqual(await load({ config: parseConfig('redact: []\n', '/h') }), {})
  assert.equal(api.calls.length, 0)
})

test('the three routes are asked with the token only, and what did not change is not sent again', async (context) => {
  const { folder, api, load } = await setup(context)
  const first = await load()
  assert.deepEqual(first.use, { tool: 'org.example' })
  assert.deepEqual(first.organization?.incidents.values.map((one) => one.id), ['ORG-1'])
  assert.deepEqual(api.calls.map((call) => call.url), ['incidents', 'exceptions', 'config'].map((route) => `https://org.example/chade/v1/${route}`))
  for (const { init } of api.calls) {
    assert.deepEqual(init?.headers, { Accept: 'application/json', Authorization: 'Bearer secret' })
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.body, undefined)
  }
  assert.ok(!(await readFile(join(folder, 'organization.json'), 'utf8')).includes('secret'))
  assert.deepEqual((await load()).organization, first.organization)
  assert.equal((api.calls[3].init?.headers as Record<string, string>)['If-None-Match'], '"incidents"')
  assert.deepEqual(await readdir(folder), ['organization.json'])
})

test('an API that fails, or an offline scan, uses the copy and says how old it is', async (context) => {
  const { folder, api, load } = await setup(context)
  api.fail = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })
  assert.deepEqual(await load(), { use: { tool: 'org.example', problem: 'fetch failed, ECONNREFUSED, and there is no copy, so its data is missing' } })
  api.fail = undefined
  const { organization } = await load()
  api.status = 401
  assert.deepEqual(await load(), { organization, use: { tool: 'org.example', problem: 'it refuses the token, the copy of 2026-12-22 10:00 UTC is used' } })
  const calls = api.calls.length
  assert.match((await load({ offline: true })).use?.problem ?? '', /^not asked, as the scan is offline, the copy of/)
  assert.equal(api.calls.length, calls)
  // forgets the copy of another organization
  const other = parseConfig('organization:\n  url: https://other.example\n', '/h')
  assert.equal(await savedOrganization(other, join(folder, 'organization.json')), undefined)
  assert.deepEqual(await savedOrganization(config, join(folder, 'organization.json')), organization)
})

test('the token is read from a file that no other user can read', async (context) => {
  const { folder, api, load } = await setup(context)
  const withFile = parseConfig('organization:\n  url: https://org.example\n  tokenFile: ~/token\n', '/h')
  assert.match((await load({ config: withFile, env: {} })).use?.problem ?? '', /~\/token, does not exist/)
  await writeFile(join(folder, 'token'), 'from-file\n', { mode: 0o600 })
  assert.equal((await load({ config: withFile, env: {} })).use?.problem, undefined)
  assert.equal((api.calls[0].init?.headers as Record<string, string>).Authorization, 'Bearer from-file')
  assert.match((await load({ env: {} })).use?.problem ?? '', /^no token/)
  if (process.platform === 'win32') return
  await chmod(join(folder, 'token'), 0o644)
  assert.match((await load({ config: withFile, env: {} })).use?.problem ?? '', /chmod 600 ~\/token/)
})

test('a new key has no effect, and a wrong answer or an unknown policy is refused', () => {
  assert.deepEqual(parseOrganization(bodies).incidents.values, [{ id: 'ORG-1', publishers: ['hashicorp'], from: '2026-12-04' }])
  assert.throws(() => parseOrganization({ ...bodies, incidents: { override: 'maybe', values: [] } }), /unknown override/)
  assert.throws(() => parseOrganization({ ...bodies, incidents: { override: 'allow', values: [{ id: 'A' }] } }), /names no publisher/)
  assert.throws(() => parseOrganization({ ...bodies, exceptions: { override: 'allow', values: [{ id: 'A', reason: 'a' }] } }), /no id, reason or last day/)
})

test('the policy of each section decides what the local configuration changes', () => {
  const local = parseConfig(
    ['incidents:', '  - { id: ORG-1, publishers: [mine], from: 2026-01-01 }', '  - { id: OWN, publishers: [own], from: 2026-01-01 }', 'scan: { unusedDays: 90, skip: [images, updates] }', 'inventory: { skip: [/a], tools: [{ name: t, github: me/t }] }'].join('\n'),
    '/h',
  )
  const organization = (override: 'allow' | 'stricter' | 'deny'): Organization => ({
    incidents: { override, values: [{ id: 'ORG-1', publishers: ['org'], from: '2026-12-04' }] },
    exceptions: { override: 'allow', values: [] },
    scan: { override, values: { unusedDays: 60, skip: ['updates'] } },
    inventory: { override: override === 'stricter' ? 'allow' : override, values: [{ name: 't', github: 'org/t' }, { name: 'u', github: 'org/u' }] },
  })
  const publishers = (value: Config) => value.incidents?.map((one) => one.publishers[0])
  const allow = withOrganization(local, organization('allow'))
  assert.deepEqual([publishers(allow), allow.scan], [['mine', 'own'], { unusedDays: 90, skip: ['images', 'updates'] }])
  assert.deepEqual(allow.inventory, { skip: ['/a'], tools: [{ name: 't', github: 'me/t' }, { name: 'u', github: 'org/u' }] })
  const stricter = withOrganization(local, organization('stricter'))
  assert.deepEqual([publishers(stricter), stricter.scan], [['org', 'own'], { unusedDays: 60, skip: ['updates'] }])
  const deny = withOrganization(local, organization('deny'))
  assert.deepEqual([publishers(deny), deny.scan], [['org'], { unusedDays: 60, skip: ['updates'] }])
  assert.deepEqual(deny.inventory?.tools[0].github, 'org/t')
  assert.equal(withOrganization(local, undefined), local)
  // gives the settings of the organization to a user who sets none
  assert.deepEqual(withOrganization(config, organization('allow')).scan, { unusedDays: 60, skip: ['updates'] })
})

test('a pattern of images matches any text at each star', () => {
  assert.ok(globMatches('ghcr.io/devpro/*', 'ghcr.io/devpro/a/b:1'))
  assert.ok(globMatches('*/node:*-alpine', 'docker.io/node:24-alpine'))
  assert.ok(globMatches('node:24', 'node:24'))
  assert.ok(!globMatches('node:24', 'node:24-alpine'))
  assert.ok(!globMatches('ab*ba', 'aba'))
  assert.ok(!globMatches('a*b*c', 'acb'))
})

const finding = (id: string, more: Partial<Finding> = {}): Finding => ({ ecosystem: 'npm', package: 'next', version: 'v1.0.0', ids: ['GHSA-1', id], summary: '', severity: 'critical', malicious: false, tools: [], ...more })
const place = (kind: Place['kind'], label: string, findings: Finding[]): Place => ({ system: 'linux', kind, label, path: label, packages: 1, findings, notes: [], tools: [] })
const accepting = (exceptions: Organization['exceptions']['values']): Organization => ({ ...parseOrganization(bodies), exceptions: { override: 'allow', values: exceptions } })
const until = '2026-12-31'
const reason = 'no release yet'
const now = Date.parse('2026-12-31T23:00:00Z')

test('an exception sets a finding apart until its last day, where all of its keys match', () => {
  const left = (organization: Organization, one: Place, date = now) => acceptFindings([one], organization, date)[0].findings.length
  const installed = place('machine', '~/a', [finding('CVE-2026-1')])
  assert.equal(left(accepting([{ id: 'CVE-2026-1', until, reason }]), installed), 0)
  assert.equal(left(accepting([{ id: 'CVE-2026-1', until, reason }]), installed, now + 3_600_000), 1)
  assert.equal(left(accepting([{ id: 'CVE-2026-2', until, reason }]), installed), 1)
  assert.equal(left(accepting([{ id: 'CVE-2026-1', until, reason, package: 'next', version: '1.0.0' }]), installed), 0)
  assert.equal(left(accepting([{ id: 'CVE-2026-1', until, reason, package: 'next', version: '1.0.1' }]), installed), 1)
  const images = accepting([{ id: 'CVE-2026-1', until, reason, images: ['ghcr.io/devpro/*'] }])
  assert.equal(left(images, installed), 1)
  assert.equal(left(images, place('image', 'a:1, ghcr.io/devpro/b:1', [finding('CVE-2026-1')])), 0)
})

test('a malicious package is accepted only by its version', () => {
  const evil = place('machine', '~/a', [finding('MAL-2026-1', { malicious: true })])
  assert.equal(acceptFindings([evil], accepting([{ id: 'MAL-2026-1', until, reason }]), now)[0].findings.length, 1)
  assert.equal(acceptFindings([evil], accepting([{ id: 'MAL-2026-1', until, reason, package: 'next', version: '1.0.0' }]), now)[0].findings.length, 0)
})

test('what is accepted is in no count and no alert, and the terminal still names it', () => {
  const places = [place('machine', '~/a', [finding('MAL-2026-1', { malicious: true })]), place('machine', '~/b', [finding('MAL-2026-1', { malicious: true })])]
  const scanned = { machine: 'PC', date: '2026-12-22T10:00:00.000Z', places, tools: [], skipped: [] }
  const organization = accepting([{ id: 'MAL-2026-1', until: '2999-12-31', reason, package: 'next', version: '1.0.0' }])
  assert.equal(alertsFrom(scanned, undefined).length, 1)
  assert.equal(alertsFrom(scanned, undefined, organization).length, 0)
  const shown = { ...scanned, places: acceptFindings(places, organization) }
  assert.equal(countsOf(shown).malicious, 0)
  assert.match(renderScan(shown), /^Accepted by the organization, and not counted\n {2}next v1\.0\.0 {2}GHSA-1 {2}until 2999-12-31, in 2 place\(s\): no release yet$/m)
  // leaves the saved scan as it was, so that the findings come back
  assert.equal(scanned.places[0].findings.length, 1)
})
