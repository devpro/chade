import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { constants, setPriority } from 'node:os'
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
  // Gives what to keep of each line of the output, as it comes, for a command that writes more than memory should hold.
  filter?: (line: string) => string | undefined
  // The most the output can hold, 256 MB when absent.
  maxBytes?: number
  // Leaves the processor to the other work of the machine.
  background?: boolean
}

export type Run = (command: string, args: string[], options?: RunOptions) => Promise<Result>

// The exit code a shell gives a command it cannot find, so "not installed" reads the same here as in a script.
export const NOT_FOUND = 127

// The exit code a shell gives a command it found and could not run, as the output is not whole and must not be read as a result.
const CUT = 126
const MAX_BYTES = 256 * 1024 * 1024

// names nice by its full path, so that a system without it runs the command as it is, and not as one that is not installed
const NICE = ['/usr/bin/nice', '/bin/nice'].find((path) => existsSync(path))

export const run: Run = (command, args, options = {}) => {
  // goes through nice, as setPriority changes one thread on Linux, and the scanners have many
  if (options.background && process.platform !== 'win32' && NICE) return start(NICE, ['-n', '19', command, ...args], options)
  return start(command, args, options)
}

// lowers the priority of a process of Windows, which the processes it starts inherit
function lower(child: ChildProcess, options: RunOptions): void {
  if (!options.background || process.platform !== 'win32' || child.pid === undefined) return
  try {
    setPriority(child.pid, constants.priority.PRIORITY_LOW)
  } catch {
    // a command that has already ended has no priority to lower
  }
}

const start: Run = (command, args, options = {}) => {
  if (options.filter) return runFiltered(command, args, options, options.filter)
  return options.signal
    ? runStoppable(command, args, options, options.signal)
    : new Promise((resolve) => {
        const child = execFile(
          command,
          args,
          { cwd: options.cwd, env: options.env ? { ...process.env, ...options.env } : undefined, encoding: 'buffer', maxBuffer: options.maxBytes ?? MAX_BYTES, timeout: options.timeoutMs ?? 300_000, windowsHide: true },
          (error, stdout, stderr) => {
            const cut = error !== null && String((error as { code?: unknown }).code) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            resolve({ code: cut ? CUT : exitCode(error), stdout: stdout.toString(options.encoding ?? 'utf8'), stderr: cut ? tooLarge(options) : stderr.toString('utf8') })
          },
        )
        lower(child, options)
      })
}

const tooLarge = (options: RunOptions): string => `its output is larger than ${Math.round((options.maxBytes ?? MAX_BYTES) / 1024 ** 2)} MB`

// runs a command and keeps of its output what the filter gives, line by line
function runFiltered(command: string, args: string[], options: RunOptions, filter: (line: string) => string | undefined): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ? { ...process.env, ...options.env } : undefined, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    lower(child, options)
    const kept: string[] = []
    const stderr: Buffer[] = []
    let size = 0
    let rest = ''
    let failure: string | undefined
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 300_000)
    const keep = (line: string): void => {
      const text = filter(line)
      if (text === undefined) return
      kept.push(text)
      size += text.length + 1
    }
    child.stdout.setEncoding(options.encoding ?? 'utf8')
    child.stdout.on('data', (chunk: string) => {
      if (failure) return
      const lines = (rest + chunk).split('\n')
      rest = lines.pop() ?? ''
      try {
        lines.forEach(keep)
      } catch (error) {
        failure = `its output cannot be read: ${error instanceof Error ? error.message : String(error)}`
      }
      if (size > (options.maxBytes ?? MAX_BYTES)) failure = tooLarge(options)
      if (failure) child.kill()
    })
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    const end = (code: number): void => {
      clearTimeout(timer)
      if (rest !== '' && !failure) keep(rest)
      resolve(failure ? { code: CUT, stdout: '', stderr: failure } : { code, stdout: kept.join('\n'), stderr: Buffer.concat(stderr).toString('utf8') })
    }
    child.on('error', (error: NodeJS.ErrnoException) => end(error.code === 'ENOENT' ? NOT_FOUND : 1))
    child.on('close', (code) => end(code ?? CUT))
  })
}

// runs a command that the signal or the timeout stops with the commands it started.
// Starts it detached on Linux, so that it leads a process group, because execFile ignores this option.
function runStoppable(command: string, args: string[], options: RunOptions, signal: AbortSignal): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ? { ...process.env, ...options.env } : undefined, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    lower(child, options)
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
