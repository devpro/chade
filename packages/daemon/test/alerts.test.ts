import assert from 'node:assert/strict'
import { test } from 'node:test'
import { alertsOf, currentAlerts, withWatch, type Watch } from '../src/alerts.js'
import { WINDOWS_UPDATE, type Finding, type Place, type Scan } from '../src/scan.js'

const finding = (name: string, version: string, ids: string[], severity: Finding['severity'], fixed?: string): Finding => ({ ecosystem: 'npm', package: name, version, ids, summary: name, severity, ...(fixed ? { fixed } : {}), malicious: false, tools: [] })
const place = (kind: Place['kind'], label: string, findings: Finding[], more: Partial<Place> = {}): Place => ({ system: 'linux', kind, label, path: label, packages: 0, findings, notes: [], tools: [], ...more })

// models three real-world urgent vulnerabilities that justify alerts
const NODE = finding('Node.js', '26.14.0', ['GHSA-x786-6gw9-p85p', 'CVE-2026-143945'], 'critical', '26.15.1')
const NEMESIIS: Finding = { ...finding('2026-12 .NET Framework Security Update', '', ['CVE-2026-142748', 'KB5137299'], 'critical', 'KB5137299'), ecosystem: WINDOWS_UPDATE }
const REACT2SHELL = finding('next', '15.3.2', ['GHSA-9qr9-h5gf-34mp', 'CVE-2025-55182'], 'critical', '15.3.6')
const EXPLOITED = new Set(['CVE-2026-142748', 'CVE-2025-55182', 'CVE-2026-105519', 'CVE-2019-2215'])

test('the vulnerabilities everyone had to act on raise an alert, named by their CVE', () => {
  const alerts = alertsOf([place('runtime', 'node.exe', [NODE]), place('system', WINDOWS_UPDATE, [NEMESIIS]), place('repository', 'node_modules', [REACT2SHELL])], EXPLOITED)
  assert.deepEqual(
    alerts.map((alert) => [alert.reason, alert.ids[0], alert.fixed]),
    [
      ['exploited', 'CVE-2026-142748', 'KB5137299'],
      ['exploited', 'CVE-2025-55182', '15.3.6'],
      ['critical', 'CVE-2026-143945', '26.15.1'],
    ],
  )
})

test('a level below critical raises an alert only when attackers use the vulnerability', () => {
  const update = (id: string): Finding => ({ ...NEMESIIS, package: id, ids: [id], severity: 'high' })
  assert.deepEqual(alertsOf([place('system', WINDOWS_UPDATE, [update('CVE-2026-105519'), update('CVE-2026-103566')])], EXPLOITED).map((alert) => alert.ids[0]), ['CVE-2026-105519'])
})

test('a package that is not both critical and attacked, an image and a cache raise nothing, and a malicious package always does', () => {
  const http2 = finding('golang.org/x/net', '0.6.0', ['CVE-2019-2215'], 'high')
  const tar = finding('tar', '7.5.10', ['CVE-2026-1'], 'critical')
  const headers = finding('linux-libc-dev', '6.1', ['CVE-2019-2215'], 'critical')
  const cached = place('runtime', '~/.nuget/packages/node', [NODE], { cached: true })
  assert.deepEqual(alertsOf([place('repository', 'a', [tar, http2]), place('image', 'b', [headers]), place('cache', 'c', [REACT2SHELL]), cached], EXPLOITED), [])
  assert.equal(alertsOf([{ ...cached, running: ['process 12'] }], EXPLOITED).length, 1)
  assert.equal(alertsOf([place('image', 'b', [{ ...tar, malicious: true }])], EXPLOITED)[0].reason, 'malicious')
})

test('the places of one version are one alert, what runs first', () => {
  const [alert, ...rest] = alertsOf([place('runtime', 'a', [NODE]), place('runtime', 'b', [NODE], { running: ['process 12'], command: 'nvm install 26.15.1' })], new Set())
  assert.equal(rest.length, 0)
  assert.deepEqual(alert.places, [{ system: 'linux', kind: 'runtime', label: 'b', running: ['process 12'], command: 'nvm install 26.15.1' }, { system: 'linux', kind: 'runtime', label: 'a' }])
})

test('the updates of the last check replace those of the scan only when they are newer, and the runtimes always', () => {
  const scan: Scan = { machine: 'PC', date: '2026-12-16T00:00:00Z', places: [place('system', 'old', [NEMESIIS]), place('repository', 'kept', [])], tools: [], skipped: [] }
  const watch: Watch = { machine: 'PC', date: '2026-12-18T00:00:00Z', updatesDate: '2026-12-18T00:00:00Z', places: [place('system', 'new', []), place('runtime', 'node', [NODE])], tools: [], skipped: [], exploited: [...EXPLOITED] }
  const labels = (value: Scan): string[] => value.places.map((one) => one.label)
  assert.deepEqual(labels(withWatch(scan, watch)), ['kept', 'new', 'node'])
  assert.deepEqual(labels(withWatch(scan, { ...watch, updatesDate: '2026-12-15T00:00:00Z' })), ['old', 'kept', 'node'])
  // clears the alert once the system update is installed after the scan
  assert.deepEqual(currentAlerts(scan, watch).map((alert) => alert.package), ['Node.js'])
  assert.deepEqual(currentAlerts(undefined, watch).map((alert) => alert.package), ['Node.js'])
})

test('an alert never names a fix older than what is installed', () => {
  const next = finding('next', '16.0.6', ['CVE-2025-55182'], 'critical', '15.0.5')
  assert.equal(alertsOf([place('repository', 'a', [next])], EXPLOITED)[0].fixed, undefined)
})

test('a package place read again since the scan replaces what the scan found, and an older reading does not', () => {
  const vite = finding('vite', '8.3.4', ['CVE-2025-55182'], 'critical', '8.3.7')
  const scan: Scan = { machine: 'PC', date: '2026-12-19T00:00:00Z', places: [place('repository', 'fixed', [vite]), place('repository', 'removed', [vite]), place('repository', 'left', [vite])], tools: [], skipped: [] }
  const reread = (date: string): Watch => ({
    machine: 'PC',
    date,
    places: [],
    tools: [],
    skipped: [],
    exploited: [...EXPLOITED],
    reread: [
      { system: 'linux', kind: 'repository', path: 'fixed', date, place: place('repository', 'fixed', []) },
      { system: 'linux', kind: 'repository', path: 'removed', date },
    ],
  })
  const labels = (watch: Watch): string[] => currentAlerts(scan, watch).flatMap((alert) => alert.places.map((one) => one.label))
  assert.deepEqual(labels(reread('2026-12-19T10:00:00Z')), ['left'])
  assert.deepEqual(labels(reread('2026-12-18T10:00:00Z')), ['fixed', 'removed', 'left'])
  const skip = { system: 'linux', part: 'packages', reason: 'left is not read again: trivy is not installed' }
  assert.deepEqual(withWatch(scan, { ...reread('2026-12-19T10:00:00Z'), skipped: [skip] }).skipped, [skip])
})
