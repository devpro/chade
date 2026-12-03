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
