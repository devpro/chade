import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { InstalledTool, Inventory, Provisioning } from '@chade/daemon'
import { parseConfig } from '../src/config.js'
import { NOT_FOUND, type Run } from '../src/exec.js'
import { applyData, binDir, desiredVersions, keptFacts, knownVersions, markManaged, moduleLines, moduleRelease, platformOf, parseReport, puppetCommands, puppetFiles, readPuppet, releaseLines, runLines, writePuppetData } from '../src/puppet.js'
import type { Host } from '../src/system.js'
import { fakePuppet } from './puppet-fake.js'

const linuxOnly = { skip: process.platform === 'win32' }

const MODULE = ['---', 'workstation::versions:', '  trivy: "0.76.2"', 'workstation::cosign::version: "3.1.6"', ''].join('\n')

const REPORT = [
  '--- !ruby/object:Puppet::Transaction::Report',
  'host: machine.localdomain',
  "time: '2026-11-29T19:02:18.206790544+01:00'",
  'puppet_version: 8.34.0',
  'status: changed',
  'noop: false',
  'logs:',
  '- !ruby/object:Puppet::Util::Log',
  '  level: !ruby/sym notice',
  'metrics:',
  '  resources:',
  '    name: resources',
  '    values:',
  '    - - total',
  '      - Total',
  '      - 20',
  '    - - changed',
  '      - Changed',
  '      - 3',
  '    - - failed',
  '      - Failed',
  '      - 1',
  'resource_statuses: {}',
  '',
].join('\n')

test('the report of Puppet gives the summary of the last run, whatever its Ruby tags', () => {
  assert.deepEqual(parseReport(REPORT), { date: '2026-11-29T18:02:18.206Z', status: 'changed', noop: false, total: 20, changed: 3, failed: 1, engineVersion: '8.34.0' })
  assert.equal(parseReport('status: changed\n'), undefined)
  assert.equal(parseReport("time: 'never'\nstatus: changed\n"), undefined)
})

test('the data of the machine replaces only the versions it gives', () => {
  assert.deepEqual(desiredVersions(MODULE, undefined), { trivy: '0.76.2', cosign: '3.1.6' })
  assert.deepEqual(desiredVersions(MODULE, 'workstation::versions:\n  trivy: "0.76.1"\n  bad: latest\n'), { trivy: '0.76.1', cosign: '3.1.6' })
})

test('the module knows the versions it has a sha256 of, for the platform of the system', () => {
  const module = ['workstation::checksums:', '  helm:', '    "3.22.1":', '      linux-amd64: a', '      windows-amd64: b', '    "3.19.0":', '      linux-amd64: c', '  task:', '    "3.54.0":', '      linux-amd64: d', ''].join('\n')
  assert.deepEqual(knownVersions(module, 'linux-amd64'), { helm: ['3.22.1', '3.19.0'], task: ['3.54.0'] })
  assert.deepEqual(knownVersions(module, 'windows-amd64'), { helm: ['3.22.1'], task: [] })
  assert.deepEqual(knownVersions(MODULE, 'linux-amd64'), { cosign: ['3.1.6'] })
  assert.deepEqual([platformOf('linux', 'x64'), platformOf('linux', 'arm64'), platformOf('windows', 'x64')], ['linux-amd64', 'linux-arm64', 'windows-amd64'])
})

test('the commands quote a path for the shell of its system', () => {
  assert.deepEqual(puppetCommands('/store/m/linux/provisioning/hiera.yaml', 'linux'), [
    "puppet apply --noop --hiera_config /store/m/linux/provisioning/hiera.yaml -e 'include workstation'",
    "puppet apply --hiera_config /store/m/linux/provisioning/hiera.yaml -e 'include workstation'",
  ])
  assert.equal(puppetCommands(String.raw`\\wsl.localhost\Ubuntu\my store\hiera.yaml`, 'windows')[1], String.raw`puppet apply --hiera_config "\\wsl.localhost\Ubuntu\my store\hiera.yaml" -e "include workstation"`)
})

test('the dry run and the run have a label each, so that a copy of one line does not take the other', () => {
  const [dry, apply] = puppetCommands('/s/hiera.yaml', 'linux')
  assert.deepEqual(runLines([dry ?? '', apply ?? '']), ['Dry run, which changes nothing:', `  ${dry}`, 'Then the run, which changes the system:', `  ${apply}`])
  assert.deepEqual(runLines([]), [])
})

test('only the facts of the module go into the snapshot', () => {
  assert.equal(keptFacts('{"user_home":"/home/u","workstation_sha256":{"trivy":"abc"},"networking":{"ip":"10.0.0.1"}}'), '{\n  "user_home": "/home/u",\n  "workstation_sha256": {\n    "trivy": "abc"\n  }\n}')
  assert.equal(keptFacts('{"networking":{}}'), undefined)
  assert.equal(keptFacts('not json'), undefined)
})

const provisioning = (more: Partial<Provisioning> = {}): Provisioning => ({
  system: 'linux',
  engine: 'puppet',
  data: '/store/m/linux/provisioning/puppet.yaml',
  bin: '/home/u/.local/bin',
  commands: ['noop', 'apply'],
  desired: { trivy: '0.76.1' },
  profiles: [],
  ...more,
})

test('only the copy in the folder of the module is managed, and a drift gives the commands', () => {
  const tools: InstalledTool[] = [
    { system: 'linux', name: 'trivy', source: 'apt', package: 'trivy', path: '/usr/bin/trivy', version: '0.75.0', command: 'sudo apt install trivy' },
    { system: 'linux', name: 'trivy', source: 'direct', path: '/home/u/.local/bin/trivy', version: '0.76.2', latest: '0.76.2' },
    { system: 'windows', name: 'trivy', source: 'direct', path: '/home/u/.local/bin/trivy', version: '0.76.2' },
  ]
  markManaged(tools, provisioning())
  assert.deepEqual(
    tools.map((tool) => [tool.managed?.desired, tool.command]),
    [
      [undefined, 'sudo apt install trivy'],
      ['0.76.1', 'noop && apply'],
      [undefined, undefined],
    ],
  )
})

test('the data keeps the comments and the keys of the user, and gets the Hiera configuration beside it', async () => {
  const store = await mkdtemp(join(tmpdir(), 'chade-puppet-'))
  const files = puppetFiles(store, 'm', 'linux')
  await mkdir(join(store, 'm', 'linux', 'provisioning'), { recursive: true })
  await writeFile(files.data, '---\n# kept\nworkstation::role: workstation::role::base\nworkstation::versions:\n  trivy: "0.76.1"\n')
  const change = { provisioning: provisioning({ data: files.data }), versions: [{ tool: 'trivy', version: '0.76.2', current: '0.76.1' }], profiles: ['base', 'security'] }
  assert.equal(await writePuppetData(files, change), `trivy 0.76.2, the profiles base, security written to ${files.data}`)
  assert.equal(await readFile(files.data, 'utf8'), '---\n# kept\nworkstation::role: workstation::role::base\nworkstation::versions:\n  trivy: "0.76.2"\nworkstation::profiles: [ base, security ]\n')
  assert.match(await readFile(files.hiera, 'utf8'), /datadir: \.\n {4}path: puppet\.yaml/)
  await assert.rejects(writePuppetData(files, { ...change, versions: [{ tool: 'trivy', version: '0.76.0', current: '0.76.2' }] }), /not a version of trivy newer than 0\.76\.2/)
  await assert.rejects(writePuppetData(files, { ...change, versions: [{ tool: '../x', version: '1.0.0', current: '0.1.0' }] }), /not the name of a tool/)
})

test('the first write creates the data, and refuses a file that is not a mapping', async () => {
  const store = await mkdtemp(join(tmpdir(), 'chade-puppet-'))
  const files = puppetFiles(store, 'm', 'linux')
  const change = { provisioning: provisioning({ data: files.data }), versions: [{ tool: 'trivy', version: '0.76.2', current: '0.76.1' }], profiles: ['base'] }
  await writePuppetData(files, change)
  assert.equal(await readFile(files.data, 'utf8'), '---\nworkstation::versions:\n  trivy: "0.76.2"\nworkstation::profiles: [ base ]\n')
  await writeFile(files.data, '# only a comment\n')
  await writePuppetData(files, change)
  assert.equal(await readFile(files.data, 'utf8'), '# only a comment\n\nworkstation::versions:\n  trivy: "0.76.2"\nworkstation::profiles: [ base ]\n')
  await writePuppetData(files, { ...change, versions: [{ tool: 'kubectl', version: '1.10', current: '1.9' }] })
  assert.match(await readFile(files.data, 'utf8'), /kubectl: "1\.10"/)
  await writeFile(files.data, '- a list\n')
  await assert.rejects(writePuppetData(files, change), /is not a mapping of Hiera keys/)
})

test('the saved inventory takes the new data at once', () => {
  const inventory: Inventory = {
    machine: 'm',
    date: '',
    tools: [{ system: 'linux', name: 'trivy', source: 'direct', path: '/home/u/.local/bin/trivy', version: '0.76.1', managed: { engine: 'puppet', desired: '0.76.1' } }],
    dependencies: [],
    apt: [],
    problems: [],
    provisioning: [provisioning({ wanted: ['base'], unread: true })],
  }
  applyData(inventory, { provisioning: provisioning(), versions: [{ tool: 'trivy', version: '0.76.2', current: '0.76.1' }], profiles: ['base'] })
  assert.deepEqual(inventory.tools[0].managed, { engine: 'puppet', desired: '0.76.2' })
  assert.equal(inventory.tools[0].command, 'noop && apply')
  assert.deepEqual(inventory.provisioning?.[0].profiles, ['base'])
  assert.equal(inventory.provisioning?.[0].desired.trivy, '0.76.2')
  assert.equal(inventory.provisioning?.[0].unread, undefined)
})

test('Puppet gives its own folders, and a gem of the user that no terminal finds is found through Ruby', linuxOnly, async () => {
  const root = await mkdtemp(join(tmpdir(), 'chade-puppet-home-'))
  const home = join(root, 'home')
  const none: Run = async () => ({ code: NOT_FOUND, stdout: '', stderr: '' })
  const hostWith = (run: Run): Host => ({ machine: 'm', home, run, systems: [{ kind: 'linux', id: 'linux' }] })
  assert.equal(await readPuppet(hostWith(none), { kind: 'linux', id: 'linux' }, join(root, 'store')), undefined)
  // uses folders that differ from the defaults of a user, as a run as root or a puppet.conf gives them
  const modules = join(root, 'etc', 'code', 'modules')
  const report = join(root, 'cache', 'state', 'last_run_report.yaml')
  const gems = join(home, '.local', 'share', 'gem', 'ruby', '3.2.0', 'bin')
  const command = join(gems, 'puppet')
  const host = hostWith(fakePuppet({ path: command, modulepath: `${join(root, 'missing')}:${modules}`, report, userHome: home, gems }))
  const system = host.systems[0]
  assert.equal(await readPuppet(host, system, join(root, 'store')), undefined)
  const module = join(modules, 'workstation')
  await mkdir(join(module, 'data'), { recursive: true })
  await writeFile(join(module, 'data', 'common.yaml'), `${MODULE}workstation::bin_dir: "%{facts.user_home}/tools"\n`)
  await writeFile(join(module, 'metadata.json'), '{"name":"other-workstation","version":"9.9.9"}')
  assert.equal(await readPuppet(host, system, join(root, 'store')), undefined)
  await writeFile(join(module, 'metadata.json'), '{"name":"devpro-workstation","version":"0.1.0"}')
  await mkdir(dirname(report), { recursive: true })
  await writeFile(report, REPORT)
  const found = await readPuppet(host, system, join(root, 'store'), ['base'])
  assert.equal(found?.module, '0.1.0')
  assert.deepEqual(found?.install, { command, path: command, version: '8.34.0', module: modules, report })
  assert.equal(found?.bin, join(home, 'tools'))
  assert.match(found?.commands[0] ?? '', new RegExp(`^${command} apply --noop `))
  assert.deepEqual(found?.desired, { trivy: '0.76.2', cosign: '3.1.6' })
  assert.deepEqual([found?.profiles, found?.wanted, found?.run?.changed], [[], ['base'], 3])
  assert.equal(found?.unread, undefined)
  // a data written by hand, without the configuration of Hiera that chade writes beside it
  const files = puppetFiles(join(root, 'store'), 'm', 'linux')
  await mkdir(dirname(files.data), { recursive: true })
  await writeFile(files.data, 'workstation::versions:\n  trivy: "0.76.1"\n')
  assert.equal((await readPuppet(host, system, join(root, 'store')))?.unread, true)
  assert.equal(await writePuppetData(files, { provisioning: provisioning({ data: files.data }), versions: [] }), `${files.hiera} written, so that Puppet reads ${files.data}`)
  assert.equal(await readFile(files.data, 'utf8'), 'workstation::versions:\n  trivy: "0.76.1"\n')
  assert.equal((await readPuppet(host, system, join(root, 'store')))?.unread, undefined)
  // takes the copy that a new terminal finds first, as the user types puppet there, and its commands keep the short name
  const answers = { path: command, modulepath: modules, report, userHome: home, gems: join(root, 'other') }
  const inTerminal = await readPuppet(hostWith(fakePuppet({ ...answers, shell: 'terminal' })), system, join(root, 'store'))
  assert.deepEqual([inTerminal?.install?.command, inTerminal?.install?.path], ['puppet', command])
  assert.match(inTerminal?.commands[1] ?? '', /^puppet apply --hiera_config /)
  // gives the full path of a copy that only the PATH of chade has, because a terminal of the user does not find it
  const onPath = await readPuppet(hostWith(fakePuppet({ ...answers, shell: 'path' })), system, join(root, 'store'))
  assert.equal(onPath?.install?.command, command)
  // gives the line of a newer release, and goes on without it when GitHub does not answer
  const line = 'curl -fsSL https://raw.githubusercontent.com/devpro/puppet-workstation/v0.1.2/scripts/install.sh | bash'
  assert.deepEqual((await readPuppet(host, system, join(root, 'store'), undefined, async () => '0.1.2'))?.release, { version: '0.1.2', command: line })
  const offline = await readPuppet(host, system, join(root, 'store'), undefined, () => Promise.reject(new Error('no network')))
  assert.deepEqual([offline?.module, offline?.release], ['0.1.0', undefined])
  // gives no line for the module of a clone, in .vendor/modules beside modules.lock.yaml, because a release does not update it
  await writeFile(join(modules, '..', '..', 'modules.lock.yaml'), 'modules: {}\n')
  const clone = await readPuppet(host, system, join(root, 'store'), undefined, async () => '0.1.2')
  assert.deepEqual([clone?.module, clone?.release], ['0.1.0', undefined])
})

test('a newer release of the module gets the line of its install script', () => {
  const address = 'https://raw.githubusercontent.com/devpro/puppet-workstation'
  assert.deepEqual(moduleRelease('0.1.2', '0.2.0', 'linux'), { version: '0.2.0', command: `curl -fsSL ${address}/v0.2.0/scripts/install.sh | bash` })
  // gives the script of Ruby to Windows, because the Command Prompt has no bash
  assert.deepEqual(moduleRelease('0.1.0', '0.1.2', 'windows'), { version: '0.1.2', command: `curl -fsSL ${address}/v0.1.2/scripts/install.rb | ruby` })
  assert.equal(moduleRelease('0.2.0', '0.2.0', 'linux'), undefined)
  assert.equal(moduleRelease('0.3.0', '0.2.0', 'linux'), undefined)
  assert.equal(moduleRelease(undefined, '0.2.0', 'linux'), undefined)
  assert.equal(moduleRelease('0.1.2', undefined, 'linux'), undefined)
  assert.deepEqual(releaseLines(moduleRelease('0.1.2', '0.2.0', 'linux')), ['The module 0.2.0 is released, and this line installs it:', `  curl -fsSL ${address}/v0.2.0/scripts/install.sh | bash`])
  assert.deepEqual(releaseLines(undefined), [])
})

test('chade setup gives the lines of the latest release, for an install as for an update', () => {
  const address = 'https://raw.githubusercontent.com/devpro/puppet-workstation/v0.1.2/scripts'
  const lines = [
    'devpro-workstation 0.1.2 is the latest release, and one line installs or updates it',
    'On Linux and in WSL:',
    `  curl -fsSL ${address}/install.sh | bash`,
    'On Windows, in the Command Prompt:',
    `  curl -fsSL ${address}/install.rb | ruby`,
  ]
  assert.deepEqual(moduleLines('0.1.2', []), lines)
  const found = [provisioning({ system: 'linux', module: '0.1.0' }), provisioning({ system: 'windows', module: undefined })]
  assert.deepEqual(moduleLines('0.1.2', found), [...lines, 'The last inventory found the module on linux 0.1.0, windows without a version'])
})

test('the folder of the tools is the one of the module, with the home that Puppet gives', () => {
  const module = 'workstation::bin_dir: "%{facts.user_home}/.local/bin"\n'
  assert.equal(binDir(module, undefined, '/home/u', 'linux'), '/home/u/.local/bin')
  assert.equal(binDir(module, 'workstation::bin_dir: /opt/tools\n', '/home/u', 'linux'), '/opt/tools')
  assert.equal(binDir(module, undefined, 'C:/Users/u', 'windows'), String.raw`C:\Users\u\.local\bin`)
  assert.equal(binDir(module, undefined, undefined, 'linux'), undefined)
  assert.equal(binDir('workstation::versions: {}\n', undefined, '/home/u', 'linux'), undefined)
})

test('the configuration gives the profiles of each system', () => {
  const config = parseConfig('store: /s\nprovisioning:\n  linux:\n    profiles: [base, security, base]\n', '/home/u')
  assert.deepEqual(config.provisioning, { linux: { profiles: ['base', 'security'] } })
  assert.throws(() => parseConfig('store: /s\nprovisioning:\n  linux:\n    profiles: [Base]\n', '/home/u'), /lower-case letters/)
  assert.throws(() => parseConfig('store: /s\nprovisioning:\n  macos: {}\n', '/home/u'), /unknown key macos/)
})
