import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { win32 } from 'node:path'
import { NOT_FOUND } from './exec.js'
import type { Side } from './places.js'
import { isNativeWindows, type Host } from './system.js'

// lists layered vulnerability scanners where missing tools simply drop their layer
export const SCANNERS = ['osv-scanner', 'trivy', 'grype'] as const

export type Scanner = (typeof SCANNERS)[number]

// maps each scanner to its winget package folder prefix under %LOCALAPPDATA%\Microsoft\WinGet\Packages
const WINGET: Record<Scanner, string> = { 'osv-scanner': 'Google.OSVScanner_', trivy: 'AquaSecurity.Trivy_', grype: 'Anchore.Grype_' }

export interface Tool {
  name: Scanner
  command: string
  version: string
  cwd?: string
  // pairs local and target-system paths for temporary scanner input files
  temp: { local: string; system: string }
}

// extracts the first semver version token from differing scanner --version outputs
export function versionOf(output: string): string {
  // splits into words first so the regex stays anchored and avoids scanning whole lines repeatedly
  const words = output.split(/\s+/).map((word) => /^v?(\d+\.\d+\.\d+)/.exec(word)?.[1])
  return words.find((version) => version !== undefined) ?? 'unknown'
}

// locates a scanner on PATH or in the winget folder, which WSL sessions started before install do not see on PATH
export async function findTool(host: Host, side: Side, name: Scanner): Promise<Tool | undefined> {
  const versionArgs = name === 'grype' ? ['version'] : ['--version']
  if (!side.windows) {
    const found = await host.run(name, versionArgs)
    if (found.code === NOT_FOUND) return undefined
    return { name, command: name, version: versionOf(found.stdout), temp: { local: tmpdir(), system: tmpdir() } }
  }
  const windows = host.windows
  if (!windows) return undefined
  const native = isNativeWindows(host)
  const where = await windows.exec(['where', name])
  let path = where.code === 0 ? where.stdout.split(/\r?\n/)[0].trim() : undefined
  const localAppData = await windows.env('LOCALAPPDATA')
  if (!path && localAppData) {
    const packages = win32.join(localAppData, 'Microsoft', 'WinGet', 'Packages')
    const folder = (await readdir(await windows.linuxPath(packages).catch(() => '')).catch(() => [])).find((entry) => entry.startsWith(WINGET[name]))
    if (folder) path = win32.join(packages, folder, `${name}.exe`)
  }
  const temp = await windows.env('TEMP')
  if (!path || !temp) return undefined
  const command = native ? path : await windows.linuxPath(path)
  const version = await host.run(command, versionArgs, { cwd: windows.cwd() })
  if (version.code === NOT_FOUND) return undefined
  return { name, command, version: versionOf(version.stdout), cwd: windows.cwd(), temp: { local: native ? temp : await windows.linuxPath(temp), system: temp } }
}
