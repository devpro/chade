import { open, readdir, readFile, readlink, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Place } from '@chade/daemon'
import { parseImages } from './images.js'
import { endNote, NODE, nodeFindings, type Advisories } from './nodeadvisories.js'
import { labelOf, type Side } from './places.js'
import type { Host } from './system.js'

// Every Node.js of the machine, the ones a tool brings with it included, as each one has the flaws of its version whoever installed it.

export interface Found {
  path: string
  version: string
  // The processes that run it.
  running: string[]
  // The file was replaced or removed, and a process still runs what it was.
  replaced?: boolean
}

// The version each file was read as, with its size and date, as reading a file of 120 MB every hour for the same answer is a waste.
export type Versions = Record<string, { stamp: string; version?: string }>

// Node.js holds the address its headers are downloaded from, so its version is read without running a file found on the disk.
const RELEASE = /nodejs\.org\/download\/[a-z-]+\/v(\d+\.\d+\.\d+(?:-[\w.]+)?)\//
const MARK = Buffer.from('nodejs.org/download/')

export function versionIn(content: Buffer): string | undefined {
  for (let at = content.indexOf(MARK); at >= 0; at = content.indexOf(MARK, at + 1)) {
    const version = RELEASE.exec(content.toString('latin1', at, at + 120))?.[1]
    if (version) return version
  }
  return undefined
}

// The machine of an ELF file, as a package brings the Node.js of other systems, which never run here.
const ELF_MACHINES: Partial<Record<NodeJS.Architecture, number>> = { x64: 0x3e, arm64: 0xb7 }

export function runsHere(header: Buffer, arch: NodeJS.Architecture = process.arch): boolean {
  if (header.length < 20 || header.toString('latin1', 0, 4) !== '\x7fELF') return false
  const machine = ELF_MACHINES[arch]
  return machine === undefined || header.readUInt16LE(18) === machine
}

async function headerOf(path: string): Promise<Buffer> {
  const file = await open(path)
  try {
    const header = Buffer.alloc(20)
    await file.read(header, 0, 20, 0)
    return header
  } finally {
    await file.close()
  }
}

async function readVersion(path: string, versions: Versions): Promise<string | undefined> {
  const info = await stat(path).catch(() => undefined)
  if (!info) return undefined
  const stamp = `${info.size} ${info.mtimeMs}`
  if (versions[path]?.stamp === stamp) return versions[path].version
  const version = await headerOf(path)
    .then(async (header) => (runsHere(header) ? versionIn(await readFile(path)) : undefined))
    .catch(() => undefined)
  versions[path] = { stamp, ...(version ? { version } : {}) }
  return version
}

// ─── Linux ─────────────────────────────────────────────────────────────────

const DELETED = ' (deleted)'

interface Process {
  pid: string
  path: string
  // The file was replaced or removed since the start.
  deleted: boolean
}

// The processes of the user that run a Node.js, by the file they were started from.
async function processes(proc: string): Promise<Process[]> {
  const found: Process[] = []
  for (const pid of (await readdir(proc).catch(() => [])).filter((name) => /^\d+$/.test(name))) {
    const exe = await readlink(join(proc, pid, 'exe')).catch(() => '')
    const path = exe.endsWith(DELETED) ? exe.slice(0, -DELETED.length) : exe
    if (path.endsWith('/node')) found.push({ pid, path, deleted: exe.endsWith(DELETED) })
  }
  return found
}

// The Node.js of a process that the search did not find, as it lies elsewhere or was replaced.
async function startedFrom({ pid, path, deleted }: Process, proc: string, versions: Versions): Promise<Found | undefined> {
  if (!deleted) {
    const version = await readVersion(path, versions)
    return version ? { path, version, running: [] } : undefined
  }
  // The link of the process opens the file it runs even once that file is replaced.
  const version = versionIn(await readFile(join(proc, pid, 'exe')).catch(() => Buffer.alloc(0)))
  return version ? { path, version, running: [], replaced: true } : undefined
}

// The Node.js a distribution builds is left to the updates of the distribution, which fixes it without changing its version.
// It is a small file beside a library, or has no address of nodejs.org, so it is not read as one.
export async function linuxRuntimes(host: Host, home: string, versions: Versions, proc = '/proc'): Promise<Found[]> {
  const search = await host.run('find', [home, '/opt', '/usr/local', '/usr/bin', '-xdev', '-type', 'f', '-name', 'node', '-size', '+20M'], { timeoutMs: 120_000 })
  const found = new Map<string, Found>()
  for (const path of search.stdout.split('\n').filter(Boolean)) {
    const version = await readVersion(path, versions)
    if (version) found.set(path, { path, version, running: [] })
  }
  for (const process of await processes(proc)) {
    const key = process.deleted ? `${process.path}${DELETED}` : process.path
    const one = found.get(key) ?? (await startedFrom(process, proc, versions))
    if (!one) continue
    one.running.push(`process ${process.pid}`)
    found.set(key, one)
  }
  for (const path of Object.keys(versions)) if (!(await stat(path).catch(() => undefined))) delete versions[path]
  return [...found.values()]
}

// ─── Windows ───────────────────────────────────────────────────────────────

// Windows itself gives the version of an executable, and reads its own disk in a second where WSL takes minutes.
export const WINDOWS_RUNTIMES_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$running = @(Get-Process node | Where-Object { $_.Path } | ForEach-Object { [pscustomobject]@{ Id = $_.Id; Path = $_.Path } })',
  // asks for the folder of the 32-bit programs by a call, as its name in braces would be read as a value of the template
  String.raw`$globs = @("$env:ProgramFiles\nodejs\node.exe", "$([Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))\nodejs\node.exe", "$env:APPDATA\nvm\v*\node.exe", "$env:APPDATA\fnm\node-versions\*\installation\node.exe",`,
  String.raw`  "$env:LOCALAPPDATA\Volta\tools\image\node\*\node.exe", "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\OpenJS.NodeJS*\*\node.exe", "$env:USERPROFILE\.nuget\packages\microsoft.playwright\*\.playwright\node\win32_x64\node.exe")`,
  String.raw`if ($env:NVM_HOME) { $globs += "$env:NVM_HOME\v*\node.exe" }`,
  '$paths = @(Get-Command node.exe -All -CommandType Application | ForEach-Object { $_.Source }) + @($globs | ForEach-Object { Get-Item -Path $_ } | ForEach-Object { $_.FullName }) + @($running | ForEach-Object { $_.Path })',
  '$files = @($paths | Where-Object { $_ } | Sort-Object -Unique | ForEach-Object { [pscustomobject]@{ Path = $_; Version = (Get-Item -LiteralPath $_).VersionInfo.ProductVersion } })',
  'ConvertTo-Json -InputObject ([pscustomobject]@{ Files = $files; Running = $running }) -Depth 3 -Compress',
].join('\n')

export function readWindowsRuntimes(text: string): Found[] {
  const output = JSON.parse(text.replace(/^\uFEFF/, '').trim() || '{}') as { Files?: { Path: string; Version?: string | null }[]; Running?: { Id: number; Path: string }[] }
  return (output.Files ?? []).flatMap(({ Path: path, Version: text }) => {
    const version = /^v?(\d+\.\d+\.\d+)/.exec(text ?? '')?.[1]
    if (!version) return []
    const running = (output.Running ?? []).filter((one) => one.Path.toLowerCase() === path.toLowerCase()).map((one) => `process ${one.Id}`)
    return [{ path, version, running }]
  })
}

async function windowsRuntimes(host: Host): Promise<Found[]> {
  const encoded = Buffer.from(WINDOWS_RUNTIMES_SCRIPT, 'utf16le').toString('base64')
  const result = await host.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { cwd: host.windows?.cwd(), timeoutMs: 120_000 })
  if (result.code !== 0) {
    const reason = result.stderr.trim().split('\n')[0] || `exit code ${result.code}`
    throw new Error(`PowerShell cannot list the Node.js of Windows: ${reason}`)
  }
  return readWindowsRuntimes(result.stdout)
}

// The name winget knows the Node.js of Program Files by, as the LTS and the current one are two packages.
async function wingetId(host: Host): Promise<string | undefined> {
  const listed = await host.windows?.exec(['winget', 'list', '--id', 'OpenJS.NodeJS', '--accept-source-agreements', '--disable-interactivity'], { timeoutMs: 60_000 })
  return /OpenJS\.NodeJS(?:\.\w+)?/.exec(listed?.stdout ?? '')?.[0]
}

// ─── Images ────────────────────────────────────────────────────────────────

interface Holder {
  id: string
  version: string
}

// The images of Node.js and those built from them name its version in their environment, which is read without starting anything.
export function imageVersions(output: string): Holder[] {
  return output.split('\n').flatMap((line) => {
    const space = line.indexOf(' ')
    if (space < 0) return []
    const variables = (JSON.parse(line.slice(space + 1)) as string[] | null) ?? []
    const version = variables.map((one) => /^NODE_VERSION=v?(\d+\.\d+\.\d+)$/.exec(one)?.[1]).find(Boolean)
    return version ? [{ id: line.slice(0, space), version }] : []
  })
}

async function runningContainers(host: Host): Promise<Map<string, string[]>> {
  const containers = new Map<string, string[]>()
  const listed = await host.run('docker', ['ps', '--quiet', '--no-trunc'])
  const ids = listed.code === 0 ? listed.stdout.split('\n').filter(Boolean) : []
  if (ids.length === 0) return containers
  const inspected = await host.run('docker', ['container', 'inspect', '--format', '{{.Image}} {{.Name}}', ...ids])
  for (const line of inspected.stdout.split('\n').filter(Boolean)) {
    const [image, name] = line.split(' ')
    containers.set(image, [...(containers.get(image) ?? []), `container ${name.replace(/^\//, '')}`])
  }
  return containers
}

async function imagePlaces(host: Host, system: string, advisories: Advisories, now: number): Promise<Place[]> {
  const listed = await host.run('docker', ['image', 'ls', '--no-trunc', '--format', 'json'])
  const images = listed.code === 0 ? parseImages(listed.stdout) : []
  if (images.length === 0) return []
  const inspected = await host.run('docker', ['image', 'inspect', '--format', '{{.Id}} {{json .Config.Env}}', ...images.map((image) => image.id)])
  const containers = await runningContainers(host)
  return imageVersions(inspected.stdout).map(({ id, version }) => {
    const names = images.find((image) => image.id === id)?.names ?? []
    const label = names.join(', ') || `<none> ${id.replace(/^sha256:/, '').slice(0, 12)}`
    return place(system, label, id, { path: id, version, running: containers.get(id) ?? [] }, advisories, now, { advice: 'pull or build the image again, then create its containers again' })
  })
}

// ─── The places ────────────────────────────────────────────────────────────

function place(system: string, label: string, path: string, found: Found, advisories: Advisories, now: number, act: Pick<Place, 'command' | 'advice'>): Place {
  const cached = CACHED.test(path)
  const note = endNote(found.version, advisories.ends, now)
  return {
    system,
    kind: 'runtime',
    label,
    path,
    packages: 0,
    version: `${NODE} ${found.version}`,
    findings: nodeFindings(found.version, advisories.node),
    notes: note ? [note] : [],
    tools: [],
    ...(found.running.length > 0 ? { running: found.running } : {}),
    ...(cached ? { cached } : {}),
    ...act,
  }
}

// A package of a cache, such as the Playwright of NuGet, brings a Node.js that a build copies or a test starts.
const CACHED = /[\\/](?:\.nuget[\\/]packages|\.cache)[\\/]/

const BROUGHT = 'update the tool that brings it'

function linuxAct(found: Found, fixed: string | undefined): Pick<Place, 'command' | 'advice'> {
  if (found.replaced) return { advice: 'the file is replaced already: stop the process and start it again' }
  if (found.path.includes('/.nvm/versions/node/')) return fixed ? { command: `nvm install ${fixed}` } : {}
  return /^\/(?:usr|opt)\//.test(found.path) ? { advice: 'update it the way it was installed' } : { advice: BROUGHT }
}

function windowsAct(path: string, fixed: string | undefined, winget: string | undefined): Pick<Place, 'command' | 'advice'> {
  if (/\\nvm\\v/i.test(path)) return fixed ? { command: `nvm install ${fixed}` } : {}
  if (/^[a-z]:\\program files/i.test(path)) return winget ? { command: `winget upgrade --id ${winget} --exact` } : { advice: 'install the new version from nodejs.org' }
  return { advice: BROUGHT }
}

// The version that ends every finding of a runtime.
function fixedBy(version: string, advisories: Advisories): string | undefined {
  return nodeFindings(version, advisories.node)
    .flatMap((finding) => finding.fixed ?? [])
    .toSorted((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
}

export async function runtimePlaces(host: Host, side: Side, advisories: Advisories, versions: Versions, now: number): Promise<Place[]> {
  const system = side.system.id
  const found = side.windows ? await windowsRuntimes(host) : await linuxRuntimes(host, side.home, versions)
  const vulnerable = found.some((one) => /^[a-z]:\\program files/i.test(one.path) && fixedBy(one.version, advisories))
  const winget = side.windows && vulnerable ? await wingetId(host) : undefined
  return found.map((one) => {
    const fixed = fixedBy(one.version, advisories)
    const label = `${labelOf(side, one.path)}${one.replaced ? ', replaced and still running' : ''}`
    const act = side.windows ? windowsAct(one.path, fixed, winget) : linuxAct(one, fixed)
    // A Node.js without a vulnerability needs nothing, unless a process still runs the one it replaced.
    return place(system, label, one.replaced ? `${one.path}${DELETED}` : one.path, one, advisories, now, fixed || one.replaced ? act : {})
  })
}

export { imagePlaces }
