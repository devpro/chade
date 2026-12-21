import assert from 'node:assert/strict'
import { getPriority } from 'node:os'
import { test } from 'node:test'
import { run, type Run } from '../src/exec.js'
import { busyWith, inBackground, readLoads, waitUntilFree, type Load } from '../src/load.js'
import type { Host } from '../src/system.js'
import { Windows } from '../src/windows.js'

const GB = 1e9
const FREE: Load = { system: 'linux', cpu: 0.1, free: 20 * GB, total: 32 * GB }
const BUSY: Load = { ...FREE, cpu: 0.9 }

test('a system is busy with half of its processor used, or with little free memory', () => {
  assert.equal(busyWith([FREE]), undefined)
  assert.equal(busyWith([FREE, { ...BUSY, system: 'windows' }]), 'windows uses 90% of its processor')
  assert.equal(busyWith([{ ...FREE, free: 3 * GB }]), 'linux has 3.0 GB of free memory')
  // allows an idle 8 GB machine to scan immediately despite having less than 4 GB free
  assert.equal(busyWith([{ ...FREE, free: 3 * GB, total: 8 * GB }]), undefined)
})

// fakes a monotonic clock advanced by sleep calls
function clock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let time = 0
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
  }
}

test('a scan waits until the machine is free, and says why once', async () => {
  const loads = [BUSY, { ...BUSY, cpu: 0.8 }, FREE]
  const lines: string[] = []
  let reads = 0
  await waitUntilFree(async () => [loads[reads++]], (line) => lines.push(line), clock())
  assert.equal(reads, 3)
  assert.deepEqual(lines, ['waiting up to 60 min for the machine to be less busy: linux uses 90% of its processor', 'the machine is free after 2 min 0 s'])
})

test('a scan starts at once on a free machine, without a line', async () => {
  const lines: string[] = []
  await waitUntilFree(async () => [FREE], (line) => lines.push(line), clock())
  assert.deepEqual(lines, [])
})

test('a scan starts after an hour on a machine that stays busy', async () => {
  const lines: string[] = []
  const time = clock()
  await waitUntilFree(async () => [BUSY], (line) => lines.push(line), time)
  assert.equal(time.now(), 3_600_000)
  assert.equal(lines.at(-1), 'starting on a busy machine after 60 min 0 s: linux uses 90% of its processor')
})

function wslHost(answer: { code: number; stdout: string }): Host {
  const fake: Run = async () => ({ ...answer, stderr: '' })
  return { machine: 'pc', home: '/h', run: fake, windows: new Windows(fake), systems: [{ kind: 'windows', id: 'windows' }, { kind: 'linux', id: 'wsl-ubuntu' }] }
}

test('the load of Windows is read from WSL, which does not see it', async () => {
  const loads = await readLoads(wslHost({ code: 0, stdout: '28\r\n66540240\r\n10991296\r\n' }), 10)
  assert.deepEqual(loads.map((load) => load.system), ['wsl-ubuntu', 'windows'])
  assert.deepEqual(loads[1], { system: 'windows', cpu: 0.28, total: 66540240 * 1024, free: 10991296 * 1024 })
  assert.ok(loads[0].cpu >= 0 && loads[0].cpu <= 1 && loads[0].total > 0)
})

test('a load of Windows that cannot be read does not hold the scan', async () => {
  assert.deepEqual((await readLoads(wslHost({ code: 1, stdout: '' }), 10)).map((load) => load.system), ['wsl-ubuntu'])
  assert.deepEqual((await readLoads(wslHost({ code: 0, stdout: 'nothing' }), 10)).map((load) => load.system), ['wsl-ubuntu'])
})

test('a command in the background has a lower priority, with the same result', async () => {
  const quiet = inBackground({ run } as Host).run
  // waits first, as Windows sets the priority once the process has started
  const script = "setTimeout(() => console.log(require('node:os').getPriority()), 500)"
  for (const options of [{}, { filter: (line: string) => line }]) {
    const result = await quiet(process.execPath, ['-e', script], options)
    assert.equal(result.code, 0)
    assert.ok(Number(result.stdout) > getPriority(), result.stdout)
  }
  assert.equal((await quiet('chade-no-such-command', [])).code, 127)
  assert.equal((await quiet(process.execPath, ['-e', 'process.exit(3)'])).code, 3)
})
