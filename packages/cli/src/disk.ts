import { createReadStream, existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { diskNotes, trimTrailing, type Disk, type DiskEntry, type DiskMeasure } from '@chade/daemon'
import { NOT_FOUND } from './exec.js'
import { diskUsage, formatBytes } from './report.js'
import { isNativeWindows, type Host, type System } from './system.js'

export type { Disk, DiskEntry, DiskMeasure }

type Separator = DiskMeasure['separator']

const MIB = 1_048_576

// keeps a folder of thousands of entries readable, as a list longer than this is read by none
const MAX_ENTRIES = 50

// gives du and robocopy the time a disk that the cache does not hold yet takes, which is minutes and not hours
const TIMEOUT_MS = 30 * 60_000

// The last measure of the whole disk, saved beside the configuration, which the interface shows at once.
export function diskFile(configFile: string): string {
  return join(dirname(configFile), 'disk.json')
}

export async function readDisk(file: string): Promise<Disk | undefined> {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as Partial<Disk>
    // A measure of an earlier version, with one system and no list, is measured again.
    return Array.isArray(saved.measures) ? (saved as Disk) : undefined
  } catch {
    return undefined
  }
}

// ── Parsing ────────────────────────────────────────────────────────────────

// reads records that a NUL ends, as a name of file may hold any other character, a new line included
function records(output: string): [string, string][] {
  return output
    .split('\0')
    .filter((record) => record.includes('\t'))
    .map((record) => [record.slice(0, record.indexOf('\t')), record.slice(record.indexOf('\t') + 1)])
}

export function parseDu(output: string): Map<string, number> {
  return new Map(records(output).map(([size, path]) => [path, Number(size)]))
}

export function parseFound(output: string): [string, number][] {
  return records(output).map(([blocks, path]) => [path, Number(blocks) * 512])
}

// reads the messages of du in English, as it is run with LC_ALL=C, and keeps only the folders it could not open
export function parseUnreadable(stderr: string): string[] {
  const unreadable: string[] = []
  for (const line of stderr.split('\n')) {
    const match = /^du: cannot (?:read|open) directory '(.*)': /.exec(line)
    if (match) unreadable.push(match[1])
  }
  return unreadable
}

// reads a line of robocopy: a file with its size, or a folder refused, whose message is in the language of Windows while its code is not
// Splits the line on its tabs rather than matching it, as a pattern that backtracks would slow down on the million lines of a drive.
export function parseRobocopyLine(line: string): { file: [string, number] } | { unreadable: string } | undefined {
  if (line.startsWith('\t')) {
    const fields = line.split('\t')
    const path = fields.at(-1) ?? ''
    const size = (fields.at(-2) ?? '').trim()
    return /^\d+$/.test(size) && /^[A-Za-z]:\\/.test(path) ? { file: [path, Number(size)] } : undefined
  }
  const code = line.indexOf('ERROR 5 (0x00000005)')
  if (code < 0) return undefined
  const drive = line.slice(code).search(/ [A-Za-z]:\\/)
  if (drive < 0) return undefined
  const path = line.slice(code + drive + 1)
  return { unreadable: path.length > 3 ? trimTrailing(path, '\\') : path }
}

// ── Tree ───────────────────────────────────────────────────────────────────

// lists the folders and files of a disk of 1 TB down to some 500 MB, and those of a small folder down to 1 MiB
export function thresholdOf(total: number): number {
  return Math.max(MIB, Math.round(total / 2000))
}

// gives the folder above a path, the root being above the paths just below it whether its name ends with the separator or not
function parentOf(path: string, root: string, separator: Separator): string {
  const parent = path.slice(0, path.lastIndexOf(separator))
  return parent.length < root.length ? root : parent
}

function joined(folder: string, name: string, separator: Separator): string {
  return folder.endsWith(separator) ? `${folder}${name}` : `${folder}${separator}${name}`
}

// adds the size of a file to each folder above it, up to the folder measured, as robocopy gives no size of a folder
export function addFile(folders: Map<string, number>, root: string, separator: Separator, path: string, bytes: number): void {
  const add = (folder: string): void => {
    folders.set(folder, (folders.get(folder) ?? 0) + bytes)
  }
  add(root)
  let from = root.endsWith(separator) ? root.length : root.length + 1
  for (let next = path.indexOf(separator, from); next >= 0; next = path.indexOf(separator, from)) {
    add(path.slice(0, next))
    from = next + 1
  }
}

// Builds the tree of what is at least the threshold, so that it stops by itself at the level where nothing large is left.
export function diskTree(root: string, separator: Separator, folders: Map<string, number>, files: [string, number][], unreadable: string[], threshold: number): DiskEntry {
  const closed = new Set(unreadable)
  const prefix = root.endsWith(separator) ? root : `${root}${separator}`
  const under = (path: string): boolean => path !== root && path.startsWith(prefix)
  const children = new Map<string, DiskEntry[]>()
  const add = (path: string, entry: DiskEntry): void => {
    const parent = parentOf(path, root, separator)
    const listed = children.get(parent)
    if (listed) listed.push(entry)
    else children.set(parent, [entry])
  }
  const nameOf = (path: string): string => path.slice(path.lastIndexOf(separator) + 1)
  for (const [path, bytes] of folders) if (under(path) && !closed.has(path) && bytes >= threshold) add(path, { name: nameOf(path), kind: 'folder', bytes })
  // A folder that could not be read is listed whatever its size, as its size says nothing of its content.
  for (const path of closed) if (under(path)) add(path, { name: nameOf(path), kind: 'folder', bytes: folders.get(path) ?? 0, unreadable: true })
  for (const [path, bytes] of files) if (bytes >= threshold) add(path, { name: nameOf(path), kind: 'file', bytes })
  const build = (path: string, entry: DiskEntry): DiskEntry => {
    const listed = children.get(path)
    if (entry.kind === 'file' || entry.unreadable || !listed) return entry
    const sized = listed.filter((child) => !child.unreadable).sort((a, b) => b.bytes - a.bytes).slice(0, MAX_ENTRIES)
    const refused = listed.filter((child) => child.unreadable).sort((a, b) => a.name.localeCompare(b.name))
    return { ...entry, entries: [...sized, ...refused].map((child) => build(joined(path, child.name, separator), child)) }
  }
  return build(root, { name: root, kind: 'folder', bytes: folders.get(root) ?? 0 })
}

// ── Measure ────────────────────────────────────────────────────────────────

// Measures a folder of Linux with du and find, which read a disk ten times faster than Node.js does.
// -x keeps both on the file system of the folder, out of /proc, /mnt/c and the other mounts.
async function measureLinux(host: Host, system: System, folder: string): Promise<DiskMeasure> {
  const root = folder.length > 1 ? trimTrailing(folder, '/') : folder
  const options = { env: { LC_ALL: 'C' }, timeoutMs: TIMEOUT_MS }
  const du = await host.run('du', ['-x', '-B1', '-0', root], options)
  if (du.code === NOT_FOUND) throw new Error('du is not installed, and chade disk measures Linux with it')
  const folders = parseDu(du.stdout)
  const total = folders.get(root)
  if (total === undefined) throw new Error(`du could not measure ${root}: ${du.stderr.trim()}`)
  const threshold = thresholdOf(total)
  // gives find a size in KiB, rounded down so that a file of the threshold exactly is not missed
  const found = await host.run('find', [root, '-xdev', '-type', 'f', '-size', `+${Math.floor(threshold / 1024) - 1}k`, '-printf', String.raw`%b\t%p\0`], options)
  const unreadable = parseUnreadable(du.stderr)
  const tree = diskTree(root, '/', folders, parseFound(found.stdout), unreadable, threshold)
  return { system: system.id, separator: '/', usage: await diskUsage(root), threshold, tree, unreadable }
}

// Measures a folder of Windows with robocopy, which lists the files with their sizes without copying them, faster than Node.js on Windows.
// Its list goes to a log file, as the same list through the output of a program of Windows started from WSL takes four times as long.
// /XJ keeps it out of the junctions, which lead to folders that the measure reaches anyway.
async function measureWindows(host: Host, system: System, folder: string): Promise<DiskMeasure> {
  const windows = host.windows
  if (!windows) throw new Error('Windows cannot be reached from this system')
  const root = /^[A-Za-z]:\\?$/.test(folder) ? `${folder.slice(0, 2)}\\` : trimTrailing(folder, '\\')
  // checks the folder first, as robocopy says only where its log is when it cannot list one
  if (!existsSync(await windows.linuxPath(root))) throw new Error(`${root} is not a folder of Windows`)
  const temp = await windows.env('TEMP')
  if (!temp) throw new Error('Windows gives no TEMP folder for the list of robocopy')
  const log = String.raw`${temp}\chade-disk-${process.pid}.log`
  const file = await windows.linuxPath(log)
  try {
    const args = [root, 'NUL', '/L', '/E', '/FP', '/BYTES', '/NDL', '/NJH', '/NJS', '/NC', '/XJ', '/R:0', '/W:0', `/UNILOG:${log}`]
    const result = await host.run('robocopy.exe', args, { cwd: windows.cwd(), timeoutMs: TIMEOUT_MS })
    if (result.code === NOT_FOUND) throw new Error('robocopy is not found, and chade disk measures Windows with it')
    // robocopy gives 16 when it could not run at all, and a lower code for each kind of file it listed.
    if (result.code >= 16) throw new Error(`robocopy could not list ${root}: ${result.stdout.trim()}`)
    const folders = new Map<string, number>()
    const large: [string, number][] = []
    const unreadable: string[] = []
    const lines = createInterface({ input: createReadStream(file, { encoding: 'utf16le' }), crlfDelay: Infinity })
    for await (const line of lines) {
      const read = parseRobocopyLine(line.replace(/^﻿/, ''))
      if (!read) continue
      if ('unreadable' in read) {
        unreadable.push(read.unreadable)
        continue
      }
      const [path, bytes] = read.file
      addFile(folders, root, '\\', path, bytes)
      if (bytes >= MIB) large.push(read.file)
    }
    const threshold = thresholdOf(folders.get(root) ?? 0)
    const tree = diskTree(root, '\\', folders, large, unreadable, threshold)
    const usage = await diskUsage(isNativeWindows(host) ? root : await windows.linuxPath(root.slice(0, 3)))
    return { system: system.id, separator: '\\', usage, threshold, tree, unreadable, fileSizes: true }
  } finally {
    await rm(file, { force: true })
  }
}

function windowsPath(folder: string): boolean {
  return /^[A-Za-z]:(\\|$)/.test(folder)
}

// Measures a folder alone, with the tool of the system it belongs to.
export async function measureFolder(host: Host, folder: string): Promise<DiskMeasure> {
  const kind = windowsPath(folder) ? 'windows' : 'linux'
  const system = host.systems.find((one) => one.kind === kind)
  if (!system) throw new Error(`${folder} is not a folder of a system of this machine`)
  return kind === 'windows' ? measureWindows(host, system, folder) : measureLinux(host, system, folder)
}

// Measures the whole disk of each system, / on Linux and the drive of Windows, each apart, so that one that fails leaves the others.
export async function measureDisk(host: Host): Promise<Disk> {
  const measures: DiskMeasure[] = []
  const failures: { system: string; error: string }[] = []
  for (const system of host.systems) {
    try {
      const drive = system.kind === 'windows' ? ((await host.windows?.env('SystemDrive')) ?? 'C:') : '/'
      measures.push(system.kind === 'windows' ? await measureWindows(host, system, drive) : await measureLinux(host, system, drive))
    } catch (error) {
      failures.push({ system: system.id, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { machine: host.machine, date: new Date().toISOString(), measures, ...(failures.length > 0 ? { failures } : {}) }
}

// ── Rendering ──────────────────────────────────────────────────────────────

function share(part: number): string {
  return part < 0.01 ? '<1%' : `${Math.round(part * 100)}%`
}

function measureLines(measure: DiskMeasure, depth: number): string[] {
  const lines: string[] = []
  const { usage, separator } = measure
  if (usage) lines.push(`${formatBytes(usage.used)} used of ${formatBytes(usage.size)}, ${formatBytes(usage.available)} free`)
  lines.push(...diskNotes(measure, formatBytes), '')
  const walk = (entry: DiskEntry, parent: number, level: number): void => {
    const name = entry.kind === 'folder' && level > 0 ? `${entry.name}${separator}` : entry.name
    const indent = '  '.repeat(level)
    if (entry.unreadable) lines.push(`${' '.repeat(16)}${indent}${name}, not readable`)
    else lines.push(`${formatBytes(entry.bytes).padStart(8)}  ${share(entry.bytes / parent).padStart(4)}  ${indent}${name}`)
    if (level < depth) for (const child of entry.entries ?? []) walk(child, entry.bytes || 1, level + 1)
  }
  walk(measure.tree, measure.tree.bytes || 1, 0)
  return lines
}

export function renderDisk(disk: Disk, depth: number): string {
  const lines = [`${disk.machine}, ${disk.date.slice(0, 16).replace('T', ' ')} UTC`]
  for (const measure of disk.measures) lines.push('', `=== ${measure.system} ===`, ...measureLines(measure, depth))
  for (const failure of disk.failures ?? []) lines.push('', `=== ${failure.system} ===`, `Not measured: ${failure.error}`)
  return lines.join('\n')
}
