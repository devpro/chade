import assert from 'node:assert/strict'
import { test } from 'node:test'
import { run } from '../src/exec.js'

test('a command stops when its signal is aborted, with the commands it started', async () => {
  const controller = new AbortController()
  const started = Date.now()
  // starts a child that waits, as git waits for the ssh it started
  const script = "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' }); setTimeout(() => {}, 60000)"
  const running = run(process.execPath, ['-e', script], { signal: controller.signal })
  setTimeout(() => controller.abort(), 300)
  const result = await running
  assert.notEqual(result.code, 0)
  assert.ok(Date.now() - started < 30_000)
})

test('a command given a signal already aborted does not run', async () => {
  const result = await run(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { signal: AbortSignal.abort() })
  assert.notEqual(result.code, 0)
})

test('an output that is cut is a failure, and never read as the result of the command', async () => {
  const script = "process.stdout.write('x'.repeat(50) + '\\n' + 'y'.repeat(5000))"
  const cut = await run(process.execPath, ['-e', script], { maxBytes: 1000 })
  assert.equal(cut.code, 126)
  assert.match(cut.stderr, /its output is larger than/)
  // excludes lines dropped by the filter from the maxBytes buffer limit
  const filtered = await run(process.execPath, ['-e', script], { maxBytes: 1000, filter: (line) => (line.startsWith('x') ? line : undefined) })
  assert.deepEqual([filtered.code, filtered.stdout], [0, 'x'.repeat(50)])
  const broken = await run(process.execPath, ['-e', script], { filter: () => JSON.parse('{') as string })
  assert.equal(broken.code, 126)
})
