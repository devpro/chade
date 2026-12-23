import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { configPath, initialConfig, parseConfig, SCAN_PARTS, SCHEMA_URL, TOP_KEYS } from '../src/config.js'
import { INVENTORIES } from '../src/inventories.js'

const home = '/home/me'

test('a minimal configuration is a store and one system', () => {
  const config = parseConfig('store: ~/snapshots\nlinux:\n  files: [/etc/wsl.conf]\n', home)
  // resolves against the current drive on Windows so the expected path matches the platform
  assert.equal(config.store, resolve('/home/me/snapshots'))
  assert.deepEqual(config.linux, { files: ['/etc/wsl.conf'], inventories: [], repos: [] })
  assert.equal(config.windows, undefined)
})

test('a configuration without a store reads, and init writes none when it is not given', () => {
  assert.equal(parseConfig('linux: {}\n', home).store, undefined)
  const written = initialConfig(undefined, ['linux'])
  assert.doesNotMatch(written, /^store:/m)
  assert.equal(parseConfig(written, home).store, undefined)
})

test('a custom inventory is a name and a command', () => {
  const config = parseConfig('store: /s\nlinux:\n  inventories:\n    - apt-manual\n    - name: pip\n      command: pip list\n', home)
  assert.deepEqual(config.linux?.inventories, ['apt-manual', { name: 'pip', command: 'pip list' }])
})

test('a mistake names what is wrong', () => {
  assert.throws(() => parseConfig("store: ''\n", home), /store is the path of a git repository/)
  assert.throws(() => parseConfig('store: relative\n', home), /not an absolute path/)
  assert.throws(() => parseConfig('store: /s\nlinx: {}\n', home), /unknown key linx/)
  assert.throws(() => parseConfig('store: /s\nlinux:\n  files: [etc/wsl.conf]\n', home), /not an absolute path/)
  assert.throws(() => parseConfig('store: /s\nlinux:\n  inventories: [brew]\n', home), /brew is not one of/)
  assert.throws(() => parseConfig('store: /s\nlinux:\n  inventories: [{name: git-repos, command: ls}]\n', home), /unique file name/)
  assert.throws(() => parseConfig('store: /s\nmachine: ../up\n', home), /machine is a folder name/)
  assert.throws(() => parseConfig('store: /s\nredact: ["("]\n', home), /not a valid regular expression/)
})

test('a cleanup key, which chade init wrote, is read and ignored', () => {
  const config = parseConfig('store: /s\ncleanup:\n  - journal\n  - name: jetbrains\n    command: rm -rf ~/.cache/JetBrains\n', home)
  assert.equal('cleanup' in config, false)
  assert.doesNotMatch(initialConfig('/s', ['linux']), /cleanup/)
})

test('a Windows file is a drive path or starts with a variable', () => {
  const config = parseConfig("store: /s\nwindows:\n  files: ['%USERPROFILE%\\.wslconfig', 'C:\\tools\\a.json']\n", home)
  assert.deepEqual(config.windows?.files, ['%USERPROFILE%\\.wslconfig', 'C:\\tools\\a.json'])
})

test('the configuration written by init reads back, with a section for each system of the run', () => {
  const wsl = parseConfig(initialConfig('/home/me/snapshots', ['windows', 'linux']), home)
  assert.ok(wsl.linux?.inventories.includes('apt-manual'))
  assert.ok(wsl.windows?.inventories.includes('winget'))
  const linux = parseConfig(initialConfig('/s', ['linux']), home)
  assert.equal(linux.windows, undefined)
  const windows = parseConfig(initialConfig('/s', ['windows']), home)
  assert.equal(windows.linux, undefined)
  assert.ok(windows.windows?.inventories.includes('scheduled-tasks'))
})

test('CHADE_CONFIG moves the configuration file', () => {
  assert.equal(configPath({}, home), join(home, '.chade', 'config.yml'))
  assert.equal(configPath({ CHADE_CONFIG: '/tmp/c.yml' }, home), '/tmp/c.yml')
})

test('the schema gives the keys and the names that the parser accepts', async () => {
  const schema = JSON.parse(await readFile(new URL('../schema/config.schema.json', import.meta.url), 'utf8')) as {
    $id: string
    properties: Record<string, unknown> & { scan: { properties: { skip: { items: { enum: string[] } } } } }
    $defs: Record<string, { enum?: string[] }>
  }
  assert.equal(schema.$id, SCHEMA_URL)
  assert.deepEqual(Object.keys(schema.properties), TOP_KEYS)
  assert.deepEqual(schema.properties.scan.properties.skip.items.enum, SCAN_PARTS)
  assert.deepEqual(schema.$defs.linuxInventory.enum, INVENTORIES.linux.map((inventory) => inventory.name))
  assert.deepEqual(schema.$defs.windowsInventory.enum, INVENTORIES.windows.map((inventory) => inventory.name))
  assert.ok(initialConfig('/s', ['linux']).startsWith(`# yaml-language-server: $schema=${SCHEMA_URL}\n`))
})

test('an incident has publishers and days that exist, and a mistake names it', () => {
  const read = (entry: string) => parseConfig(`incidents:\n  - ${entry}\n`, home).incidents
  assert.deepEqual(read('{ id: A-1, publishers: [hashicorp], from: 2026-12-04 }'), [{ id: 'A-1', publishers: ['hashicorp'], from: '2026-12-04' }])
  assert.throws(() => read('{ publishers: [hashicorp], from: 2026-12-04 }'), /has an id/)
  assert.throws(() => read('{ id: A-1, publishers: [], from: 2026-12-04 }'), /A-1 names no publisher/)
  assert.throws(() => read('{ id: A-1, publishers: ["hashicorp/*"], from: 2026-12-04 }'), /is not a publisher/)
  assert.throws(() => read('{ id: A-1, publishers: [a], from: 2026-02-30 }'), /from is a day/)
  assert.throws(() => read('{ id: A-1, publishers: [a], from: 2026-12-04, to: 2026-12-03 }'), /to is before from/)
  assert.throws(() => read('{ id: A-1, publishers: [a], from: 2026-12-04, reference: "javascript:alert(1)" }'), /http or https address/)
  assert.throws(() => read('{ id: A-1, publishers: [a], from: 2026-12-04 }\n  - { id: A-1, publishers: [a], from: 2026-12-04 }'), /A-1 is there twice/)
})

test('compliance takes names of images without a tag, and folders', () => {
  const config = parseConfig('compliance:\n  images: [ghcr.io/owner/*, "localhost:5000/app"]\n  skip: [~/repos/old]\n', home)
  assert.deepEqual(config.compliance, { images: ['ghcr.io/owner/*', 'localhost:5000/app'], baseImages: [], skip: ['~/repos/old'] })
  assert.throws(() => parseConfig('compliance:\n  baseImages: ["node:24"]\n', home), /node:24 is not the name of an image without its tag/)
  assert.throws(() => parseConfig('compliance:\n  rules: []\n', home), /unknown key rules/)
})
