import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Run } from '../src/exec.js'
import { endNote, inRange, loadAdvisories, nodeFindings, readOsvNode, readProject } from '../src/nodeadvisories.js'
import { imageVersions, linuxRuntimes, readWindowsRuntimes, runsHere, versionIn, type Versions } from '../src/runtimes.js'
import type { Host } from '../src/system.js'

const PROJECT = {
  1: { cve: ['CVE-2026-111497'], vulnerable: '22.x || 24.x || 26.x', patched: '^22.23.4 || ^24.22.1 || ^26.12.1', description: 'Brotli', severity: 'high' },
}
const OSV = {
  vulns: [
    {
      id: 'GHSA-x786-6gw9-p85p',
      aliases: ['CVE-2026-143945'],
      summary: 'JSON.parse',
      database_specific: { severity: 'CRITICAL' },
      affected: [{ package: { name: 'node', ecosystem: 'npm' }, ranges: [{ events: [{ introduced: '26.0.0' }, { fixed: '26.15.1' }] }] }],
    },
  ],
}
const advisories = [...readProject(PROJECT), ...readOsvNode(OSV)]

test('a version has the advisories of its ranges, with the fix of its own major version', () => {
  const found = (version: string) => nodeFindings(version, advisories).map((one) => [one.ids.at(-1), one.severity, one.fixed])
  assert.deepEqual(found('26.14.0'), [['CVE-2026-143945', 'critical', '26.15.1']])
  assert.deepEqual(found('26.12.0'), [
    ['CVE-2026-111497', 'high', '26.12.1'],
    ['CVE-2026-143945', 'critical', '26.15.1'],
  ])
  assert.deepEqual(found('24.21.0'), [['CVE-2026-111497', 'high', '24.22.1']])
  for (const version of ['26.15.1', '24.22.1', '22.24.0']) assert.deepEqual(found(version), [], version)
})

test('the ranges of the project are read in each of the forms it uses', () => {
  assert.ok(inRange('10.2.0', '<= 10') && !inRange('11.0.0', '<= 10'))
  assert.ok(inRange('10.9.1', '^6.14.4 || >= 10.9.0') && !inRange('10.8.0', '^6.14.4 || >= 10.9.0'))
  assert.ok(inRange('4.4.3', '^5.10.0 || 4.4.2') && !inRange('4.4.1', '^5.10.0 || 4.4.2'))
  assert.ok(inRange('6.1.0', '4.x || 6.x  || 8.x') && !inRange('5.1.0', ''))
})

test('a major version past its end says so, as the advisories do not name it', () => {
  const now = Date.parse('2026-12-18')
  assert.match(endNote('20.20.2', { 20: '2026-04-30' }, now) ?? '', /past its end of life since 2026-04-30/)
  assert.equal(endNote('24.1.0', { 24: '2028-04-30' }, now), undefined)
})

test('a source that does not answer keeps what it gave before and is named', async () => {
  const kept = { node: advisories, ends: {}, exploited: ['CVE-1'] }
  const { advisories: read, problems } = await loadAdvisories(() => Promise.resolve(new Response('', { status: 503 })), kept)
  assert.deepEqual([...problems.keys()].sort(), ['CISA', 'nodejs.org', 'osv.dev'])
  assert.equal(read.node.length, 2)
  assert.deepEqual(read.exploited, ['CVE-1'])
})

function elf(version: string, machine = process.arch === 'arm64' ? 0xb7 : 0x3e): Buffer {
  const header = Buffer.alloc(20)
  header.write('\x7fELF', 0, 'latin1')
  header.writeUInt16LE(machine, 18)
  return Buffer.concat([header, Buffer.from(`\0https://nodejs.org/download/release/v${version}/node-v${version}.tar.gz\0`)])
}

test('the version is read in the file, and a Node.js of another system is left out', () => {
  assert.equal(versionIn(elf('26.14.0')), '26.14.0')
  assert.equal(versionIn(Buffer.from('https://nodejs.org/download/alpha/v27.0.0-alpha.0.3.0/x')), '27.0.0-alpha.0.3.0')
  assert.equal(versionIn(Buffer.from('https://nodejs.org/download/ and no more')), undefined)
  assert.ok(runsHere(elf('1.0.0', 0x3e), 'x64') && !runsHere(elf('1.0.0', 0xb7), 'x64') && !runsHere(Buffer.alloc(20, 'MZ'), 'x64'))
})

test('a process that still runs a replaced file is found with the version it runs', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'chade-runtimes-'))
  try {
    const path = join(root, 'bin', 'node')
    await mkdir(join(root, 'bin'))
    await writeFile(path, elf('26.15.1'))
    for (const pid of ['12', '13']) await mkdir(join(root, 'proc', pid), { recursive: true })
    await symlink(path, join(root, 'proc', '12', 'exe'))
    // Linux opens the old file through this link, which a file of that very name stands for here.
    await writeFile(`${path} (deleted)`, elf('26.14.0'))
    await symlink(`${path} (deleted)`, join(root, 'proc', '13', 'exe'))
    const run: Run = () => Promise.resolve({ code: 1, stdout: `${path}\n`, stderr: 'find: Permission denied' })
    const versions: Versions = {}
    const found = await linuxRuntimes({ run } as Host, root, versions, join(root, 'proc'))
    assert.deepEqual(found, [
      { path, version: '26.15.1', running: ['process 12'] },
      { path, version: '26.14.0', running: ['process 13'], replaced: true },
    ])
    assert.equal(versions[path].version, '26.15.1')
  } finally {
    await rm(root, { recursive: true })
  }
})

test('the Node.js of Windows and of the images are read from what Windows and Docker say', () => {
  const path = String.raw`C:\Program Files\nodejs\node.exe`
  assert.deepEqual(readWindowsRuntimes(JSON.stringify({ Files: [{ Path: path, Version: '26.14.0' }, { Path: 'x', Version: null }], Running: [{ Id: 7, Path: path.toUpperCase() }] })), [{ path, version: '26.14.0', running: ['process 7'] }])
  assert.deepEqual(imageVersions('sha256:a ["PATH=/bin","NODE_VERSION=26.15.0"]\nsha256:b ["NODE_VERSION=22"]\nsha256:c null\n'), [{ id: 'sha256:a', version: '26.15.0' }])
})
