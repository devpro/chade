import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DEFAULT_COMMITS, MAX_COMMITS, type Git } from './history.js'
import { compareLists, FILES_TITLE, listOrder, readList, shownPath, type EntryChange, type StoredList, type StoredConfig } from './machine.js'
import { findRepositories, GIT_TIMEOUT_MS, repositoryPath, type Root, type Run } from './repositories.js'
import { RequestError } from './server.js'

// A commit that changed the folder of a machine, which is what chade snapshot makes.
export interface Snapshot {
  hash: string
  author: string
  date: string
  subject: string
}

export interface Machine {
  name: string
  // The folders of the machine, one per system captured: windows, wsl-ubuntu, linux.
  systems: string[]
  // From the newest.
  snapshots: Snapshot[]
  // The machine has older snapshots than those listed.
  more: boolean
}

export interface Store {
  // Absent when the configuration names no store.
  path?: string
  machines: Machine[]
  // The repository holding the store, when the interface lists it, named as its page is.
  repository?: { system: string; path: string }
  // Why the store cannot be read, when it cannot.
  error?: string
}

// A system of a machine as its last snapshot holds it.
export interface SystemView {
  name: string
  lists: StoredList[]
  files: StoredConfig[]
  // What the last snapshot changed since the one before it on the same machine.
  changes: EntryChange[]
}

export interface MachineView {
  name: string
  snapshot?: Snapshot
  // The snapshot compared with, absent for the first one of a machine, which is compared with nothing.
  previous?: Snapshot
  systems: SystemView[]
}

export interface StoredFile {
  path: string
  content: string
  binary: boolean
}

// The tree of a repository with no file, which git accepts as the base of the first snapshot.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

// The store is read from its own folder, the root of a repository or a subfolder of one, so every path git gives or takes starts there.
function gitOf(store: string, run: Run): Git {
  // Reading never waits for a lock, and file names come as they are rather than escaped.
  return (args) => run('git', ['-C', store, '--no-optional-locks', '-c', 'core.quotePath=false', ...args], { timeoutMs: GIT_TIMEOUT_MS })
}

async function output(git: Git, args: string[]): Promise<string> {
  const result = await git(args)
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().split('\n')[0] || `git ${args[0]} exited with ${result.code}`)
  return result.stdout
}

const names = (text: string): string[] => text.split('\0').filter((name) => name !== '')

// The folders of the last commit, as a store holds nothing else at its root than its machines.
async function machineNames(git: Git): Promise<string[]> {
  const tree = await git(['ls-tree', '-d', '--name-only', '-z', 'HEAD'])
  // A repository without a commit has no machine yet.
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

// The repository of the store among those under the repos folders, where its page shows what is left to push.
export async function storeRepository(store: string, roots: Root[], run: Run): Promise<Store['repository']> {
  const top = await gitOf(store, run)(['rev-parse', '--show-toplevel'])
  if (top.code !== 0) return undefined
  // Git gives the long name of each folder, where a root on Windows can hold a short one, RUNNER~1 for runneradmin, so both sides are compared as the system resolves them.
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

// A machine named by a request, found only among the folders git lists, so a request reaches nothing else of the repository.
async function machineGit(store: string, run: Run, machine: string): Promise<Git> {
  const git = gitOf(store, run)
  if (!existsSync(store) || !(await machineNames(git)).includes(machine)) throw new RequestError(404, `${machine} is not a machine of the store`)
  return git
}

// A snapshot named by a request, found only among the commits git lists for the machine.
async function locate(store: string, run: Run, machine: string, commit: string): Promise<Git> {
  const git = await machineGit(store, run, machine)
  // A full hash and nothing else, so the value never reads as an option or a path.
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
  // The path is one git lists for that snapshot, so it names a file of the machine and nothing else.
  if (!files.includes(path)) throw new RequestError(404, `${path} is not a file of that snapshot`)
  const content = await show(git, commit, path)
  // Text holds no NUL, and a page has no use for the bytes of anything else.
  if (content.includes('\0')) return { path, content: '', binary: true }
  return { path, content, binary: false }
}
