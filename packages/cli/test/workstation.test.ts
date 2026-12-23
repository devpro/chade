import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Disk, RuleId, Scan } from '@chade/daemon'
import type { Run } from '../src/exec.js'
import type { Outcomes } from '../src/outcome.js'
import type { Host, System } from '../src/system.js'
import { Windows } from '../src/windows.js'
import { workstationRules } from '../src/workstation.js'

const linuxOnly = { skip: process.platform === 'win32' }
const NOW = Date.parse('2026-12-23T12:00:00Z')
const answer = (stdout: string, code = 0) => ({ code, stdout, stderr: '' })
const linux: System = { kind: 'linux', id: 'linux' }
const windows: System = { kind: 'windows', id: 'windows' }
const hostOf = (home: string, run: Run = async () => answer('', 1)): Host => ({ machine: 'TEST-PC', home, run, systems: [linux, windows], windows: new Windows(run) })
const found = (rules: Outcomes, id: RuleId) => rules.find(([rule]) => rule === id)?.[1]
const textsOf = (rules: Outcomes, id: RuleId) => found(rules, id)?.notes.map((note) => note.text)

test('Windows gives its protections from the registry, and an absent value is unknown', async () => {
  const run: Run = async (_, args) => {
    const line = args.join(' ')
    if (line.includes('PublicProfile')) return answer('    EnableFirewall    REG_DWORD    0x0\r\n')
    if (line.includes('SecureBoot')) return answer('', 1)
    return answer('    X    REG_DWORD    0x1\r\n')
  }
  const rules = await workstationRules(windows, hostOf('/nowhere', run), {})
  assert.deepEqual([found(rules, 'firewall')?.state, textsOf(rules, 'firewall')], ['fail', ['is off on a public network']])
  assert.equal(found(rules, 'secure-boot')?.state, 'unknown')
  assert.equal(found(rules, 'account-control')?.state, 'pass')
  assert.equal(found(rules, 'private-keys'), undefined)
})

test('Linux gives the private keys that others read and the passwords kept in clear, never their content', linuxOnly, async () => {
  const home = await mkdtemp(join(tmpdir(), 'chade-home-'))
  const empty = await workstationRules(linux, hostOf(home), {})
  assert.equal(found(empty, 'private-keys'), undefined)
  assert.equal(found(empty, 'stored-passwords')?.state, 'pass')

  await mkdir(join(home, '.ssh'))
  await mkdir(join(home, '.docker'))
  for (const [name, text, mode] of [['id_a', '-----BEGIN OPENSSH PRIVATE KEY-----', 0o600], ['id_b', '-----BEGIN RSA PRIVATE KEY-----', 0o644], ['id_b.pub', 'ssh-rsa x', 0o644]] as const) {
    await writeFile(join(home, '.ssh', name), text)
    await chmod(join(home, '.ssh', name), mode)
  }
  await writeFile(join(home, '.docker', 'config.json'), '{"auths":{"ghcr.io":{"auth":"SECRET"},"docker.io":{}}}')
  await writeFile(join(home, '.git-credentials'), 'https://me:SECRET@example.test')
  const rules = await workstationRules(linux, hostOf(home), {})
  assert.deepEqual(found(rules, 'private-keys')?.notes.map((note) => note.file), ['~/.ssh/id_b'])
  assert.deepEqual(textsOf(rules, 'stored-passwords'), ['keeps the sign-ins of git', 'keeps the sign-in of ghcr.io'])
  assert.doesNotMatch(JSON.stringify(rules), /SECRET/)
})

test('the free space and the age of the checks and of the snapshot are compared with their limits', async () => {
  const disk = (available: number): Disk => ({ machine: 'TEST-PC', date: '', measures: [{ system: 'linux', separator: '/', usage: { size: 105, used: 100 - available, available }, threshold: 0, tree: { name: '/', bytes: 0, kind: 'folder' }, unreadable: [] }] })
  const scan = (date: string): Scan => ({ machine: 'TEST-PC', date, places: [], tools: [], skipped: [] })
  const read = (date: string, more = {}) => workstationRules(linux, hostOf('/nowhere', async () => answer(date)), { store: '/store', now: NOW, ...more })
  const good = await read('2026-12-01T00:00:00Z', { disk: disk(10), scan: scan('2026-12-20T00:00:00Z') })
  assert.equal(found(good, 'free-disk')?.state, 'pass')
  assert.equal(found(good, 'recent-snapshot')?.state, 'pass')
  // knows the scan but no inventory
  assert.equal(found(good, 'recent-checks')?.state, 'unknown')
  const old = await read('2026-10-01T00:00:00Z', { disk: disk(9), scan: scan('2026-12-01T00:00:00Z') })
  assert.deepEqual(textsOf(old, 'free-disk'), ['9% is free'])
  assert.deepEqual(textsOf(old, 'recent-checks'), ['the last scan is 22 days old: chade scan makes one'])
  assert.deepEqual(textsOf(old, 'recent-snapshot'), ['the last snapshot is 83 days old: chade snapshot takes one'])
  assert.deepEqual(textsOf(await read(''), 'recent-snapshot'), ['no snapshot yet: chade snapshot takes one'])
  assert.equal(found(await workstationRules(linux, hostOf('/nowhere'), {}), 'recent-snapshot'), undefined)
})
