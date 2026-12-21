import { spawn } from 'node:child_process'
import { openSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// stores running daemon details beside the config so later commands can find and authenticate to it
export interface DaemonState {
  pid: number
  address: string
  token: string
  version: string
  startedAt: string
}

export const DEFAULT_PORT = 7843

const START_TIMEOUT_MS = 15_000

export function statePath(configFile: string): string {
  return join(dirname(configFile), 'daemon.json')
}

export function logPath(configFile: string): string {
  return join(dirname(configFile), 'daemon.log')
}

export function signInUrl(state: DaemonState): string {
  return `${state.address}/#token=${state.token}`
}

export async function writeState(configFile: string, state: DaemonState): Promise<void> {
  await mkdir(dirname(configFile), { recursive: true })
  // restricts daemon.json to owner-only permissions because the token grants access to the interface
  await writeFile(statePath(configFile), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
}

export async function removeState(configFile: string): Promise<void> {
  await rm(statePath(configFile), { force: true })
}

// returns the running daemon only if it answers its token, ignoring stale state files from killed processes
export async function runningDaemon(configFile: string): Promise<DaemonState | undefined> {
  let state: DaemonState
  try {
    state = JSON.parse(await readFile(statePath(configFile), 'utf8')) as DaemonState
  } catch {
    return undefined
  }
  try {
    const response = await fetch(`${state.address}/api/ping`, { headers: { Authorization: `Bearer ${state.token}` }, signal: AbortSignal.timeout(3000) })
    return response.ok ? state : undefined
  } catch {
    return undefined
  }
}

export async function stopDaemon(configFile: string): Promise<DaemonState | undefined> {
  const state = await runningDaemon(configFile)
  if (state) {
    try {
      process.kill(state.pid)
    } catch {
      // ignores ESRCH when the process exited between answering and receiving the signal
    }
  }
  // removes daemon.json here because Windows terminates processes without running cleanup handlers
  await removeState(configFile)
  return state
}

// spawns a detached daemon process that outlives this terminal and waits until it answers
export async function startDaemon(configFile: string, port: number): Promise<DaemonState> {
  await mkdir(dirname(configFile), { recursive: true })
  const log = openSync(logPath(configFile), 'w')
  // reuses current Node.js flags and entry script so source runs spawn a source daemon
  const args = [...process.execArgv, process.argv[1], '--config', configFile, 'daemon', 'run', '--port', String(port)]
  const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', log, log], windowsHide: true })
  let exited = false
  child.once('exit', () => (exited = true))
  child.once('error', () => (exited = true))
  child.unref()
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline && !exited) {
    await new Promise((resolve) => setTimeout(resolve, 150))
    const state = await runningDaemon(configFile)
    if (state && state.pid === child.pid) return state
  }
  const output = (await readFile(logPath(configFile), 'utf8').catch(() => '')).trim()
  const reason = output ? `: ${output.replace(/^chade: /, '')}` : `, ${logPath(configFile)} may say why`
  throw new Error(`the server did not start${reason}`)
}
