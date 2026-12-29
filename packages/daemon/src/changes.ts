import type { Git } from './history.js'
import type { Picture } from './pictures.js'
import { RequestError } from './server.js'

// describes a changed file without its patch lines, so the file list stays fast at any diff size
export interface ChangedFile {
  path: string
  // holds the earlier path when the file was renamed
  from?: string
  // holds git's single-letter change code (A, M, D, R, T)
  status: string
  // stays absent for binary files and files whose lines are not counted
  additions?: number
  deletions?: number
  binary: boolean
}

// holds the patch lines of one file, loaded only when opened
export interface FilePatch {
  file: ChangedFile
  patch: string
  // holds the image before and after the change, absent for a file that is no image
  pictures?: Picture[]
}

const COMPARE_OPTIONS = ['--no-color', '--no-ext-diff', '--no-textconv', '--find-renames']
const LIST_OPTIONS = ['--raw', '--numstat', '-z', ...COMPARE_OPTIONS]
const PATCH_OPTIONS = ['--patch', ...COMPARE_OPTIONS]

// reads one --raw entry at the given index and returns the index of its last field
function readRaw(entries: string[], at: number, files: Map<string, ChangedFile>): number {
  const status = entries[at].slice(entries[at].lastIndexOf(' ') + 1)[0]
  if (status === 'R' || status === 'C') {
    const [from, path] = entries.slice(at + 1, at + 3)
    files.set(path, { path, from, status, binary: false })
    return at + 2
  }
  const path = entries[at + 1]
  // preserves conflict status when git lists a conflicted file a second time as changed
  if (files.get(path)?.status !== 'U') files.set(path, { path, status, binary: false })
  return at + 1
}

// reads one --numstat entry at the given index and returns the index of its last field
function readCounts(entries: string[], at: number, files: Map<string, ChangedFile>): number {
  const [additions, deletions, ...rest] = entries[at].split('\t')
  const renamed = deletions !== undefined && rest.join('\t') === ''
  const file = files.get(renamed ? entries[at + 2] : rest.join('\t'))
  if (file && additions === '-') file.binary = true
  else if (file) Object.assign(file, { additions: Number(additions), deletions: Number(deletions) })
  return renamed ? at + 2 : at
}

// parses --raw --numstat -z output, where renamed files emit the old path then the new path
export function parseChangedFiles(text: string): ChangedFile[] {
  const files = new Map<string, ChangedFile>()
  const entries = text.split('\0')
  let index = 0
  while (index < entries.length) {
    const last = entries[index].startsWith(':') ? readRaw(entries, index, files) : readCounts(entries, index, files)
    index = last + 1
  }
  return [...files.values()].filter((file) => file.status !== 'U')
}

// accepts exit code 1 when comparing with --no-index, because git exits with 1 on any difference
async function output(git: Git, args: string[], accepted = 0): Promise<string> {
  const result = await git(args)
  if (result.code < 0 || result.code > accepted) throw new Error((result.stderr || result.stdout).trim().split('\n')[0] || `git ${args[0]} exited with ${result.code}`)
  return result.stdout
}

const missing = (path: string): RequestError => new RequestError(404, `${path} is not among the changes`)

// lists every changed file for a git diff or git show command, optionally filtered to paths
export async function readChangedFiles(git: Git, command: string[], paths: string[] = []): Promise<ChangedFile[]> {
  return parseChangedFiles(await output(git, [...command, ...LIST_OPTIONS, '--', ...paths]))
}

export async function readFilePatch(git: Git, command: string[], path: string, paths: string[] = []): Promise<FilePatch> {
  // matches the requested path against git's own list so it never acts as a pattern
  const file = (await readChangedFiles(git, command, paths)).find((candidate) => candidate.path === path)
  if (!file) throw missing(path)
  // passes both paths for a renamed file, because git detects renames only when both sides are compared
  const names = file.from === undefined ? [path] : [file.from, path]
  return { file, patch: await output(git, ['--literal-pathspecs', ...command, ...PATCH_OPTIONS, '--', ...names]) }
}

// caps line-counting on untracked files so a folder of generated files does not spawn hundreds of git runs
const MAX_COUNTED = 200
// treats nested repositories ending with a slash as folders with no lines
const isFolder = (path: string): boolean => path.endsWith('/')
const added = (path: string): ChangedFile => ({ path, status: 'A', binary: false })

export async function readUntrackedFiles(git: Git, paths: string[]): Promise<ChangedFile[]> {
  const files: ChangedFile[] = []
  for (const [index, path] of paths.entries()) {
    const file = added(path)
    files.push(file)
    if (index >= MAX_COUNTED || isFolder(path)) continue
    const result = await git(['diff', '--no-index', ...LIST_OPTIONS, '--', '/dev/null', path])
    // keeps an unreadable or vanished file in the list without line counts
    if (result.code < 0 || result.code > 1) continue
    const [counted] = parseChangedFiles(result.stdout)
    if (counted) Object.assign(file, counted, { path, status: 'A' })
  }
  return files
}

export async function readUntrackedPatch(git: Git, paths: string[], path: string): Promise<FilePatch> {
  if (!paths.includes(path)) throw missing(path)
  const [file] = await readUntrackedFiles(git, [path])
  return { file, patch: isFolder(path) ? '' : await output(git, ['diff', '--no-index', ...PATCH_OPTIONS, '--', '/dev/null', path], 1) }
}
