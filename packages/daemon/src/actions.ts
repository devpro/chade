import { aloneIn, BRANCHES, parseBranches, parseChanges, UNPUSHED, type Branch } from './history.js'
import { profilesDiffer, toolProposal, type Inventory, type Provisioning } from './inventory.js'
import { GIT_TIMEOUT_MS, parseStatus, repositoryPath, type Root, type Run } from './repositories.js'
import { RequestError } from './server.js'

// lists the only repository changes that the interface can request from chade
export const ACTIONS = ['fetch', 'pull', 'push', 'checkout', 'branch', 'stage', 'unstage', 'commit', 'amend', 'delete'] as const

export interface ActionRequest {
  action: string
  // names the target branch: local or remote for checkout, new name for branch, non-HEAD local for delete, or optional non-HEAD local for pull
  branch?: string
  // confirms deleting a branch when commits held by no other branch or tag will be lost
  force?: boolean
  // names the starting commit for branch creation, defaulting to HEAD
  from?: string
  // selects changed files to stage or unstage, defaulting to all of them
  files?: string[]
  // sets the message for commit or amend
  message?: string
}

// allows extra time for fetch, pull and push, because they wait on a remote while other commands touch only the disk
export const NETWORK_TIMEOUT_MS = 120_000
const MAX_OUTPUT = 4000

// trims git output for display unless raw is set, because parsers rely on leading spaces
type Git = (args: string[], timeoutMs?: number, raw?: boolean) => Promise<string>

function gitOf(root: Root, relative: string[], run: Run): Git {
  return async (args, timeoutMs = GIT_TIMEOUT_MS, raw = false) => {
    const result = await run(root.git, ['-C', repositoryPath(root, relative), ...args], { cwd: root.cwd, timeoutMs })
    const output = [result.stdout, result.stderr]
      .map((text) => text.trim())
      .filter(Boolean)
      .join('\n')
      .slice(-MAX_OUTPUT)
    // returns git's output verbatim, because it explains failures such as a hook refusing a push
    if (result.code !== 0) throw new RequestError(409, output || `${root.git} ${args[0]} exited with ${result.code}`)
    return raw ? result.stdout : output
  }
}

function invalid(message: string): never {
  throw new RequestError(400, message)
}

type Action = (typeof ACTIONS)[number]

interface Context {
  git: Git
  // returns untrimmed git output for parsers
  read: (args: string[]) => Promise<string>
  request: ActionRequest
}

// resolves a requested local branch against the branches git lists
async function localBranch(read: Context['read'], name: string | undefined): Promise<Branch> {
  const target = parseBranches(await read(BRANCHES)).find((branch) => !branch.remote && branch.name === name)
  if (!target) invalid(`${name} is not a local branch of the repository`)
  return target
}

// moves a branch that is not checked out to its upstream, touching neither the index nor the working tree
async function pullOther({ git, read }: Context, target: Branch): Promise<string> {
  const [remote, ref] = (await read(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${target.name}`])).trim().split('\0')
  if (!remote || !ref) invalid(`${target.name} tracks no branch, so there is nothing to pull`)
  try {
    // fetches into the branch ref directly, which only fast-forwards and refuses when the branch has its own commits
    return await git(['fetch', remote, `${ref}:refs/heads/${target.name}`], NETWORK_TIMEOUT_MS)
  } catch (error) {
    if (!(error instanceof RequestError) || !error.message.includes('non-fast-forward')) throw error
    throw new RequestError(409, `${error.message}\n${target.name} has commits its upstream does not, so it is pulled once checked out, where the two are merged.`)
  }
}

async function pull(context: Context): Promise<string> {
  const { git, read, request } = context
  if (request.branch !== undefined) {
    const target = await localBranch(read, request.branch)
    if (!target.head) return pullOther(context, target)
  }
  // fast-forwards when possible and merges otherwise, ignoring pull.rebase and pull.ff without opening an editor
  try {
    return await git(['pull', '--no-rebase', '--ff', '--no-edit'], NETWORK_TIMEOUT_MS)
  } catch (error) {
    // aborts a conflicted merge so the repository is never left half-merged
    if (!(error instanceof RequestError) || (await read(['rev-parse', '--quiet', '--verify', 'MERGE_HEAD']).catch(() => '')) === '') throw error
    await git(['merge', '--abort'])
    throw new RequestError(409, `${error.message}\nThe merge was aborted, and the branch is as it was before the pull.`)
  }
}

async function push({ git, read }: Context): Promise<string> {
  const status = parseStatus(await read(['status', '--porcelain=v2', '--branch']))
  if (!status.branch) invalid('no branch is checked out, so there is nothing to push')
  if (status.upstream) return git(['push'], NETWORK_TIMEOUT_MS)
  // pushes an unpushed branch to origin or the only remote under its own name, and sets it to track that remote
  const remotes = (await git(['remote'])).split('\n').filter(Boolean)
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (!remote) invalid('the repository has no remote to push to')
  return git(['push', '--set-upstream', remote, status.branch], NETWORK_TIMEOUT_MS)
}

async function checkout({ git, read, request }: Context): Promise<string> {
  const branches = parseBranches(await read(BRANCHES))
  const target = branches.find((branch) => branch.name === request.branch)
  if (!target) invalid(`${request.branch} is not a branch of the repository`)
  if (!target.remote) return git(['switch', target.name])
  // checks out a remote branch as a local branch of the same name, creating a tracking branch when none exists
  const local = target.name.slice(target.name.indexOf('/') + 1)
  const exists = branches.some((branch) => !branch.remote && branch.name === local)
  return git(exists ? ['switch', local] : ['switch', '--track', target.name])
}

async function branch({ git, request }: Context): Promise<string> {
  const name = request.branch ?? ''
  if (name === '' || name.startsWith('-')) invalid('a branch needs a name, which does not start with a dash')
  if (request.from !== undefined && !/^[0-9a-f]{40}$/.test(request.from)) invalid('a branch starts from HEAD or from the full hash of a commit')
  try {
    await git(['check-ref-format', '--branch', name])
  } catch {
    invalid(`${name} is not a valid branch name`)
  }
  return git(['switch', '--create', name, ...(request.from ? [request.from] : [])])
}

async function stage({ git, read, request }: Context): Promise<string> {
  const command = request.action === 'stage' ? ['add', '--all'] : ['reset', '--quiet']
  if (request.files === undefined) return git(command)
  if (!Array.isArray(request.files) || request.files.length === 0 || request.files.some((file) => typeof file !== 'string')) invalid('files is a list of paths')
  const changes = parseChanges(await read(['status', '--porcelain=v1', '-z', '--untracked-files=all']))
  const paths: string[] = []
  for (const file of request.files) {
    const change = changes.find((candidate) => candidate.path === file)
    if (!change) invalid(`${file} is not among the changes of the repository`)
    // passes both paths for a renamed file until the rename is staged, because after staging only git reset needs the old path and git add refuses it
    const staged = change.staged === 'R' || change.staged === 'C'
    paths.push(change.path, ...(change.from !== undefined && (request.action === 'unstage' || !staged) ? [change.from] : []))
  }
  return git([...command, '--', ...paths])
}

function messageOf(request: ActionRequest): string {
  const message = typeof request.message === 'string' ? request.message.trim() : ''
  if (message === '') invalid('a commit needs a message')
  return message
}

async function commit({ git, read, request }: Context): Promise<string> {
  const message = messageOf(request)
  const changes = parseChanges(await read(['status', '--porcelain=v1', '-z']))
  if (!changes.some((change) => change.staged !== ' ' && change.staged !== 'U')) invalid('nothing is staged, so there is nothing to commit')
  return git(['commit', '--message', message])
}

async function amend({ git, read, request }: Context): Promise<string> {
  const message = messageOf(request)
  if (!parseStatus(await read(['status', '--porcelain=v2', '--branch'])).head) invalid('there is no commit to amend yet')
  // refuses to rewrite a commit held by a remote, because the next push would require force
  if ((await read(UNPUSHED)).trim() === '') invalid('the last commit is already pushed, so it is not amended')
  return git(['commit', '--amend', '--message', message])
}

async function remove({ git, read, request }: Context): Promise<string> {
  const target = await localBranch(read, request.branch)
  if (target.head) invalid(`${target.name} is checked out, and is deleted once another branch is`)
  const lost = Number((await read(aloneIn(target.name))).trim())
  // requires explicit confirmation before losing commits, after showing the count to the user
  if (lost > 0 && request.force !== true) {
    throw new RequestError(409, `${lost} commit${lost === 1 ? '' : 's'} of ${target.name} ${lost === 1 ? 'is' : 'are'} in no other branch or tag, and would be lost with it`)
  }
  // forces deletion for git, because git checks only upstream and HEAD and refuses a branch merged elsewhere
  return git(['branch', '--delete', '--force', target.name])
}

const HANDLERS: Record<Action, (context: Context) => Promise<string>> = {
  fetch: ({ git }) => git(['fetch', '--all', '--prune'], NETWORK_TIMEOUT_MS),
  pull,
  push,
  checkout,
  branch,
  stage,
  unstage: stage,
  commit,
  amend,
  delete: remove,
}

export interface DataChange {
  provisioning: Provisioning
  versions: { tool: string; version: string; current: string }[]
  // stays absent when the data already gives the profiles of the configuration, so that the writer leaves them as they are
  profiles?: string[]
}

// accepts only the managed tools of the last inventory and the newest versions it found, so that a request never writes another key or value into the data
// takes every newer version of the system for a request without a tool, so that one run of the engine updates them all
export function checkDataChange(inventory: Inventory | undefined, body: unknown): DataChange {
  const { system, tool, version } = (typeof body === 'object' && body !== null ? body : {}) as { system?: unknown; tool?: unknown; version?: unknown }
  if (typeof system !== 'string' || (tool !== undefined && (typeof tool !== 'string' || typeof version !== 'string'))) invalid('the request names a system, and a tool and its version or none')
  const provisioning = inventory?.provisioning?.find((one) => one.system === system)
  if (!provisioning) invalid(`${system} has no engine of provisioning in the last inventory`)
  const managed = (inventory?.tools ?? []).filter((one) => one.system === system && one.managed && (tool === undefined || one.name === tool))
  if (tool !== undefined && managed.length === 0) invalid(`${String(tool)} is not a tool that the engine manages on ${system}`)
  const versions = managed.flatMap((one) => {
    const proposal = toolProposal(one)
    return proposal && one.managed ? [{ tool: one.name, version: proposal, current: one.managed.desired }] : []
  })
  if (tool !== undefined && versions[0]?.version !== version) invalid(`${String(version)} is not the newest version of ${String(tool)} that the last inventory found`)
  const profiles = tool === undefined && profilesDiffer(provisioning) ? provisioning.wanted : undefined
  if (versions.length === 0 && !profiles && !provisioning.unread) invalid(`the data of ${system} already gives the newest versions and the profiles of the configuration`)
  return { provisioning, versions, ...(profiles ? { profiles } : {}) }
}

// validates every value against git's own lists or a strict pattern before running git,
// so a request never injects an option, an unlisted path or an unknown ref
export async function runAction(root: Root, relative: string[], run: Run, request: ActionRequest): Promise<{ output: string }> {
  if (!(ACTIONS as readonly string[]).includes(request.action)) invalid(`${request.action} is not one of ${ACTIONS.join(', ')}`)
  const git = gitOf(root, relative, run)
  const read = (args: string[]): Promise<string> => git(args, GIT_TIMEOUT_MS, true)
  return { output: await HANDLERS[request.action as Action]({ git, read, request }) }
}
