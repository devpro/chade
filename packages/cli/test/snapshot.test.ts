import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { beforeEach, test } from 'node:test'
import type { Config } from '../src/config.js'
import { diffArgs } from '../src/diff.js'
import { NOT_FOUND, run, type Run } from '../src/exec.js'
import { snapshot, timestamp, type Logger } from '../src/snapshot.js'
import type { Host } from '../src/system.js'
import { Windows } from '../src/windows.js'
import { fakePuppet } from './puppet-fake.js'

// skips Linux-path snapshot tests on Windows where POSIX paths do not exist
const linuxOnly = process.platform === 'win32' && 'a Linux host on Windows'

// isolates test git commits from host global git config (signing, hooks or missing identity)
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'chade test'
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'chade@example.test'

let root: string
let store: string
let drive: string
const warnings: string[] = []
const log: Logger = { info: () => {}, warn: (message) => warnings.push(message) }

// mocks WSL Windows tools over a temporary drive while delegating git and other commands to real binaries
const fakeRun: Run = async (command, args, options) => {
  if (command === 'apt-mark') return { code: 0, stdout: 'git\ncurl\n', stderr: '' }
  if (command === 'snap') return { code: NOT_FOUND, stdout: '', stderr: '' }
  // answers for Puppet, because a Puppet of the machine that runs the tests is not the one of the test
  if (command === 'ruby' || (command === 'bash' && args[1] === 'command -v puppet') || command.endsWith('/bin/puppet')) {
    const modulepath = join(root, 'puppet', 'modules')
    const report = join(root, 'puppet', 'state', 'last_run_report.yaml')
    return fakePuppet({ path: join(root, 'puppet', 'bin', 'puppet'), shell: 'terminal', modulepath, report, userHome: join(root, 'home') })(command, args, options)
  }
  if (command === 'wslpath') return { code: 0, stdout: join(drive, args[1].slice(3).replaceAll('\\', '/')), stderr: '' }
  if (command === 'cmd.exe' && args[2] === 'echo') {
    const variables: Record<string, string> = { '%USERPROFILE%': 'C:\\Users\\me', '%TEMP%': 'C:\\Temp' }
    return { code: 0, stdout: `${variables[args[3]] ?? args[3]}\r\n`, stderr: '' }
  }
  // finds no other command of Windows, because a test on WSL reaches the Puppet of the real Windows otherwise
  if (command === 'cmd.exe') return { code: NOT_FOUND, stdout: '', stderr: '' }
  if (command === 'winget.exe') {
    const output = join(drive, args[2].slice(3).replaceAll('\\', '/'))
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, JSON.stringify({ CreationDate: new Date().toISOString(), Sources: [{ Packages: [{ PackageIdentifier: 'Git.Git' }] }] }))
    return { code: 0, stdout: '', stderr: '' }
  }
  return run(command, args, options)
}

function host(withWindows = false): Host {
  return {
    machine: 'TEST-PC',
    home: join(root, 'home'),
    run: fakeRun,
    windows: withWindows ? new Windows(fakeRun) : undefined,
    systems: withWindows ? [{ kind: 'windows', id: 'windows' }, { kind: 'linux', id: 'wsl-test' }] : [{ kind: 'linux', id: 'linux' }],
  }
}

async function commits(): Promise<number> {
  return Number((await run('git', ['-C', store, 'rev-list', '--count', 'HEAD'])).stdout.trim())
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'chade-snapshot-'))
  store = join(root, 'store')
  drive = join(root, 'c')
  warnings.length = 0
  await mkdir(store, { recursive: true })
  await run('git', ['-C', store, 'init', '--quiet', '--initial-branch=main'])
  await mkdir(join(root, 'home', '.app'), { recursive: true })
  await writeFile(join(root, 'home', '.app', 'config.yml'), 'url: https://example.test\ntoken: abc123\n')
})

test('a snapshot writes the files and inventories of the machine, redacted, in one commit', { skip: linuxOnly }, async () => {
  const config: Config = { store, linux: { files: ['~/.app/config.yml'], inventories: ['apt-manual', 'snap'], repos: [] }, redact: [] }
  const result = await snapshot(config, host(), log, { secretScan: false })
  assert.ok(result.commit)
  // includes local date and minute in snapshot commit subjects to tell snapshots apart in git log
  const subject = (await run('git', ['-C', store, 'log', '-1', '--format=%s'])).stdout.trim()
  assert.match(subject, /^TEST-PC: snapshot of linux, \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  assert.equal(timestamp(new Date(2026, 0, 5, 7, 9)), '2026-01-05 07:09')
  const file = join(store, 'TEST-PC', 'linux', 'files', root.slice(1), 'home', '.app', 'config.yml')
  assert.equal(await readFile(file, 'utf8'), 'url: https://example.test\ntoken: xxx\n')
  assert.equal(await readFile(join(store, 'TEST-PC', 'linux', 'inventories', 'apt-manual.txt'), 'utf8'), 'git\ncurl\n')
  // omits inventory files for missing tools so they are not mistaken for empty inventories
  assert.ok(!existsSync(join(store, 'TEST-PC', 'linux', 'inventories', 'snap.txt')))
  assert.deepEqual(warnings, [])
  assert.equal(await commits(), 1)
})

test('an unchanged system commits nothing', { skip: linuxOnly }, async () => {
  const config: Config = { store, linux: { files: ['~/.app/config.yml'], inventories: [], repos: [] }, redact: [] }
  await snapshot(config, host(), log, { secretScan: false })
  const second = await snapshot(config, host(), log, { secretScan: false })
  assert.equal(second.commit, undefined)
  assert.equal(await commits(), 1)
})

test('a file taken out of the configuration leaves the snapshot, and diff compares the last two', { skip: linuxOnly }, async () => {
  const config: Config = { store, linux: { files: ['~/.app/config.yml'], inventories: ['apt-manual'], repos: [] }, redact: [] }
  await snapshot(config, host(), log, { secretScan: false })
  await snapshot({ ...config, linux: { ...config.linux!, files: [] } }, host(), log, { secretScan: false })
  assert.ok(!existsSync(join(store, 'TEST-PC', 'linux', 'files')))
  assert.equal(await commits(), 2)
  const args = await diffArgs(config, 'TEST-PC', run, undefined, { stat: true })
  const output = (await run('git', args)).stdout
  assert.match(output, /config\.yml/)
  assert.doesNotMatch(output, /apt-manual/)
})

test('the data of provisioning stays through a snapshot, and the last run of Puppet goes beside the inventories', { skip: linuxOnly }, async () => {
  const module = join(root, 'puppet', 'modules', 'workstation')
  await mkdir(join(module, 'data'), { recursive: true })
  await writeFile(join(module, 'data', 'common.yaml'), 'workstation::versions:\n  trivy: "0.76.2"\n')
  await writeFile(join(module, 'metadata.json'), '{"name":"devpro-workstation","version":"0.1.0"}')
  const state = join(root, 'puppet', 'state')
  await mkdir(state, { recursive: true })
  await writeFile(join(state, 'last_run_report.yaml'), "--- !ruby/object:Puppet::Transaction::Report\ntime: '2026-11-29T19:02:18+01:00'\nstatus: unchanged\nnoop: false\n")
  const data = join(store, 'TEST-PC', 'linux', 'provisioning', 'puppet.yaml')
  await mkdir(dirname(data), { recursive: true })
  await writeFile(data, 'workstation::versions:\n  trivy: "0.76.1"\n')
  const config: Config = { store, linux: { files: [], inventories: [], repos: [] }, redact: [] }
  await snapshot(config, host(), log, { secretScan: false })
  await snapshot(config, host(), log, { secretScan: false })
  assert.equal(await readFile(data, 'utf8'), 'workstation::versions:\n  trivy: "0.76.1"\n')
  const run = JSON.parse(await readFile(join(store, 'TEST-PC', 'linux', 'inventories', 'puppet-last-run.json'), 'utf8'))
  assert.deepEqual(run, { date: '2026-11-29T18:02:18.000Z', status: 'unchanged', noop: false, total: 0, changed: 0, failed: 0 })
  assert.deepEqual(warnings, [])
})

test('a snapshot asks Puppet for its facts only once, because each question takes seconds', { skip: linuxOnly }, async () => {
  const module = join(root, 'puppet', 'modules', 'workstation')
  await mkdir(join(module, 'data'), { recursive: true })
  await writeFile(join(module, 'data', 'common.yaml'), 'workstation::versions: {}\n')
  await writeFile(join(module, 'metadata.json'), '{"name":"devpro-workstation","version":"0.1.0"}')
  const asked: string[][] = []
  const counting: Run = (command, args, options) => {
    if (args[0] === 'facts') asked.push(args)
    return fakeRun(command, args, options)
  }
  const config: Config = { store, linux: { files: [], inventories: [], repos: [] }, redact: [] }
  const result = await snapshot(config, { ...host(), run: counting }, log, { dryRun: true })
  assert.deepEqual(asked, [['facts', 'show', 'user_home', 'workstation_sha256', '--render-as', 'json']])
  const facts = [...result.entries.values()].flat().find((entry) => entry.path === 'inventories/puppet-facts.json')
  assert.deepEqual(JSON.parse(facts?.content ?? '{}'), { user_home: join(root, 'home') })
})

test('a slow command of Windows does not delay Linux, and the entries keep the order of the configuration', { skip: linuxOnly }, async () => {
  let startLinux: (started: boolean) => void = () => {}
  const linuxStarted = new Promise<boolean>((resolve) => {
    startLinux = resolve
  })
  let overlapped = false
  const slowWindows: Run = async (command, args, options) => {
    if (command === 'apt-mark') startLinux(true)
    if (command === 'winget.exe') overlapped = await Promise.race([linuxStarted, new Promise<boolean>((resolve) => setTimeout(resolve, 2000, false))])
    return fakeRun(command, args, options)
  }
  const config: Config = {
    store,
    linux: { files: ['~/.app/config.yml'], inventories: ['apt-manual', 'git-config'], repos: [] },
    windows: { files: [], inventories: ['winget'], repos: [] },
    redact: [],
  }
  const result = await snapshot(config, { ...host(true), run: slowWindows, windows: new Windows(slowWindows) }, log, { dryRun: true })
  assert.ok(overlapped, 'Linux starts only after Windows')
  assert.deepEqual([...result.entries.keys()].map((system) => system.id), ['windows', 'wsl-test'])
  assert.deepEqual([...result.entries.values()][1].map((entry) => basename(entry.path)), ['config.yml', 'apt-manual.txt', 'git-config.txt'])
})

test('a missing file is a warning, and the rest of the snapshot is still taken', { skip: linuxOnly }, async () => {
  const config: Config = { store, linux: { files: ['/no/such/file', '~/.app'], inventories: [], repos: [] }, redact: [] }
  const result = await snapshot(config, host(), log, { secretScan: false })
  assert.ok(result.commit)
  assert.deepEqual(warnings, ['linux: /no/such/file: does not exist'])
})

test('a dry run writes and commits nothing', async () => {
  const config: Config = { store, linux: { files: ['~/.app/config.yml'], inventories: [], repos: [] }, redact: [] }
  const result = await snapshot(config, host(), log, { dryRun: true })
  assert.equal(result.entries.size, 1)
  assert.ok(!existsSync(join(store, 'TEST-PC')))
})

test('on WSL, the Windows files and winget land in a windows folder beside the distribution', async () => {
  await mkdir(join(drive, 'Users', 'me'), { recursive: true })
  await writeFile(join(drive, 'Users', 'me', '.wslconfig'), '[wsl2]\nmemory=8GB\n')
  const config: Config = {
    store,
    linux: { files: [], inventories: ['apt-manual'], repos: [] },
    windows: { files: ['%USERPROFILE%\\.wslconfig'], inventories: ['winget'], repos: [] },
    redact: [],
  }
  await snapshot(config, host(true), log, { secretScan: false })
  assert.equal(await readFile(join(store, 'TEST-PC', 'windows', 'files', 'C', 'Users', 'me', '.wslconfig'), 'utf8'), '[wsl2]\nmemory=8GB\n')
  const winget = await readFile(join(store, 'TEST-PC', 'windows', 'inventories', 'winget.json'), 'utf8')
  assert.match(winget, /Git\.Git/)
  assert.doesNotMatch(winget, /CreationDate/)
  // removes the temporary winget export file from the Windows side after snapshotting
  assert.ok(!existsSync(join(drive, 'Temp', `chade-winget-${process.pid}.json`)))
  assert.ok(existsSync(join(store, 'TEST-PC', 'wsl-test', 'inventories', 'apt-manual.txt')))
  assert.deepEqual(warnings, [])
})

test('git-repos lists every repository under the folders and their remotes', async () => {
  const repos = join(root, 'home', 'repos')
  for (const name of ['one', 'group/two']) {
    await mkdir(join(repos, name), { recursive: true })
    await run('git', ['-C', join(repos, name), 'init', '--quiet'])
  }
  await run('git', ['-C', join(repos, 'one'), 'remote', 'add', 'origin', 'https://me:token@example.test/one.git'])
  const config: Config = { store, linux: { files: [], inventories: [], repos: ['~/repos', '~/missing'] }, redact: [] }
  await snapshot(config, host(), log, { secretScan: false })
  const listing = await readFile(join(store, 'TEST-PC', 'linux', 'inventories', 'git-repos.txt'), 'utf8')
  assert.equal(listing, '~/repos/group/two\t-\n~/repos/one\torigin\thttps://me:xxx@example.test/one.git\n')
  assert.deepEqual(warnings, ['linux: repository folder ~/missing does not exist'])
})

test('a store outside of any git repository is refused', async () => {
  await rm(join(store, '.git'), { recursive: true })
  const config: Config = { store, linux: { files: [], inventories: [], repos: [] }, redact: [] }
  await assert.rejects(snapshot(config, host(), log), /not a folder of a git repository, chade config set store .+ creates it/)
})

test('a configuration without a store takes no snapshot and compares none, and names the command that sets one', async () => {
  const config: Config = { linux: { files: [], inventories: [], repos: [] }, redact: [] }
  await assert.rejects(snapshot(config, host(), log), /no store, chade config set store <path> names one/)
  await assert.rejects(diffArgs(config, 'TEST-PC', run, undefined, {}), /no store, chade config set store <path> names one/)
})

const gitleaks = (await run('gitleaks', ['version'])).code === 0

test('a secret no redact key masks stops the commit', { skip: !gitleaks && 'gitleaks is not installed' }, async () => {
  // constructs the fake AWS key at runtime so secret scanners never flag this test source
  const key = ['AKIA', 'Z3MZKLQRE6OJBN7X'].join('')
  await writeFile(join(root, 'home', '.app', 'aws'), `[default]\naws_access_key_id = ${key}\n`)
  const config: Config = { store, linux: { files: ['~/.app/aws'], inventories: [], repos: [] }, redact: [] }
  await assert.rejects(snapshot(config, host(), log), (error: Error) => {
    assert.match(error.message, /gitleaks found a secret in the snapshot, nothing was committed/)
    // names the file, the line and the rule, and never the secret
    assert.match(error.message, /^ {2}TEST-PC\/linux\/files\/.*\.app\/aws:2, aws-access-token$/m)
    assert.ok(!error.message.includes(key))
    return true
  })
  assert.equal((await run('git', ['-C', store, 'rev-list', '--count', 'HEAD'])).code, 128)
  assert.equal((await run('git', ['-C', store, 'diff', '--cached', '--name-only'])).stdout, '')
})

test('a store in a subfolder of a repository commits only its machine folder, and leaves the rest of the repository alone', { skip: linuxOnly }, async () => {
  const repository = join(root, 'notes')
  const subfolder = join(repository, 'systems')
  await mkdir(subfolder, { recursive: true })
  await run('git', ['-C', repository, 'init', '--quiet', '--initial-branch=main'])
  await writeFile(join(repository, 'todo.md'), '# Todo\n')
  await run('git', ['-C', repository, 'add', 'todo.md'])
  const config: Config = { store: subfolder, linux: { files: ['~/.app/config.yml'], inventories: [], repos: [] }, redact: [] }
  const result = await snapshot(config, host(), log, { secretScan: false })
  assert.ok(result.commit)
  const committed = (await run('git', ['-C', repository, 'show', '--name-only', '--format=', 'HEAD'])).stdout.trim().split('\n')
  assert.ok(committed.every((path) => path.startsWith('systems/TEST-PC/linux/')), committed.join(', '))
  // leaves unrelated pre-staged store files staged and uncommitted after a snapshot
  assert.equal((await run('git', ['-C', repository, 'diff', '--cached', '--name-only'])).stdout.trim(), 'todo.md')
  const args = await diffArgs(config, 'TEST-PC', run, undefined, {})
  assert.match((await run('git', args)).stdout, /systems\/TEST-PC\/linux\/files/)
})
