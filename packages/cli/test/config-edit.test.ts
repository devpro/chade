import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { addToConfig, getFromConfig, removeFromConfig, setInConfig, unsetInConfig } from '../src/config-edit.js'
import { initialConfig, parseConfig } from '../src/config.js'

const home = '/home/me'
const context = { home, cwd: '/home/me/work' }
const start = initialConfig('/home/me/system-snapshots', ['linux'])

test('add writes paths from the home with ~, one per line, and keeps the comments', () => {
  const change = addToConfig(start, 'linux.files', ['/home/me/.bashrc', '~/.gitconfig', 'notes.txt'], {}, context)
  assert.deepEqual(change.changed, ['~/.bashrc', '~/.gitconfig', '~/work/notes.txt'])
  assert.match(change.text, /files:\n {4}- ~\/\.bashrc\n {4}- ~\/\.gitconfig\n/)
  assert.match(change.text, /# chade discover --add adds/)
  assert.deepEqual(parseConfig(change.text, home).linux?.files, ['~/.bashrc', '~/.gitconfig', '~/work/notes.txt'])
})

test('add leaves a value already there, the same path written another way included', () => {
  const once = addToConfig(start, 'linux.repos', ['~/repos'], {}, context).text
  const again = addToConfig(once, 'linux.repos', ['/home/me/repos', '/srv/git'], {}, context)
  assert.deepEqual(again.unchanged, ['~/repos'])
  assert.deepEqual(parseConfig(again.text, home).linux?.repos, ['~/repos', '/srv/git'])
})

test('add creates the section and the list that are missing', () => {
  const text = addToConfig('store: /s\n', 'provisioning.linux.profiles', ['base', 'security'], {}, context).text
  assert.deepEqual(parseConfig(text, home).provisioning, { linux: { profiles: ['base', 'security'] } })
  const windows = addToConfig('store: /s\nwindows:\n', 'windows.files', [String.raw`%USERPROFILE%\.wslconfig`], {}, context).text
  assert.match(windows, /- '%USERPROFILE%\\\.wslconfig'/)
})

test('a custom entry takes its command or its repository', () => {
  const inventory = addToConfig(start, 'linux.inventories', ['pip'], { command: 'pip list --user' }, context).text
  assert.deepEqual(parseConfig(inventory, home).linux?.inventories.at(-1), { name: 'pip', command: 'pip list --user' })
  const tool = addToConfig(start, 'inventory.tools', ['task'], { github: 'go-task/task' }, context).text
  assert.deepEqual(parseConfig(tool, home).inventory?.tools, [{ name: 'task', github: 'go-task/task' }])
  assert.throws(() => addToConfig(start, 'inventory.tools', ['task'], {}, context), /needs --github/)
  assert.throws(() => addToConfig(start, 'linux.files', ['~/a'], { command: 'ls' }, context), /--command applies/)
})

test('a value that chade refuses leaves the configuration as it is', () => {
  assert.throws(() => addToConfig(start, 'linux.inventories', ['brew'], {}, context), /brew is not one of/)
  assert.throws(() => addToConfig(start, 'cleanup', ['journal'], {}, context), /not a key of the configuration/)
  assert.throws(() => addToConfig(start, 'linux.color', ['red'], {}, context), /not a key of the configuration/)
  assert.throws(() => addToConfig(start, 'machine', ['laptop'], {}, context), /not a list, chade config set/)
})

test('remove takes a value, or a custom entry by its name', () => {
  const text = addToConfig(start, 'linux.inventories', ['git-config'], {}, context).text
  const custom = addToConfig(text, 'linux.inventories', ['pip'], { command: 'pip list --user' }, context).text
  const change = removeFromConfig(custom, 'linux.inventories', ['pip', 'brew'], context)
  assert.deepEqual(change.changed, ['pip'])
  assert.deepEqual(change.unchanged, ['brew'])
  assert.deepEqual(parseConfig(change.text, home).linux?.inventories, parseConfig(text, home).linux?.inventories)
})

test('unset removes the cleanup key that chade init wrote', () => {
  const change = unsetInConfig(`${start}cleanup:\n  - journal\n`, 'cleanup', context)
  assert.equal(change.removed, true)
  assert.doesNotMatch(change.text, /cleanup/)
})

test('set gives a value, or replaces a list', () => {
  assert.equal(parseConfig(setInConfig(start, 'machine', ['laptop'], context), home).machine, 'laptop')
  assert.equal(parseConfig(setInConfig(start, 'daily', ['false'], context), home).daily, false)
  assert.equal(parseConfig(setInConfig(start, 'scan.unusedDays', ['60'], context), home).scan?.unusedDays, 60)
  // resolves against the current drive on Windows so the expected path matches the platform
  assert.equal(parseConfig(setInConfig(start, 'store', ['/home/me/notes/machines'], context), home).store, resolve('/home/me/notes/machines'))
  assert.deepEqual(parseConfig(setInConfig(start, 'linux.inventories', ['apt-manual', 'git-config'], context), home).linux?.inventories, ['apt-manual', 'git-config'])
  assert.deepEqual(parseConfig(setInConfig(start, 'linux.inventories', [], context), home).linux?.inventories, [])
  assert.throws(() => setInConfig(start, 'daily', ['maybe'], context), /true or false/)
  assert.throws(() => setInConfig(start, 'machine', ['a', 'b'], context), /takes one value/)
})

test('get prints a value, a list one line per value, nothing when not set', () => {
  const text = addToConfig(addToConfig(start, 'linux.repos', ['~/repos', '~/src'], {}, context).text, 'linux.inventories', ['pip'], { command: 'pip list' }, context).text
  assert.equal(getFromConfig(text, 'store'), '/home/me/system-snapshots')
  assert.equal(getFromConfig(text, 'linux.repos'), '~/repos\n~/src')
  assert.match(getFromConfig(text, 'linux.inventories') ?? '', /\npip, pip list$/)
  assert.equal(getFromConfig(text, 'machine'), undefined)
})

test('unset removes a key, a section or the store', () => {
  const both = initialConfig('/s', ['windows', 'linux'])
  const change = unsetInConfig(both, 'windows', context)
  assert.equal(change.removed, true)
  assert.equal(parseConfig(change.text, home).windows, undefined)
  assert.equal(unsetInConfig(change.text, 'windows', context).removed, false)
  const unset = unsetInConfig(both, 'store', context)
  assert.equal(unset.removed, true)
  assert.equal(parseConfig(unset.text, home).store, undefined)
})

test('a relative path is read from the current folder, of Windows as well', () => {
  const windows = { home: String.raw`C:\Users\me`, cwd: String.raw`C:\Users\me\source` }
  const change = addToConfig('store: /s\nwindows:\n', 'windows.repos', ['repos'], {}, windows)
  assert.deepEqual(change.changed, [String.raw`C:\Users\me\source\repos`])
})

test('an incident is added with its publishers and its days, printed on one line, and removed by its id', () => {
  const options = { publisher: ['hashicorp', 'github.com/acme'], from: '2026-12-04', reference: 'https://example.org/a' }
  const { text } = addToConfig(start, 'incidents', ['HCSEC-2026-64'], options, context)
  assert.deepEqual(parseConfig(text, home).incidents, [{ id: 'HCSEC-2026-64', publishers: options.publisher, from: '2026-12-04', reference: 'https://example.org/a' }])
  assert.equal(getFromConfig(text, 'incidents'), 'HCSEC-2026-64, hashicorp github.com/acme, since 2026-12-04')
  assert.deepEqual(addToConfig(text, 'incidents', ['HCSEC-2026-64'], options, context).unchanged, ['HCSEC-2026-64'])
  assert.deepEqual(parseConfig(removeFromConfig(text, 'incidents', ['HCSEC-2026-64'], context).text, home).incidents, [])
  assert.throws(() => addToConfig(start, 'incidents', ['A'], { publisher: ['a'] }, context), /needs --publisher, and --from/)
  assert.throws(() => addToConfig(start, 'linux.repos', ['~/a'], { from: '2026-12-04' }, context), /apply to incidents/)
  assert.throws(() => setInConfig(start, 'incidents', ['A'], context), /chade config add incidents/)
})

test('the organization is an address, then the file of its token, written from the home', () => {
  const text = setInConfig(start, 'organization.url', ['https://org.example'], context)
  const both = setInConfig(text, 'organization.tokenFile', ['/home/me/.chade/token'], context)
  assert.deepEqual(parseConfig(both, home).organization, { url: 'https://org.example', tokenFile: '~/.chade/token' })
  assert.throws(() => setInConfig(start, 'organization.url', ['http://org.example'], context), /https/)
  assert.equal(parseConfig(unsetInConfig(both, 'organization', context).text, home).organization, undefined)
})

test('the settings of the compliance are added and removed', () => {
  const images = addToConfig(start, 'compliance.images', ['ghcr.io/owner/*'], {}, context).text
  const text = addToConfig(images, 'compliance.skip', ['/home/me/repos/app/samples'], {}, context).text
  assert.deepEqual(parseConfig(text, home).compliance, { images: ['ghcr.io/owner/*'], baseImages: [], skip: ['~/repos/app/samples'] })
  assert.equal(parseConfig(unsetInConfig(text, 'compliance', context).text, home).compliance, undefined)
})
