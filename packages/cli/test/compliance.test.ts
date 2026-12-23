import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { Compliance, Inventory, RuleId, Scan } from '@chade/daemon'
import { compliance, renderCompliance } from '../src/compliance.js'
import type { Config } from '../src/config.js'
import { run } from '../src/exec.js'
import type { Host } from '../src/system.js'

const linuxOnly = { skip: process.platform === 'win32' }
const HASH = 'a'.repeat(40)

async function repository(root: string, name: string, files: Record<string, string>, remote?: string): Promise<string> {
  const folder = join(root, name)
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, file)), { recursive: true })
    await writeFile(join(folder, file), text)
  }
  await mkdir(folder, { recursive: true })
  execFileSync('git', ['-C', folder, 'init', '--quiet'])
  execFileSync('git', ['-C', folder, 'add', '--all'])
  if (remote) execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', remote])
  return folder
}

const hostOf = (home: string): Host => ({ machine: 'TEST-PC', home, run, systems: [{ kind: 'linux', id: 'linux' }] })
const configOf = (root: string, more: Partial<NonNullable<Config['compliance']>> = {}): Config => ({
  linux: { files: [], inventories: [], repos: [root] },
  redact: [],
  compliance: { images: [], baseImages: [], skip: [], ...more },
})
const stateOf = (value: Compliance, rule: RuleId, name?: string) => value.checks.find((check) => check.rule === rule && check.repository?.name === name)
const texts = (value: Compliance, rule: RuleId, name?: string) => stateOf(value, rule, name)?.notes.map((note) => (note.file ? `${note.file}: ${note.text}` : note.text))

test('a repository is compared by its workflows and its images', linuxOnly, async () => {
  const root = await mkdtemp(join(tmpdir(), 'chade-compliance-'))
  await repository(
    root,
    'good',
    {
      '.github/workflows/ci.yml': `on: push\npermissions: {}\njobs:\n  lint:\n    steps:\n      - uses: Owner/parts/lint@${HASH}\n  own:\n    steps:\n      - run: ls\n`,
      Dockerfile: 'FROM node:24 AS build\nFROM ghcr.io/owner/base:1\nUSER node\n',
      'compose.yaml': 'services:\n  db:\n    image: mongo:8\n',
      'package-lock.json': '{}',
      'packages/a/package.json': '{"dependencies":{"a":"1"}}',
      'test/fixtures/Dockerfile': 'FROM other/image\n',
    },
    'git@github.com:Owner/good.git',
  )
  await repository(root, 'bad', {
    'package.json': '{"devDependencies":{"a":"1"}}',
    'infra/terraform.tfstate': '{}',
    'certs/server.key': '-----BEGIN RSA PRIVATE KEY-----\nx\n',
    'certs/public.pem': '-----BEGIN CERTIFICATE-----\nx\n',
    '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    container: other/tool:1\n    steps:\n      - uses: actions/checkout@v7\n      - uses: actions/checkout@v7\n',
    Dockerfile: 'FROM other/image\n',
    'old/Dockerfile': 'FROM scratch\nUSER 0:0\n',
  })
  await repository(root, 'unread', { '.github/workflows/ci.yml': 'jobs: [', Dockerfile: 'FROM ${BASE}\nUSER ${NAME}\n' })
  await repository(root, 'empty', { 'README.md': '# empty\n' })
  const value = await compliance(configOf(root), hostOf(root))

  assert.equal(stateOf(value, 'shared-pipelines', 'good')?.state, 'pass')
  assert.deepEqual(texts(value, 'shared-pipelines', 'good'), ['.github/workflows/ci.yml: the job own has steps of its own only'])
  for (const rule of ['repository-remote', 'tracked-secrets', 'locked-dependencies', 'limited-tokens', 'pinned-references', 'recommended-images', 'recommended-base-images', 'versioned-images', 'non-root-images'] as const) {
    assert.equal(stateOf(value, rule, 'good')?.state, 'pass', rule)
    assert.equal(stateOf(value, rule, 'bad')?.state, 'fail', rule)
  }
  assert.equal(stateOf(value, 'shared-pipelines', 'bad')?.state, 'fail')
  assert.deepEqual(texts(value, 'pinned-references', 'bad'), ['.github/workflows/ci.yml: actions/checkout@v7'])
  assert.deepEqual(texts(value, 'tracked-secrets', 'bad'), ['certs/server.key: a private key', 'infra/terraform.tfstate: a state of Terraform, which holds secrets in clear'])
  assert.deepEqual(texts(value, 'locked-dependencies', 'bad'), ['package.json: has no lock file'])
  assert.deepEqual(texts(value, 'recommended-images', 'bad'), ['.github/workflows/ci.yml: other/tool:1'])
  assert.deepEqual(texts(value, 'recommended-base-images', 'bad'), ['Dockerfile: other/image'])
  assert.deepEqual(texts(value, 'non-root-images', 'bad'), ['Dockerfile: sets no user', 'old/Dockerfile: runs as 0:0'])
  for (const rule of ['shared-pipelines', 'recommended-base-images', 'versioned-images', 'non-root-images'] as const) assert.equal(stateOf(value, rule, 'unread')?.state, 'unknown', rule)
  // counts no rule for a repository that has nothing it applies to
  assert.deepEqual(value.checks.filter((check) => check.repository?.name === 'empty').map((check) => check.rule), ['tracked-secrets', 'repository-remote'])
  assert.match(renderCompliance(value), /^Compliance of TEST-PC: \d+%, \d+ of \d+ checks\n {2}linux: /)
  assert.match(renderCompliance(value), / {4}good, ok\n {6}\.github\/workflows\/ci\.yml: the job own/)
  assert.match(renderCompliance(value), /Non-root images: 1 of 3 repositories, 1 unknown\n {4}bad\n {6}Dockerfile: sets no user/)
})

test('each CI platform has to share a part of its pipeline', linuxOnly, async () => {
  const root = await mkdtemp(join(tmpdir(), 'chade-compliance-'))
  const shared = `permissions: {}\njobs:\n  a:\n    uses: o/r/.github/workflows/a.yml@${HASH}\n`
  await repository(root, 'both', { '.github/workflows/ci.yml': shared, '.gitlab-ci.yml': 'build:\n  image: node:24\n  script: [ls]\n' }, 'git@gitlab.com:Group/sub/both.git')
  await repository(root, 'template', { '.gitlab-ci.yml': 'include: { template: X.yml }\ntest:\n  image: registry.gitlab.com/group/x:1\n' }, 'git@gitlab.com:Group/template.git')
  const value = await compliance(configOf(root), hostOf(root))
  assert.equal(stateOf(value, 'shared-pipelines', 'both')?.state, 'fail')
  assert.deepEqual(texts(value, 'shared-pipelines', 'both'), ['.gitlab-ci.yml: the job build has steps of its own only'])
  assert.equal(stateOf(value, 'recommended-images', 'both')?.state, 'pass')
  assert.equal(stateOf(value, 'shared-pipelines', 'template'), undefined)
  // recommends the images of the owner on the registry of the same forge
  assert.equal(stateOf(value, 'recommended-images', 'template')?.state, 'pass')
  assert.equal(stateOf(value, 'limited-tokens', 'template'), undefined)
})

test('the configuration adds images, narrows the base images and leaves folders out', linuxOnly, async () => {
  const root = await mkdtemp(join(tmpdir(), 'chade-compliance-'))
  await repository(root, 'app', { Dockerfile: 'FROM node:24\nUSER node\n', 'compose.yaml': 'services:\n  a:\n    image: grafana/grafana:13\n', 'samples/Dockerfile': 'FROM other/image\n' })
  await repository(root, 'old', { Dockerfile: 'FROM other/image\n' })
  const value = await compliance(configOf(root, { images: ['grafana/*'], baseImages: ['ghcr.io/owner/*'], skip: ['~/app/samples', '~/old/'] }), hostOf(root))
  assert.equal(stateOf(value, 'recommended-images', 'app')?.state, 'pass')
  assert.deepEqual(texts(value, 'recommended-base-images', 'app'), ['Dockerfile: node:24'])
  assert.equal(stateOf(value, 'non-root-images', 'app')?.state, 'pass')
  assert.equal(value.checks.some((check) => check.repository?.name === 'old'), false)
})

test('the last scan and inventory give the rules of the system and of the packages', linuxOnly, async () => {
  const root = await mkdtemp(join(tmpdir(), 'chade-compliance-'))
  const app = await repository(root, 'app', {})
  await repository(root, 'other', {})
  const critical = { ecosystem: 'npm', package: 'a', version: '1', ids: ['CVE-1'], summary: '', severity: 'critical' as const, malicious: false, tools: [] }
  const place = { system: 'linux', packages: 1, notes: [], tools: [] }
  const scan: Scan = {
    machine: 'TEST-PC',
    date: '2026-12-23T00:00:00.000Z',
    tools: [],
    skipped: [],
    places: [
      { ...place, kind: 'system', label: 'apt', path: 'apt', findings: [{ ...critical, severity: 'unknown' }] },
      { ...place, kind: 'runtime', label: 'node', path: '/usr/bin/node', findings: [{ ...critical, severity: 'medium' }] },
      { ...place, kind: 'runtime', label: 'cached', path: '/cache/node', cached: true, findings: [critical] },
      { ...place, kind: 'machine', label: '~/.local/bin', path: '/home/me/.local/bin', findings: [critical, { ...critical, severity: 'high' }] },
      { ...place, kind: 'repository', label: 'app', path: `${app}/node_modules`, repository: app, findings: [critical] },
    ],
  }
  const tool = { system: 'linux', name: 'trivy', version: '1.0.0', source: 'direct' as const }
  const inventory: Inventory = {
    machine: 'TEST-PC',
    date: scan.date,
    apt: [],
    problems: [],
    tools: [{ ...tool, path: '/a/trivy', managed: { engine: 'puppet', desired: '1.1.0' } }, { ...tool, path: '/b/trivy', shadowed: true }],
    held: [{ system: 'linux', manager: 'apt', name: 'terraform', command: 'sudo apt-mark unhold terraform' }],
    dependencies: [{ system: 'linux', repository: app, repositoryName: 'app', file: 'package.json', kind: 'npm', name: 'a', current: '1', latest: '2', fixes: 1 }],
  }
  const value = await compliance(configOf(root), hostOf(root), { scan, inventory })
  assert.deepEqual(texts(value, 'system-updates'), ['apt: 1 finding'])
  assert.equal(stateOf(value, 'runtimes')?.state, 'pass')
  assert.deepEqual(texts(value, 'installed-packages'), ['~/.local/bin: 1 finding'])
  assert.deepEqual(texts(value, 'held-packages'), ['terraform: sudo apt-mark unhold terraform'])
  assert.deepEqual(texts(value, 'tool-copies'), ['trivy: 2 copies'])
  assert.deepEqual(texts(value, 'provisioned-tools'), ['trivy is 1.0.0, the data asks for 1.1.0'])
  assert.deepEqual(texts(value, 'repository-packages', 'app'), ['1 critical'])
  assert.deepEqual(texts(value, 'vulnerability-fixes', 'app'), ['1 update to install'])
  // applies the rules of the packages only where the scan and the inventory read something
  assert.equal(stateOf(value, 'repository-packages', 'other'), undefined)

  const nothing = await compliance(undefined, hostOf(root))
  assert.deepEqual(nothing.checks.filter((check) => check.state !== 'unknown').map((check) => check.rule), ['stored-passwords'])
})
