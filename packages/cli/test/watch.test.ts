import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Finding, Place, Scan } from '@chade/daemon'
import { NOT_FOUND, type Run } from '../src/exec.js'
import type { Host } from '../src/system.js'
import { alertsFrom, watch, type SavedWatch } from '../src/watch.js'

const CVE = 'CVE-2026-140097'
const SCANNED = '2026-12-19T00:00:00Z'
const CHECKED = Date.parse('2026-12-19T20:00:00Z')

const vite = (version: string): Finding => ({ ecosystem: 'npm', package: 'vite', version, ids: [CVE], summary: 'vite', severity: 'critical', fixed: '8.3.7', malicious: false, tools: ['osv-scanner'] })
const place = (path: string, more: Partial<Place> = {}): Place => ({ system: 'linux', kind: 'repository', label: path, path, packages: 1, findings: [vite('8.3.4')], notes: [], tools: ['osv-scanner'], ...more })
const scanOf = (places: Place[]): Scan => ({ machine: 'PC', date: SCANNED, places, tools: [], skipped: [] })

// Answers for osv-scanner with the version each folder holds at the time of the call, and for a docker that holds no image.
function tools(options: { osv?: number } = {}): { run: Run; read: string[] } {
  const read: string[] = []
  const run: Run = async (command, args) => {
    if (command === 'docker' && args[1] === 'inspect') return { code: 1, stdout: '', stderr: 'Error response from daemon: No such image: sha256:aa' }
    if (command !== 'osv-scanner') return { code: NOT_FOUND, stdout: '', stderr: '' }
    if (args[0] === '--version') return { code: 0, stdout: 'osv-scanner version: 2.7.1', stderr: '' }
    if (options.osv) return { code: options.osv, stdout: '', stderr: 'no database' }
    const folders = args.slice(args.indexOf('-r') + 1)
    read.push(...folders)
    const results = await Promise.all(
      folders.map(async (folder) => {
        const { version } = JSON.parse(await readFile(join(folder, 'vite', 'package.json'), 'utf8')) as { version: string }
        const open = version === '8.3.4'
        return {
          source: { path: `${folder}/vite/package.json`, type: 'lockfile' },
          packages: [
            {
              package: { name: 'vite', version, ecosystem: 'npm', purl: `pkg:npm/vite@${version}` },
              groups: open ? [{ ids: [CVE], aliases: [CVE], max_severity: '9.8' }] : [],
              vulnerabilities: open ? [{ id: CVE, summary: 'vite' }] : [],
            },
          ],
        }
      }),
    )
    return { code: 1, stdout: JSON.stringify({ results }), stderr: '' }
  }
  return { run, read }
}

async function install(folder: string, version: string): Promise<string> {
  await mkdir(join(folder, 'node_modules', 'vite'), { recursive: true })
  await writeFile(join(folder, 'node_modules', 'vite', 'package.json'), JSON.stringify({ name: 'vite', version }))
  return join(folder, 'node_modules')
}

const exploited = { node: [], ends: {}, exploited: [CVE] }
const previous: SavedWatch = { machine: 'PC', date: SCANNED, places: [], tools: [], skipped: [], exploited: [CVE], advisories: exploited, versions: {} }
const silent = () => Promise.resolve(new Response('', { status: 503 }))
const check = (run: Run, home: string, scanned: Scan, last = previous, now = CHECKED): Promise<SavedWatch> => {
  const host: Host = { machine: 'PC', home, run, systems: [{ kind: 'linux', id: 'linux' }] }
  return watch(host, last, { updates: false, scanned, fetch: silent, now })
}
const paths = (scanned: Scan, value: SavedWatch): string[] => alertsFrom(scanned, value).flatMap((alert) => alert.places.map((one) => one.label))

test('a check reads again the packages that raise an alert, so that a fix ends it without a scan', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'chade-watch-'))
  try {
    const fixed = await install(join(home, 'fixed'), '8.4.2')
    const open = await install(join(home, 'open'), '8.3.4')
    const quiet = await install(join(home, 'quiet'), '8.4.2')
    const image = place('sha256:aa', { kind: 'image', findings: [{ ...vite('8.3.4'), malicious: true }] })
    const scanned = scanOf([place(fixed), place(open), place(join(home, 'removed', 'node_modules')), place(quiet, { findings: [] }), image])
    assert.equal(paths(scanned, previous).length, 4)
    const { run, read } = tools()
    const value = await check(run, home, scanned)
    assert.deepEqual(paths(scanned, value), [open])
    // Only what raises an alert is read, as a whole scan takes minutes.
    assert.deepEqual(read.sort(), [fixed, open].sort())
    // The next check keeps what this one found, and reads only what is left.
    const next = tools()
    assert.deepEqual(paths(scanned, await check(next.run, home, scanned, value, CHECKED + 3_600_000)), [open])
    assert.deepEqual(next.read, [open])
  } finally {
    await rm(home, { recursive: true })
  }
})

test('a scanner that fails or is gone ends no alert, and the check says so', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'chade-watch-'))
  try {
    const fixed = await install(home, '8.4.2')
    const failing = await check(tools({ osv: 127 }).run, home, scanOf([place(fixed)]))
    assert.deepEqual(paths(scanOf([place(fixed)]), failing), [fixed])
    assert.match(failing.skipped.find((skip) => skip.part === 'packages')?.reason ?? '', /osv-scanner exited with 127: no database/)
    const byTrivy = scanOf([place(fixed, { tools: ['osv-scanner', 'trivy'] })])
    const missing = await check(tools().run, home, byTrivy)
    assert.deepEqual(paths(byTrivy, missing), [fixed])
    assert.match(missing.skipped.find((skip) => skip.part === 'packages')?.reason ?? '', /trivy is not installed/)
  } finally {
    await rm(home, { recursive: true })
  }
})
