import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { copiesOf, type Inventory } from '@chade/daemon'
import { NOT_FOUND, type Run } from '../src/exec.js'
import { parseWingetPins } from '../src/installed.js'
import { inventory, renderInventory } from '../src/inventory.js'
import type { Host } from '../src/system.js'
import { Windows } from '../src/windows.js'
import { goBinary } from './go-binary.js'

const linuxOnly = { skip: process.platform === 'win32' }
const offline = async (): Promise<Response> => new Response(null, { status: 404 })
const answer = (stdout: string, code = 0) => ({ code, stdout, stderr: '' })

async function program(path: string, content: string | Buffer = 'elf'): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  await chmod(path, 0o755)
}

test('the inventory gives the packages on hold, and how to remove each copy of a tool', linuxOnly, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chade-copies-')))
  const home = join(root, 'home')
  const own = join(home, '.local', 'bin')
  const shared = join(root, 'shared')
  const system = join(root, 'system')
  const nvm = join(home, '.nvm', 'versions', 'node', 'v24.1.0')
  // makes nvm a git repository, as its installer does
  await mkdir(join(home, '.nvm', '.git'), { recursive: true })
  await program(join(own, 'helm'), goBinary('helm.sh/helm/v3', 'v3.22.2'))
  await program(join(shared, 'helm'), goBinary('helm.sh/helm/v3', 'v3.19.0'))
  for (const name of ['terraform', 'python3', 'rg', 'claude']) await program(join(own, name))
  for (const name of ['terraform', 'python3', 'rg', 'node']) await program(join(system, name))
  await program(join(nvm, 'bin', 'node'))
  await program(join(nvm, 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'))
  await writeFile(join(nvm, 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), '{"version":"2.1.0"}')
  await symlink('../lib/node_modules/@anthropic-ai/claude-code/cli.js', join(nvm, 'bin', 'claude'))
  const run: Run = async (command, args) => {
    const name = args[1]?.split('/').at(-1) ?? ''
    if (command === 'dpkg') return args[1].startsWith(system) ? answer(`${name}: ${args[1]}\n`) : answer('', 1)
    if (command === 'dpkg-query') return answer('terraform\tno\toptional\npython3\tno\timportant\nrg\tno\toptional\nnode\tno\toptional\n')
    if (command === 'apt-mark') return answer(args[0] === 'showhold' ? 'terraform\n' : 'terraform\npython3\nrg\n')
    if (command === 'apt-cache') return answer('terraform:\n  Installed: 1.17.3-1\n  Candidate: 1.17.4-1\n')
    if (command === 'apt') return answer('Listing...\nterraform/noble 1.17.4-1 amd64 [upgradable from: 1.17.3-1]\nx/noble 2 amd64 [upgradable from: 1]\n')
    if (command === 'npm') return answer(args[0] === 'ls' ? '{"dependencies":{"@anthropic-ai/claude-code":{"version":"2.1.0"}}}' : '')
    return answer('', NOT_FOUND)
  }
  const host: Host = { machine: 'TEST-PC', home, run, systems: [{ kind: 'linux', id: 'linux' }] }
  const result = await inventory(undefined, host, { fetch: offline, environment: { path: [own, join(nvm, 'bin'), shared, system].join(':'), direct: [own, shared] } })

  assert.deepEqual(result.held, [{ system: 'linux', manager: 'apt', name: 'terraform', version: '1.17.3-1', latest: '1.17.4-1', command: 'sudo apt-mark unhold terraform' }])
  // leaves the package on hold out of the count, because apt upgrade does not upgrade it
  assert.equal(result.apt[0].upgradable, 1)
  assert.equal(result.tools.find((tool) => tool.name === 'terraform' && tool.source === 'apt')?.command, undefined)

  const copies = new Map(copiesOf(result.tools).map((one) => [one.name, one.tools.map((tool) => [tool.source, tool.remove ?? tool.kept])]))
  assert.deepEqual([...copies], [
    ['claude', [['direct', `rm ${own}/claude`], ['npm', `npm uninstall --global --prefix ${nvm} @anthropic-ai/claude-code`]]],
    ['helm', [['direct', `rm ${own}/helm`], ['direct', `sudo rm ${shared}/helm`]]],
    ['node', [['nvm', 'nvm keeps the version in use'], ['apt', 'another package needs it']]],
    ['python3', [['direct', `rm ${own}/python3`], ['apt', 'part of the system']]],
    ['rg', [['direct', `rm ${own}/rg`], ['apt', 'sudo apt remove rg']]],
    ['terraform', [['direct', `rm ${own}/terraform`], ['apt', 'sudo apt remove terraform']]],
  ])
  // lists the package once, although npm and the PATH both give it
  assert.equal(result.tools.filter((tool) => tool.package === '@anthropic-ai/claude-code' || tool.name === '@anthropic-ai/claude-code').length, 1)

  const text = renderInventory(result)
  assert.ok(text.includes('On hold: 1, left out of the upgrades\n  terraform 1.17.3-1, 1.17.4-1 is available (apt, linux): sudo apt-mark unhold terraform\n'), text)
  assert.ok(text.includes(`Tools with several copies: 6, keep one copy of each\n`), text)
  assert.ok(text.includes(`  helm on linux\n    3.22.2, ${own}/helm, runs: rm ${own}/helm\n    3.19.0, ${shared}/helm: sudo rm ${shared}/helm\n`), text)
})

test('a tool with one copy, or listed without a path, has no copy to remove', () => {
  assert.deepEqual(copiesOf([
    { system: 'linux', name: 'a', source: 'npm' },
    { system: 'linux', name: 'a', source: 'direct', path: '/usr/local/bin/a' },
    { system: 'windows', name: 'a', source: 'direct', path: 'C:\\a.exe' },
  ]), [])
  const empty: Inventory = { machine: 'm', date: '', tools: [], dependencies: [], apt: [], problems: [] }
  // reads an inventory saved without the list of holds
  assert.doesNotMatch(renderInventory(empty), /hold|copies/)
})

test('the pins of winget are packages on hold', async () => {
  const table = ['Nom       ID        Version Type       Source', '---------------------------------------------', 'Git       Git.Git   2.51.0  Blocage    winget'].join('\r\n')
  assert.deepEqual(parseWingetPins(table), [{ name: 'Git', id: 'Git.Git', version: '2.51.0' }])
  assert.deepEqual(parseWingetPins('There are no pins configured.\r\n'), [])
  const run: Run = async (_, args) => (args.includes('pin') ? answer(table) : answer(''))
  const host: Host = { machine: 'TEST-PC', home: '/h', run, windows: new Windows(run, true), systems: [{ kind: 'windows', id: 'windows' }] }
  const result = await inventory(undefined, host, { fetch: offline })
  assert.deepEqual(result.held, [{ system: 'windows', manager: 'winget', name: 'Git', version: '2.51.0', command: 'winget pin remove --id Git.Git --exact' }])
})
