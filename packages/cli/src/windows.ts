import { existsSync } from 'node:fs'
import { NOT_FOUND, type Result, type Run, type RunOptions } from './exec.js'

// uses /mnt/c as cwd because cmd.exe rejects Linux paths and falls back to C:\Windows with a warning on every call
const WINDOWS_CWD = '/mnt/c'

// matches cmd.exe exit code 9009 for missing commands, equivalent to shell exit code 127
const CMD_NOT_FOUND = 9009

// runs Windows commands via cmd.exe, either through WSL interop or directly on native Windows
export class Windows {
  private readonly variables = new Map<string, string | undefined>()

  constructor(
    private readonly run: Run,
    private readonly native = false,
  ) {}

  cwd(): string | undefined {
    return !this.native && existsSync(WINDOWS_CWD) ? WINDOWS_CWD : undefined
  }

  async exec(args: string[], options: RunOptions = {}): Promise<Result> {
    const result = await this.run('cmd.exe', ['/d', '/c', ...args], { cwd: this.cwd(), ...options })
    return result.code === CMD_NOT_FOUND ? { ...result, code: NOT_FOUND } : result
  }

  async env(name: string): Promise<string | undefined> {
    if (!this.variables.has(name)) {
      const result = await this.exec(['echo', `%${name}%`])
      const value = result.stdout.trim()
      // treats echoed %VAR% literally as unset because cmd.exe prints undefined variables unchanged
      this.variables.set(name, result.code === 0 && value !== '' && value !== `%${name}%` ? value : undefined)
    }
    return this.variables.get(name)
  }

  async expand(path: string): Promise<string> {
    let expanded = path
    for (const [match, name] of path.matchAll(/%([^%]+)%/g)) {
      const value = await this.env(name)
      if (value === undefined) throw new Error(`Windows variable ${match} is not defined, in ${path}`)
      expanded = expanded.replace(match, value)
    }
    return expanded
  }

  // translates a path of WSL, because Puppet on Windows reads the store through this path
  async windowsPath(path: string): Promise<string> {
    if (this.native) return path
    const result = await this.run('wslpath', ['-w', path])
    if (result.code !== 0) throw new Error(`wslpath cannot translate ${path}: ${result.stderr.trim()}`)
    return result.stdout.trim()
  }

  // translates a Windows path to a local readable path, returning it unchanged on native Windows
  async linuxPath(windowsPath: string): Promise<string> {
    if (this.native) return windowsPath
    const result = await this.run('wslpath', ['-u', windowsPath])
    if (result.code !== 0) throw new Error(`wslpath cannot translate ${windowsPath}: ${result.stderr.trim()}`)
    return result.stdout.trim()
  }
}
