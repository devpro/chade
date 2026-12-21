import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DEFAULT_COMMITS, MAX_COMMITS, type Git } from './history.js'
import { compareLists, FILES_TITLE, listOrder, readList, shownPath, type EntryChange, type StoredList, type StoredConfig } from './machine.js'
import { findRepositories, GIT_TIMEOUT_MS, repositoryPath, type Root, type Run } from './repositories.js'
import { RequestError } from './server.js'

// represents one snapshot commit touching a machine folder
export interface Snapshot {
  hash: string
  author: string
  date: string
  subject: string
}

export interface Machine {
  name: string
  // lists captured system folders for the machine (windows, wsl-ubuntu, linux)
  systems: string[]
  // orders snapshots newest first
  snapshots: Snapshot[]
  // indicates older snapshots exist beyond those listed
  more: boolean
}

export interface Store {
  // stays absent when no store is configured
  path?: string
  machines: Machine[]
  // links to the store repository page when the store lives under a configured repos root
  repository?: { system: string; path: string }
  // explains why the store could not be read
  error?: string
}

// holds one system as captured in its latest snapshot
export interface SystemView {
  name: string
  lists: StoredList[]
  files: StoredConfig[]
  // lists entry-level changes between the latest snapshot and the one before it
  changes: EntryChange[]
}

export interface MachineView {
  name: string
  snapshot?: Snapshot
  // holds the snapshot compared against, absent for a machine's first snapshot
  previous?: Snapshot
  systems: SystemView[]
}

export interface StoredFile {
  path: string
  content: string
  binary: boolean
}

// provides git's canonical empty tree hash as the diff base for a machine's first snapshot
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

// runs git inside the store folder so paths are always relative to it, whether root or subfolder
function gitOf(store: string, run: Run): Git {
  // disables optional locks and path quoting so reads never contend with git and return raw file names
  return (args) => run('git', ['-C', store, '--no-optional-locks', '-c', 'core.quotePath=false', ...args], { timeoutMs: GIT_TIMEOUT_MS })
}

async function output(git: Git, args: string[]): Promise<string> {
  const result = await git(args)
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().split('\n')[0] || `git ${args[0]} exited with ${result.code}`)
  return result.stdout
}

const names = (text: string): string[] => text.split('\0').filter((name) => name !== '')

// lists top-level folders of HEAD, where each folder is one machine in the store
async function machineNames(git: Git): Promise<string[]> {
  const tree = await git(['ls-tree', '-d', '--name-only', '-z', 'HEAD'])
  // returns empty when the repository has no commit yet
  return tree.code === 0 ? names(tree.stdout) : []
}

export function parseSnapshots(text: string): Snapshot[] {
  const snapshots: Snapshot[] = []
  for (const line of text.split('\n')) {
    const [hash, author, date, ...subject] = line.split('\0')
    if (!hash || date === undefined) continue
    snapshots.push({ hash, author, date, subject: subject.join('\0') })
  }
  return snapshots
}

export async function readStore(store: string, run: Run, limit = DEFAULT_COMMITS): Promise<Store> {
  if (!existsSync(store)) return { path: store, machines: [], error: `the store ${store} does not exist, chade config set store ${store} creates it` }
  const git = gitOf(store, run)
  if ((await git(['rev-parse', '--is-inside-work-tree'])).code !== 0) {
    return { path: store, machines: [], error: `the store ${store} is not a folder of a git repository, chade config set store ${store} creates it` }
  }
  const count = Math.min(Math.max(1, Math.floor(limit) || DEFAULT_COMMITS), MAX_COMMITS)
  const machines: Machine[] = []
  for (const name of await machineNames(git)) {
    const [systems, log] = await Promise.all([
      output(git, ['ls-tree', '-d', '--name-only', '-z', 'HEAD', '--', `${name}/`]),
      output(git, ['log', `--max-count=${count + 1}`, '--format=%H%x00%an%x00%cI%x00%s', 'HEAD', '--', name]),
    ])
    const snapshots = parseSnapshots(log)
    machines.push({
      name,
      systems: names(systems).map((path) => path.slice(name.length + 1)),
      snapshots: snapshots.slice(0, count),
      more: snapshots.length > count,
    })
  }
  return { path: store, machines }
}

// finds the store repository among configured roots so the Store page can link to its history
export async function storeRepository(store: string, roots: Root[], run: Run): Promise<Store['repository']> {
  const top = await gitOf(store, run)(['rev-parse', '--show-toplevel'])
  if (top.code !== 0) return undefined
  // resolves symlinks and Windows 8.3 short paths (such as RUNNER~1) before comparing git and root paths
  const real = (path: string) => realpath(path).catch(() => resolve(path))
  const folder = await real(top.stdout.trim())
  for (const root of roots) {
    if (!existsSync(root.folder)) continue
    for (const relative of await findRepositories(root.folder)) {
      if ((await real(join(root.folder, ...relative))) === folder) return { system: root.system, path: repositoryPath(root, relative) }
    }
  }
  return undefined
}

// validates a requested machine against git's top-level folders so requests never escape the store
async function machineGit(store: string, run: Run, machine: string): Promise<Git> {
  const git = gitOf(store, run)
  if (!existsSync(store) || !(await machineNames(git)).includes(machine)) throw new RequestError(404, `${machine} is not a machine of the store`)
  return git
}

// validates a requested snapshot against git's commit list for the machine
async function locate(store: string, run: Run, machine: string, commit: string): Promise<Git> {
  const git = await machineGit(store, run, machine)
  // requires a 40-hex commit hash so the value never acts as an option or path
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new RequestError(400, 'a snapshot is named by the full hash of its commit')
  const snapshots = await output(git, ['rev-list', 'HEAD', '--', machine])
  if (!snapshots.split('\n').includes(commit)) throw new RequestError(404, `${commit} is not a snapshot of ${machine}`)
  return git
}

// reads a file of a commit, with a path from the store
const show = (git: Git, commit: string, path: string): Promise<string> => output(git, ['show', `${commit}:./${path}`])

const KINDS: Record<string, EntryChange['kind']> = { A: 'added', D: 'removed' }

// reads the output of --name-status -z, a letter then a path
function parseNameStatus(text: string): { status: string; path: string }[] {
  const parts = names(text)
  const changed: { status: string; path: string }[] = []
  for (let index = 0; index + 1 < parts.length; index += 2) changed.push({ status: parts[index][0], path: parts[index + 1] })
  return changed
}

// compares the lists by entry and names the files as on their system, so a change reads as what it is
async function changesOf(git: Git, system: string, changed: { status: string; path: string }[], last: string, previous: string | undefined): Promise<EntryChange[]> {
  const lists: { path: string; title: string; changes: EntryChange[] }[] = []
  const files: EntryChange[] = []
  for (const { status, path } of changed.filter((one) => one.path.startsWith(`${system}/`))) {
    const relative = path.slice(system.length + 1)
    const kind = KINDS[status] ?? 'updated'
    if (relative.startsWith('files/')) {
      files.push({ kind, where: FILES_TITLE, name: shownPath(relative), ...(kind === 'removed' ? {} : { path }) })
      continue
    }
    const list = readList(relative, '')
    if (!list) continue
    const before = previous && kind !== 'added' ? readList(relative, await show(git, previous, path)) : undefined
    const after = kind === 'removed' ? undefined : readList(relative, await show(git, last, path))
    lists.push({ path: relative, title: list.title, changes: compareLists(before, after) })
  }
  return [...lists.toSorted(listOrder).flatMap((list) => list.changes), ...files]
}

// reads what the last snapshot of a machine holds, each list read as what it is, and what that snapshot changed
export async function readMachine(store: string, run: Run, machine: string): Promise<MachineView> {
  const git = await machineGit(store, run, machine)
  const [snapshot, previous] = parseSnapshots(await output(git, ['log', '--max-count=2', '--format=%H%x00%an%x00%cI%x00%s', 'HEAD', '--', machine]))
  if (!snapshot) return { name: machine, systems: [] }
  const [systems, tree, compared] = await Promise.all([
    output(git, ['ls-tree', '-d', '--name-only', '-z', snapshot.hash, '--', `${machine}/`]),
    output(git, ['ls-tree', '-r', '--name-only', '-z', snapshot.hash, '--', `${machine}/`]),
    output(git, ['diff', '--relative', '--name-status', '--no-renames', '-z', previous?.hash ?? EMPTY_TREE, snapshot.hash, '--', machine]),
  ])
  const changed = parseNameStatus(compared)
  const views = await Promise.all(
    names(systems).map(async (folder): Promise<SystemView> => {
      const paths = names(tree).filter((path) => path.startsWith(`${folder}/`))
      const relative = (path: string) => path.slice(folder.length + 1)
      const listed = paths.filter((path) => readList(relative(path), '') !== undefined)
      const lists = await Promise.all(listed.map(async (path) => ({ ...(readList(relative(path), await show(git, snapshot.hash, path)) as StoredList), path })))
      const files = paths
        .filter((path) => relative(path).startsWith('files/'))
        .map((path) => ({ path, shown: shownPath(relative(path)) }))
        .sort((a, b) => a.shown.localeCompare(b.shown))
      return {
        name: folder.slice(machine.length + 1),
        lists: lists.toSorted((a, b) => listOrder({ path: relative(a.path), title: a.title }, { path: relative(b.path), title: b.title })),
        files,
        changes: await changesOf(git, folder, changed, snapshot.hash, previous?.hash),
      }
    }),
  )
  return { name: machine, snapshot, ...(previous ? { previous } : {}), systems: views }
}

export async function readSnapshotFile(store: string, run: Run, machine: string, commit: string, path: string): Promise<StoredFile> {
  const git = await locate(store, run, machine, commit)
  const files = names(await output(git, ['ls-tree', '-r', '--name-only', '-z', commit, '--', `${machine}/`]))
  // validates the path against git's snapshot file list so requests read only files of this machine
  if (!files.includes(path)) throw new RequestError(404, `${path} is not a file of that snapshot`)
  const content = await show(git, commit, path)
  // treats any NUL-containing file as binary because the page renders text only
  if (content.includes('\0')) return { path, content: '', binary: true }
  return { path, content, binary: false }
}
