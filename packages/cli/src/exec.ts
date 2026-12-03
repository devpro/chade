import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'

export interface Result {
  code: number
  stdout: string
  stderr: string
}

export interface RunOptions {
  cwd?: string
  encoding?: BufferEncoding
  timeoutMs?: number
  // Variables added to those of this process.
  env?: NodeJS.ProcessEnv
  // stops the command and the commands it started
  signal?: AbortSignal
}

export type Run = (command: string, args: string[], options?: RunOptions) => Promise<Result>

// The exit code a shell gives a command it cannot find, so "not installed" reads the same here as in a script.
export const NOT_FOUND = 127

export const run: Run = (command, args, options = {}) =>
  options.signal
    ? runStoppable(command, args, options, options.signal)
    : new Promise((resolve) => {
        execFile(
          command,
          args,
          { cwd: options.cwd, env: options.env ? { ...process.env, ...options.env } : undefined, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: options.timeoutMs ?? 300_000, windowsHide: true },
          (error, stdout, stderr) => {
            resolve({ code: exitCode(error), stdout: stdout.toString(options.encoding ?? 'utf8'), stderr: stderr.toString('utf8') })
          },
        )
      })

// runs a command that the signal or the timeout stops with the commands it started.
// Starts it detached on Linux, so that it leads a process group, because execFile ignores this option.
function runStoppable(command: string, args: string[], options: RunOptions, signal: AbortSignal): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ? { ...process.env, ...options.env } : undefined, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    const stop = (): void => killTree(child)
    const timer = setTimeout(stop, options.timeoutMs ?? 300_000)
    const end = (code: number): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      resolve({ code, stdout: Buffer.concat(stdout).toString(options.encoding ?? 'utf8'), stderr: Buffer.concat(stderr).toString('utf8') })
    }
    child.on('error', (error: NodeJS.ErrnoException) => end(error.code === 'ENOENT' ? NOT_FOUND : 1))
    child.on('close', (code) => end(code ?? 1))
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
}

// stops a command with the commands it started, because the ssh that git starts keeps its output open, and the command does not end before it
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    // names taskkill by its full path, so that a folder of the PATH cannot give another program
    execFile(join(process.env.SystemRoot ?? String.raw`C:\Windows`, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => undefined)
    return
  }
  try {
    process.kill(-child.pid)
  } catch {
    child.kill()
  }
}

function exitCode(error: (Error & { code?: unknown }) | null): number {
  if (!error) return 0
  if (error.code === 'ENOENT') return NOT_FOUND
  return typeof error.code === 'number' ? error.code : 1
}

export function runInherit(command: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    // cmd.exe parses its command line itself, so the line goes as written, without the quoting of Node.
    const child = spawn(command, args, { stdio: 'inherit', windowsVerbatimArguments: command === 'cmd.exe' })
    child.on('error', reject)
    child.on('close', (code) => resolve(code ?? 1))
  })
}
