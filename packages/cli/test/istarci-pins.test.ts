import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkIstarci, pinsOf, reviewedBinaries, type IstarciSystem } from '../src/istarci-pins.js'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const ZIZMOR_OLD = 'zizmor 1.30.1'
const ZIZMOR_NEW = 'zizmor 1.33.1'

const MODULE = [
  'workstation::cosign::version: "3.1.6"',
  'workstation::cosign::sha256:',
  `  cosign-linux-amd64: ${sha256('cosign')}`,
  'workstation::checksums:',
  '  zizmor:',
  '    "1.33.1":',
  `      linux-amd64: ${sha256('archive')}`,
  'workstation::binary_checksums:',
  '  zizmor:',
  '    "1.33.1":',
  `      linux-amd64: ${sha256(ZIZMOR_NEW)}`,
  '    "1.30.1":',
  `      linux-amd64: ${sha256(ZIZMOR_OLD)}`,
  `      windows-amd64: ${sha256('zizmor.exe')}`,
  '',
].join('\n')

test('the module gives the tool and the version of each reviewed sha256 of a platform', () => {
  const reviewed = reviewedBinaries(MODULE, 'linux-amd64')
  assert.deepEqual(reviewed.get(sha256(ZIZMOR_NEW)), { tool: 'zizmor', version: '1.33.1' })
  assert.deepEqual(reviewed.get(sha256('cosign')), { tool: 'cosign', version: '3.1.6' })
  assert.equal(reviewed.get(sha256('zizmor.exe')), undefined)
})

test('the pins are found wherever the configuration puts them', () => {
  const config = ['checks:', '  secrets:', '    binary: /a/gitleaks', '    sha256: ABC', 'runners:', '  pipeline:', '    zizmor:', '      binary: /a/zizmor', '      sha256: def', 'other: [{ binary: /a/x }]', ''].join('\n')
  assert.deepEqual(pinsOf(config), [
    { binary: '/a/gitleaks', sha256: 'abc' },
    { binary: '/a/zizmor', sha256: 'def' },
  ])
})

// builds the paths of a Linux system, as the paths of Windows go through linuxPath in a real run
test('each pin of IstarCI is compared with the file and with the sha256 of the module', { skip: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'chade-istarci-'))
  const bin = join(home, '.local', 'bin')
  await mkdir(join(home, '.istarci'), { recursive: true })
  await mkdir(bin, { recursive: true })
  await mkdir(join(home, 'usr'))
  await writeFile(join(bin, 'zizmor'), ZIZMOR_NEW)
  await writeFile(join(bin, 'cosign'), 'changed on the disk')
  await writeFile(join(bin, 'poutine'), 'poutine')
  await writeFile(join(home, 'usr', 'zizmor'), ZIZMOR_OLD)
  const system: IstarciSystem = {
    config: join(home, '.istarci', 'config.yml'),
    read: async (path) => path,
    windows: false,
    bin,
    reviewed: reviewedBinaries(MODULE, 'linux-amd64'),
    managed: new Set(['zizmor', 'cosign']),
  }
  assert.equal(await checkIstarci(system), undefined)

  const pin = (binary: string, value: string) => `  - binary: ${binary}\n    sha256: ${value}\n`
  await writeFile(
    system.config,
    'pins:\n' +
      pin(join(bin, 'zizmor'), sha256(ZIZMOR_OLD)) +
      pin(join(bin, 'cosign'), sha256('cosign')) +
      pin(join(home, 'usr', 'zizmor'), sha256(ZIZMOR_OLD)) +
      pin(join(bin, 'poutine'), sha256('other')) +
      pin(join(bin, 'trivy'), sha256('trivy')) +
      pin('~/.local/bin/zizmor', sha256(ZIZMOR_NEW)),
  )
  const notes = (await checkIstarci(system))?.notes.map((note) => `${note.level}: ${note.text}`)
  assert.deepEqual(notes, [
    `warning: ${join(bin, 'zizmor')} is zizmor 1.33.1, and the configuration pins zizmor 1.30.1, so IstarCI refuses it. The sha256 of zizmor 1.33.1 in the module is ${sha256(ZIZMOR_NEW)}`,
    `warning: ${join(bin, 'cosign')} matches no version that the module knows, so IstarCI refuses it, and its sha256 must not be pinned`,
    `tip: Puppet does not manage ${join(home, 'usr', 'zizmor')}, which IstarCI runs, and Puppet checks ${bin}/zizmor on each run`,
    `warning: ${join(bin, 'poutine')} differs from its pin, so IstarCI refuses it`,
    `warning: ${join(bin, 'trivy')} does not exist, and IstarCI refuses to run it`,
    'warning: ~/.local/bin/zizmor is not an absolute path, so IstarCI refuses it',
  ])

  // creates an unreviewed binary matching its pin to trigger the unknown-release warning
  await writeFile(join(bin, 'zizmor'), 'built by hand')
  await writeFile(system.config, 'pins:\n' + pin(join(bin, 'zizmor'), sha256('built by hand')))
  assert.deepEqual((await checkIstarci(system))?.notes.map((note) => note.text), [`${join(bin, 'zizmor')} matches no version that the module knows: its pin comes from no reviewed release`])

  await writeFile(join(bin, 'zizmor'), ZIZMOR_NEW)
  await writeFile(system.config, 'pins:\n' + pin(join(bin, 'zizmor'), sha256(ZIZMOR_NEW)))
  assert.deepEqual(await checkIstarci(system), { config: system.config, notes: [] })

  await writeFile(system.config, 'checks: [\n')
  assert.deepEqual((await checkIstarci(system))?.notes, [{ level: 'warning', text: 'The configuration is not valid YAML' }])
})
