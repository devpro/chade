import assert from 'node:assert/strict'
import { mkdir, mkdtemp, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Place } from '@chade/daemon'
import { parseConfig, type Incident } from '../src/config.js'
import { NOT_FOUND, type Run } from '../src/exec.js'
import { checkImages, checkTargets, dateWithin, imageName, publishedBy } from '../src/incidents.js'
import { linuxSide, machineTargets } from '../src/places.js'
import { rereadPlaces, renderScan, scan } from '../src/scan.js'
import type { Host } from '../src/system.js'
import { goBinary } from './go-binary.js'

const linuxOnly = { skip: process.platform === 'win32' }
const incident: Incident = { id: 'HCSEC-2026-64', publishers: ['hashicorp'], from: '2026-01-10', to: '2026-01-20', reference: 'https://example.org/bulletin' }
const during = new Date('2026-01-20T23:00:00Z')
const before = new Date('2026-01-09T23:59:59Z')

async function put(file: string, content: string | Buffer, date: Date): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content, { mode: 0o755 })
  await utimes(file, date, date)
}

const provider = (host: string, name: string, version: string): string[] => [host, ...name.split('/'), version, 'linux_amd64', `terraform-provider-${name.split('/')[1]}_v${version}_x5`]

// builds a home whose programs and providers have the date of the incident, or the day before
async function machine(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'chade-incidents-'))
  const cache = join(home, '.terraform.d', 'plugin-cache')
  await put(join(cache, ...provider('registry.terraform.io', 'hashicorp/aws', '6.75.1')), 'aws', during)
  await put(join(cache, ...provider('registry.terraform.io', 'hashicorp/helm', '3.3.0')), 'helm', before)
  await put(join(cache, ...provider('registry.terraform.io', 'cloudflare/cloudflare', '5.0.0')), 'cloudflare', during)
  await put(join(home, '.local', 'bin', 'terraform'), goBinary('github.com/hashicorp/terraform', '(devel)'), during)
  await put(join(home, '.local', 'bin', 'task'), goBinary('github.com/go-task/task/v3', 'v3.50.0'), during)
  await put(join(home, 'opt', 'vault'), goBinary('github.com/hashicorp/vault', 'v1.21.0'), during)
  // links a program to another folder of the PATH, which must give one finding
  await mkdir(join(home, 'links'))
  await symlink(join(home, 'opt', 'vault'), join(home, 'links', 'vault'))
  return home
}

test('an incident covers its last day in full, and stays open without one', () => {
  assert.equal(dateWithin(incident, [before.getTime(), during.getTime()]), during.getTime())
  assert.equal(dateWithin(incident, [before.getTime(), Date.parse('2026-01-21T00:00:00Z')]), undefined)
  assert.equal(dateWithin({ ...incident, to: undefined }, [Date.parse('2030-01-01')]), Date.parse('2030-01-01'))
})

test('a publisher matches whole segments, with or without the host', () => {
  for (const publisher of ['hashicorp', 'HashiCorp/aws', 'registry.terraform.io/hashicorp']) assert.ok(publishedBy(publisher, 'registry.terraform.io/hashicorp/aws'), publisher)
  for (const publisher of ['hashi', 'aws', 'github.com/hashicorp']) assert.ok(!publishedBy(publisher, 'registry.terraform.io/hashicorp/aws'), publisher)
  assert.ok(!publishedBy('hashicorp', 'registry.terraform.io/hashicorp-tools/aws'))
})

test('the name of an image gets the registry that Docker leaves out', () => {
  assert.deepEqual(imageName('hashicorp/vault:1.21'), { name: 'docker.io/hashicorp/vault', version: '1.21' })
  assert.deepEqual(imageName('node:24'), { name: 'docker.io/library/node', version: '24' })
  assert.deepEqual(imageName('localhost:5000/a/b'), { name: 'localhost:5000/a/b', version: '' })
})

test('the providers and the programs of the publisher are found by their dates, and no program is run', linuxOnly, async () => {
  const home = await machine()
  const side = linuxSide({ kind: 'linux', id: 'linux' }, home, { PATH: `${home}/opt:${home}/links:/mnt/c/Windows` })
  const targets = await machineTargets(side, 'v24.0.0')
  const added = await checkTargets(side, [incident], targets)
  const found = [...targets, ...added].flatMap(({ place }) => place.findings.map((finding) => [place.label, finding.ecosystem, finding.package, finding.version]))
  assert.deepEqual(found, [
    ['~/.local/bin', 'Go', 'github.com/hashicorp/terraform', ''],
    ['~/.terraform.d/plugin-cache', 'Terraform', 'registry.terraform.io/hashicorp/aws', '6.75.1'],
    ['~/opt', 'Go', 'github.com/hashicorp/vault', '1.21.0'],
  ])
  const [finding] = added[0].place.findings
  assert.deepEqual(finding.ids, ['HCSEC-2026-64'])
  assert.deepEqual(finding.incident, { reference: 'https://example.org/bulletin' })
  assert.equal(finding.summary, 'Built or installed on 2026-01-20, during an incident of its publisher from 2026-01-10 to 2026-01-20')
  assert.deepEqual(await checkTargets(side, [], await machineTargets(side, 'v24.0.0')), [])
})

const hostOf = (home: string, run: Run): Host => ({ machine: 'TEST-PC', home, run, systems: [{ kind: 'linux', id: 'linux' }] })

// keeps the programs of the real machine out of a scan of the test
function onlyPath(context: TestContext, path: string): void {
  const kept = process.env.PATH
  process.env.PATH = path
  context.after(() => (process.env.PATH = kept))
}

test('a scan reports an incident without any scanner, and names nothing else then', linuxOnly, async (context) => {
  const home = await machine()
  onlyPath(context, join(home, 'opt'))
  const config = parseConfig('incidents:\n  - id: HCSEC-2026-64\n    publishers: [hashicorp]\n    from: 2026-01-10\n    to: 2026-01-20\n', home)
  const run: Run = async () => ({ code: NOT_FOUND, stdout: '', stderr: '' })
  const result = await scan(config, hostOf(home, run), { packages: true, images: false, offline: true, unusedDays: 30 })
  const own = result.places.filter((place) => place.path.startsWith(home))
  assert.deepEqual(own.map((place) => place.label), ['~/.local/bin', '~/.terraform.d/plugin-cache', '~/opt'])
  assert.equal(result.skipped[0].part, 'packages')
  const text = renderScan(result)
  assert.match(text, /^Incidents, checked with their publisher/m)
  assert.match(text, /^ {2}registry\.terraform\.io\/hashicorp\/aws 6\.75\.1 {2}HCSEC-2026-64 {2}Built or installed on 2026-01-20/m)
})

test('a place read again for an alert keeps what an incident concerns', linuxOnly, async () => {
  const home = await machine()
  const side = linuxSide({ kind: 'linux', id: 'linux' }, home, {})
  const targets = await machineTargets(side, 'v24.0.0')
  await checkTargets(side, [incident], targets)
  const { place } = targets.find((one) => one.place.label === '~/.terraform.d/plugin-cache') ?? assert.fail('no plugin cache')
  const run: Run = async (command, args) => ({ code: 0, stdout: args[0] === '--version' || args[0] === 'version' ? `${command} version: 1.2.3\n` : '{}', stderr: '' })
  const [again] = await rereadPlaces(hostOf(home, run), [side], [place], Date.now(), () => undefined, [])
  assert.deepEqual(again.place?.findings, place.findings)
})

test('an image of the publisher is found by its build or its pull, and Docker without dates is named', async () => {
  const image = (label: string, path: string): Place => ({ system: 'linux', kind: 'image', label, path, packages: 0, findings: [], notes: [], tools: [] })
  const places = [image('hashicorp/vault:1.21, vault:mine', 'sha256:aa'), image('hashicorp/consul:1', 'sha256:bb'), image('<none> cc', 'sha256:cc')]
  const run: Run = async () => ({
    code: 0,
    stdout: ['sha256:aa|"2025-12-01T00:00:00Z"|"2026-01-12T10:00:00Z"', 'sha256:bb|"2025-12-01T00:00:00Z"|"0001-01-01T00:00:00Z"', 'sha256:cc|"2026-01-12T00:00:00Z"|"0001-01-01T00:00:00Z"', ''].join('\n'),
    stderr: '',
  })
  assert.equal(await checkImages(run, [incident], places), undefined)
  assert.deepEqual(places.map((place) => place.findings.map((finding) => `${finding.package} ${finding.version}`)), [['docker.io/hashicorp/vault 1.21'], [], []])
  assert.equal(await checkImages(async () => ({ code: 1, stdout: '', stderr: 'no daemon\n' }), [incident], places), 'the dates of the images cannot be read: no daemon')
})
