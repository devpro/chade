import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = (name: string): string => JSON.stringify(new URL(`../src/${name}`, import.meta.url).href)

// works in a temporary folder with a background command that never ends, as a scan does with a scanner
const WORK = `
const { run } = await import(${source('exec.ts')})
const { exitOnSignals, inTemporaryFolder } = await import(${source('stopping.ts')})
exitOnSignals()
await inTemporaryFolder(process.env.PARENT + '/work-', async (folder) => {
  const command = "const { writeFileSync } = require('node:fs'); writeFileSync(process.argv[1] + '/image.tar', 'x'); console.error(process.pid); setInterval(() => {}, 1000)"
  const running = run(process.execPath, ['-e', command, folder], { background: true })
  const { existsSync } = await import('node:fs')
  while (!existsSync(folder + '/image.tar')) await new Promise((resolve) => setTimeout(resolve, 20))
  const { execFileSync } = await import('node:child_process')
  console.log(JSON.stringify({ folder, pids: execFileSync('pgrep', ['-P', String(process.pid)]).toString().trim().split('\\n').map(Number) }))
  await running
})
`

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
  test(`work stopped by ${signal} leaves neither its folder nor its command`, { skip: process.platform !== 'linux' }, async () => {
    const parent = await mkdtemp(join(tmpdir(), 'stopping-'))
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', WORK], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, PARENT: parent }, stdio: ['ignore', 'pipe', 'inherit'] })
    const line = await new Promise<string>((resolve) => child.stdout.once('data', (chunk: Buffer) => resolve(chunk.toString())))
    const { folder, pids } = JSON.parse(line) as { folder: string; pids: number[] }
    assert.ok(existsSync(join(folder, 'image.tar')))
    const ended = new Promise((resolve) => child.once('exit', resolve))
    // signals chade alone, because a service manager does not reach the commands it started
    child.kill(signal)
    assert.equal(await ended, code)
    assert.equal(existsSync(folder), false)
    // waits a little, because the command ends just after chade
    for (let tries = 0; tries < 50 && pids.some(alive); tries++) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(pids.filter(alive), [])
  })
}
