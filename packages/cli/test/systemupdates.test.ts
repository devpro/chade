import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  aptPlace,
  cvrfMonths,
  indexCvrf,
  loadMsrc,
  readAptUpgradable,
  readWindowsUpdates,
  windowsPlace,
  type MsrcIndex,
} from '../src/systemupdates.js'

const fixture = (name: string) => readFile(join(import.meta.dirname, 'fixtures', name), 'utf8')

test('Windows Update gives each missing update with its KB, its level and the CVEs it fixes, the security ones alone kept', async () => {
  const updates = readWindowsUpdates(await fixture('windows-update.json'))
  // leaves out the tool that removes malware and the definitions of Defender, which fix no vulnerability of the machine
  assert.deepEqual(
    updates.map((one) => [one.title, one.kb, one.severity, one.cves.length]),
    [
      ['2026-12 .NET 10.0.16 Security Update for x64 Client', '5137383', 'Important', 3],
      ['2026-12 .NET Framework Security Update', '5137299', undefined, 0],
      ['2026-12 Security Update (26300.10248)', '5135566', undefined, 0],
    ],
  )
  assert.deepEqual(readWindowsUpdates(''), [])
})

test('the advisories of a month name the CVEs each KB fixes, with the highest score for the products of that KB', async () => {
  const index = indexCvrf(JSON.parse(await fixture('msrc-cvrf-2026-Dec.json')))
  assert.deepEqual(index['5137299'], [{ cve: 'CVE-2026-142748', title: '.NET Framework Remote Code Execution Vulnerability', score: 9.8, severity: 'Critical' }])
  assert.deepEqual(
    index['5135566'].map((one) => [one.cve, one.score]),
    [
      ['CVE-2026-103566', 8.2],
      ['CVE-2026-105576', 4.7],
    ],
  )
})

test('an update is looked up in the advisories of its month and of the month before, as it can be released again later', () => {
  assert.deepEqual(cvrfMonths(['2026-12-08T00:00:00.0000000', '2026-12-09T00:00:00.0000000', '2027-01-13T00:00:00.0000000']), ['2026-Nov', '2026-Dec', '2027-Jan'])
})

test('each CVE of a missing update is a finding, its level from its score, and an update without a known CVE is one finding at the level Microsoft gives', async () => {
  const updates = readWindowsUpdates(await fixture('windows-update.json'))
  const index: MsrcIndex = indexCvrf(JSON.parse(await fixture('msrc-cvrf-2026-Dec.json')))
  const place = windowsPlace('windows', updates, index)
  assert.equal(place.kind, 'system')
  assert.equal(place.label, 'Windows Update')
  const framework = place.findings.filter((one) => one.package === '2026-12 .NET Framework Security Update')
  assert.deepEqual(framework, [
    {
      ecosystem: 'Windows Update',
      package: '2026-12 .NET Framework Security Update',
      version: '',
      ids: ['CVE-2026-142748', 'KB5137299'],
      summary: '.NET Framework Remote Code Execution Vulnerability',
      severity: 'critical',
      fixed: 'KB5137299',
      malicious: false,
      tools: ['Windows Update'],
    },
  ])
  assert.deepEqual(
    place.findings.filter((one) => one.fixed === 'KB5135566').map((one) => [one.ids[0], one.severity]),
    [
      ['CVE-2026-103566', 'high'],
      ['CVE-2026-105576', 'medium'],
    ],
  )
  // takes the level of the .NET update for the CVEs it names itself, which the advisories of the fixture leave out
  assert.deepEqual(
    place.findings.filter((one) => one.fixed === 'KB5137383').map((one) => [one.ids[0], one.severity, one.summary]),
    [
      ['CVE-2026-133284', 'high', '2026-12 .NET 10.0.16 Security Update for x64 Client'],
      ['CVE-2026-133298', 'high', '2026-12 .NET 10.0.16 Security Update for x64 Client'],
      ['CVE-2026-133302', 'high', '2026-12 .NET 10.0.16 Security Update for x64 Client'],
    ],
  )
  // keeps an update with no CVE of its own as a finding when the advisories are missing
  const alone = windowsPlace('windows', updates, {})
  assert.deepEqual(
    alone.findings.filter((one) => one.fixed === 'KB5137299').map((one) => [one.ids, one.severity]),
    [[['KB5137299'], 'unknown']],
  )
})

test('the advisories of a month are downloaded once, kept, and read from what is kept when offline or when the download fails', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'chade-msrc-'))
  try {
    const text = await fixture('msrc-cvrf-2026-Dec.json')
    const asked: string[] = []
    const online = async (url: string) => {
      asked.push(url)
      return new Response(text)
    }
    const first = await loadMsrc(['2026-Dec'], { folder, offline: false, fetch: online })
    assert.deepEqual(asked, ['https://api.msrc.microsoft.com/cvrf/v3.0/cvrf/2026-Dec'])
    assert.equal(first.index['5137299'][0].cve, 'CVE-2026-142748')
    assert.deepEqual(first.problems, [])
    const failing = async () => new Response('', { status: 503 })
    const kept = await loadMsrc(['2026-Dec'], { folder, offline: false, fetch: failing })
    assert.equal(kept.index['5137299'][0].cve, 'CVE-2026-142748')
    assert.deepEqual(kept.problems, ['the advisories of 2026-Dec cannot be downloaded, api.msrc.microsoft.com answered 503, and those kept are read'])
    const offline = await loadMsrc(['2026-Dec', '2026-Nov'], { folder, offline: true, fetch: failing })
    assert.equal(offline.index['5137299'][0].cve, 'CVE-2026-142748')
    assert.deepEqual(offline.problems, ['the advisories of 2026-Nov were never downloaded'])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test('apt gives the packages that a security pocket upgrades, and the age of its lists as a note', async () => {
  // reads the last line of the fixture, of libssl3t64, which is made up, as the machine it comes from had installed every security update
  const upgrades = readAptUpgradable(await fixture('apt-upgradable.txt'))
  assert.deepEqual(upgrades, [{ name: 'libssl3t64', current: '3.0.13-0ubuntu3.6', candidate: '3.0.13-0ubuntu3.7', suite: 'noble-security' }])
  const now = Date.parse('2026-12-09T00:00:00Z')
  const place = aptPlace('wsl-ubuntu', 'Ubuntu', upgrades, Date.parse('2026-11-29T00:00:00Z'), now)
  assert.equal(place.label, 'apt')
  assert.deepEqual(place.findings, [
    {
      ecosystem: 'Ubuntu',
      package: 'libssl3t64',
      version: '3.0.13-0ubuntu3.6',
      ids: [],
      summary: 'A security update of noble-security',
      severity: 'unknown',
      fixed: '3.0.13-0ubuntu3.7',
      malicious: false,
      tools: ['apt'],
    },
  ])
  assert.deepEqual(place.notes, ['the package lists are 10 days old, so a newer update is not known: sudo apt update reads them again'])
  assert.deepEqual(aptPlace('wsl-ubuntu', 'Ubuntu', [], now - 3600_000, now).notes, [])
})
