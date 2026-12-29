import { join } from 'node:path'
import { readChangedFiles, readFilePatch, readUntrackedFiles, readUntrackedPatch, type ChangedFile, type FilePatch } from './changes.js'
import { readPictures } from './pictures.js'
import { mainRemote, webAddress } from './remote.js'
import { GIT_TIMEOUT_MS, readRepository, readTechnologies, repositoryPath, type Repository, type Root, type Run } from './repositories.js'
import { RequestError } from './server.js'

export interface Commit {
  hash: string
  parents: string[]
  author: string
  date: string
  // holds git decoration names pointing at this commit (HEAD -> main, origin/main, tag: v1.0)
  refs: string[]
  subject: string
}

export interface Branch {
  name: string
  remote: boolean
  // marks the checked-out branch
  head: boolean
  commit: string
  upstream?: string
  ahead?: number
  behind?: number
  // marks an upstream branch deleted on the remote
  gone?: boolean
}

export interface Tag {
  name: string
  // points to the target commit, dereferencing annotated tag objects
  commit: string
}

export interface FileChange {
  path: string
  // holds the earlier path of a renamed file
  from?: string
  // holds git status letters for index and working tree (M, A, D, R, U, ? untracked, space unchanged)
  staged: string
  unstaged: string
}

export interface Detail {
  repository: Repository
  branches: Branch[]
  // orders tags newest first
  tags: Tag[]
  commits: Commit[]
  // indicates older commits exist beyond those listed
  more: boolean
  changes: FileChange[]
  // holds the checked-out commit for amend, absent before the first commit
  last?: LastCommit
  // holds the remote web URL, absent for folder remotes or unknown hosts
  web?: string
}

export interface LastCommit {
  message: string
  // marks commits already on a remote branch so the interface refuses to amend them
  pushed: boolean
}

export interface Diff {
  commit?: { hash: string; author: string; email: string; date: string; message: string }
  files: ChangedFile[]
}

export const DEFAULT_COMMITS = 300
export const MAX_COMMITS = 5000

export type Git = (args: string[], encoding?: BufferEncoding) => Promise<{ code: number; stdout: string; stderr: string }>

function gitOf(root: Root, relative: string[], run: Run): Git {
  // disables optional locks and path quoting so reads never contend with git and return raw file names
  return (args, encoding) => run(root.git, ['-C', repositoryPath(root, relative), '--no-optional-locks', '-c', 'core.quotePath=false', ...args], { cwd: root.cwd, encoding, timeoutMs: GIT_TIMEOUT_MS })
}

// lists local and remote branches in the format parseBranches expects
export const BRANCHES = ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)', 'refs/heads', 'refs/remotes']

// lists tags newest first with the dereferenced commit for annotated tags
export const TAGS = ['for-each-ref', '--sort=-creatordate', '--format=%(refname)%00%(objectname)%00%(*objectname)', 'refs/tags']

// counts commits unique to a local branch across all other branches, remotes and tags,
// relying on git branch names containing no --exclude wildcard characters
export const aloneIn = (name: string): string[] => ['rev-list', '--count', `refs/heads/${name}`, '--not', `--exclude=${name}`, '--branches', '--remotes', '--tags']

export function parseBranches(text: string): Branch[] {
  const branches: Branch[] = []
  for (const line of text.split('\n')) {
    const [ref, commit, upstream, track, head] = line.split('\0')
    if (!commit) continue
    const remote = ref.startsWith('refs/remotes/')
    const name = ref.replace(/^refs\/(heads|remotes)\//, '')
    // skips remote HEAD pointers because they are symbolic aliases, not branches
    if (remote && name.endsWith('/HEAD')) continue
    const branch: Branch = { name, remote, head: head === '*', commit }
    if (upstream) {
      branch.upstream = upstream
      if (track === 'gone') branch.gone = true
      else {
        branch.ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0)
        branch.behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0)
      }
    }
    branches.push(branch)
  }
  return branches
}

export function parseTags(text: string): Tag[] {
  const tags: Tag[] = []
  for (const line of text.split('\n')) {
    const [ref, object, peeled] = line.split('\0')
    if (!object) continue
    tags.push({ name: ref.replace(/^refs\/tags\//, ''), commit: peeled || object })
  }
  return tags
}

// builds rev-list args for all branches, tags and HEAD while excluding stash commits,
// omitting commits reachable only from hidden branches (branch names hold no --exclude wildcards)
export function historyArgs(count: number, hidden: Branch[]): string[] {
  const exclude = (remote: boolean) => hidden.filter((branch) => branch.remote === remote).map((branch) => `--exclude=${branch.name}`)
  return ['log', ...exclude(false), '--branches', ...exclude(true), '--remotes', '--tags', 'HEAD', '--date-order', `--max-count=${count}`, '--format=%H%x00%P%x00%an%x00%cI%x00%D%x00%s']
}

export function parseCommits(text: string): Commit[] {
  const commits: Commit[] = []
  for (const line of text.split('\n')) {
    const [hash, parents, author, date, refs, ...subject] = line.split('\0')
    if (!hash || date === undefined) continue
    commits.push({
      hash,
      parents: parents ? parents.split(' ') : [],
      author,
      date,
      refs: refs ? refs.split(', ') : [],
      // rejoins trailing segments in case a commit subject contains a NUL byte
      subject: subject.join('\0'),
    })
  }
  return commits
}

// parses git status --porcelain=v1 -z output, where renamed files are followed by their earlier path
export function parseChanges(text: string): FileChange[] {
  const changes: FileChange[] = []
  const entries = text.split('\0')
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry.length < 4) continue
    const [staged, unstaged] = entry
    const change: FileChange = { path: entry.slice(3), staged: staged === '?' ? ' ' : staged, unstaged }
    if (staged === 'R' || staged === 'C' || unstaged === 'R' || unstaged === 'C') change.from = entries[++index]
    changes.push(change)
  }
  return changes
}

export async function repositoryDetail(root: Root, relative: string[], run: Run, limit = DEFAULT_COMMITS, hide: string[] = []): Promise<Detail> {
  const git = gitOf(root, relative, run)
  const repository = await readRepository(root, relative, run)
  if (repository.error !== undefined) return { repository, branches: [], tags: [], commits: [], more: false, changes: [] }
  const count = Math.min(Math.max(1, Math.floor(limit) || DEFAULT_COMMITS), MAX_COMMITS)
  const none = Promise.resolve({ code: 0, stdout: '', stderr: '' })
  const check = (result: Awaited<ReturnType<Git>>): void => {
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().split('\n')[0] || `${root.git} exited with ${result.code}`)
  }
  const refs = await git(BRANCHES)
  check(refs)
  const branches = parseBranches(refs.stdout)
  // filters hidden names against git's own branch list so request values never act as options or patterns
  const hidden = branches.filter((branch) => hide.includes(branch.name))
  const [tags, log, status, message, unpushed] = await Promise.all([
    git(TAGS),
    repository.head ? git(historyArgs(count + 1, hidden)) : none,
    git(['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    repository.head ? git(['log', '-1', '--format=%B', 'HEAD']) : none,
    repository.head ? git(UNPUSHED) : none,
  ])
  for (const result of [tags, log, status, message, unpushed]) check(result)
  const commits = parseCommits(log.stdout)
  const detail: Detail = { repository, branches, tags: parseTags(tags.stdout), commits: commits.slice(0, count), more: commits.length > count, changes: parseChanges(status.stdout) }
  if (repository.head) detail.last = { message: message.stdout.trim(), pushed: unpushed.stdout.trim() === '' }
  repository.technologies = await readTechnologies(root, relative, run, repository.head)
  const web = await readWeb(git, repository.branch)
  if (web) detail.web = web
  return detail
}

// resolves the web URL for the tracked remote (at its branch), origin, or the only remote
async function readWeb(git: Git, branch: string | undefined): Promise<string | undefined> {
  // queries for-each-ref directly because branch names hold no wildcard characters
  const [tracked, remotes] = await Promise.all([
    branch ? git(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream:track)', `refs/heads/${branch}`]) : undefined,
    git(['remote']),
  ])
  const [remote, ref, track] = (tracked?.code === 0 ? tracked.stdout.trim() : '').split('\0')
  const names = remotes.code === 0 ? remotes.stdout.split('\n').filter(Boolean) : []
  const name = mainRemote(names, remote)
  if (!name) return undefined
  // reads the configured URL verbatim, because insteadOf rewrites transport addresses rather than web pages
  const url = await git(['config', '--get', `remote.${name}.url`])
  if (url.code !== 0) return undefined
  // omits the branch segment for unpushed branches or branches whose upstream is gone
  const pushed = name === remote && ref?.startsWith('refs/heads/') && track !== '[gone]'
  return webAddress(url.stdout.trim(), pushed ? ref.slice('refs/heads/'.length) : undefined)
}

// counts commits that deleting a local branch would lose, for the confirmation prompt
export async function branchLoss(root: Root, relative: string[], run: Run, name: string): Promise<{ lost: number }> {
  const git = gitOf(root, relative, run)
  const refs = await git(BRANCHES)
  // validates the branch name against git's own list so it never acts as an option or another ref
  if (refs.code !== 0 || !parseBranches(refs.stdout).some((branch) => !branch.remote && branch.name === name)) {
    throw new RequestError(400, `${name} is not a local branch of the repository`)
  }
  const count = await git(aloneIn(name))
  if (count.code !== 0) throw new Error((count.stderr || count.stdout).trim().split('\n')[0])
  return { lost: Number(count.stdout.trim()) }
}

// outputs HEAD when no remote branch holds it yet, and nothing once pushed
export const UNPUSHED = ['rev-list', '--max-count=1', 'HEAD', '--not', '--remotes']

// lists paths git does not track yet
async function untrackedPaths(git: Git): Promise<string[]> {
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (status.code !== 0) throw new Error((status.stderr || status.stdout).trim().split('\n')[0])
  return parseChanges(status.stdout)
    .filter((file) => file.unstaged === '?')
    .map((file) => file.path)
}

// reads commit metadata and full message for a commit hash
export async function readCommit(git: Git, hash: string): Promise<NonNullable<Diff['commit']>> {
  const show = await git(['show', '--no-patch', '--format=%H%x00%an%x00%ae%x00%aI%x00%B', hash])
  if (show.code !== 0) throw new Error((show.stderr || show.stdout).trim().split('\n')[0])
  const [full, author, email, date, ...message] = show.stdout.split('\0')
  return { hash: full, author, email, date, message: message.join('\0').trim() }
}

// builds diff args for a commit against its first parent, staged changes, or unstaged changes
function comparison(target: string): string[] {
  if (target === 'staged') return ['diff', '--cached']
  if (target === 'unstaged') return ['diff']
  // requires a 40-hex commit hash so the target never acts as an option or path
  if (!/^[0-9a-f]{40}$/.test(target)) throw new Error('the target of a diff is staged, unstaged, untracked or the full hash of a commit')
  return ['show', '--format=', '--diff-merges=first-parent', target]
}

// lists changed files for a commit, staged changes, unstaged changes or untracked files
export async function repositoryDiff(root: Root, relative: string[], run: Run, target: string): Promise<Diff> {
  const git = gitOf(root, relative, run)
  if (target === 'untracked') return { files: await readUntrackedFiles(git, await untrackedPaths(git)) }
  const command = comparison(target)
  if (command[0] === 'diff') return { files: await readChangedFiles(git, command) }
  const [commit, files] = await Promise.all([readCommit(git, target), readChangedFiles(git, command)])
  return { commit, files }
}

// reads the patch for one changed file in a commit or working tree group, with its image when it is one
export async function repositoryFilePatch(root: Root, relative: string[], run: Run, target: string, path: string): Promise<FilePatch> {
  const git = gitOf(root, relative, run)
  const answer = target === 'untracked' ? await readUntrackedPatch(git, await untrackedPaths(git), path) : await readFilePatch(git, comparison(target), path)
  const pictures = await readPictures(git, join(root.folder, ...relative), target, answer.file)
  return pictures.length > 0 ? { ...answer, pictures } : answer
}
