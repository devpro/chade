import { existsSync } from 'node:fs'
import { NETWORK_TIMEOUT_MS } from './actions.js'
import { findRepositories, GIT_TIMEOUT_MS, repositoryPath, type Root, type Run } from './repositories.js'

// identifies a repository to fetch, in one of the roots
export interface FetchJob {
  root: Root
  relative: string[]
}

export interface Fetched {
  system: string
  name: string
  path: string
  // credentials: git asked for a password, a passphrase or a host key
  // cancelled: the fetch of this repository was running when the fetch was cancelled
  // skipped: the fetch stopped before this repository
  outcome: 'fetched' | 'failed' | 'credentials' | 'cancelled' | 'skipped'
  output: string
}

// runs a few fetches at the same time, because a fetch waits for its remote most of the time, and a remote can refuse too many connections
const FETCH_CONCURRENCY = 4
const MAX_OUTPUT = 2000

// matches what git, the Git Credential Manager and ssh write when they cannot ask for credentials
const CREDENTIAL_PROMPT = /terminal prompts disabled|could not read (?:username|password)|unable to get (?:username|password) from user|user interactivity has been disabled|permission denied \(|host key verification failed/i

// makes a prompt fail at once, because nobody answers a prompt of the server, and prompts that run at the same time mix in a terminal
const NO_PROMPT: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }

function noPromptEnv(): Record<string, string> {
  // adds the variables to WSLENV, because the git of Windows started from WSL gets only the variables that WSLENV names
  const names = [process.env.WSLENV, ...Object.keys(NO_PROMPT)].filter(Boolean).join(':')
  return { ...NO_PROMPT, WSLENV: names }
}

// adds BatchMode to the ssh command, so that ssh fails and does not ask for a passphrase or a host key.
// Changes only OpenSSH, because other programs, such as plink, do not know this option.
export function batchSsh(command: string): string | undefined {
  const program = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command)
  const first = program?.[1] ?? program?.[2] ?? program?.[3] ?? ''
  return /(?:^|[\\/])ssh(?:\.exe)?$/i.test(first) ? `${command} -o BatchMode=yes` : undefined
}

// finds the repositories of the roots, of one system and of the paths when given, and returns the paths that are not repositories
export async function selectRepositories(roots: Root[], system?: string, paths?: string[]): Promise<{ jobs: FetchJob[]; unknown: string[] }> {
  const jobs: FetchJob[] = []
  for (const root of roots) {
    if ((system !== undefined && root.system !== system) || !existsSync(root.folder)) continue
    for (const relative of await findRepositories(root.folder)) {
      if (paths === undefined || paths.includes(repositoryPath(root, relative))) jobs.push({ root, relative })
    }
  }
  const found = new Set(jobs.map(({ root, relative }) => repositoryPath(root, relative)))
  return { jobs, unknown: (paths ?? []).filter((path) => !found.has(path)) }
}

async function fetchOne({ root, relative }: FetchJob, run: Run, signal?: AbortSignal): Promise<Pick<Fetched, 'outcome' | 'output'>> {
  const path = repositoryPath(root, relative)
  const configured = await run(root.git, ['-C', path, 'config', '--get', 'core.sshCommand'], { cwd: root.cwd, timeoutMs: GIT_TIMEOUT_MS })
  // keeps ssh as it is on Windows without core.sshCommand, because GIT_SSH can name plink, and this process cannot read it
  const fallback = root.separator === '/' && !process.env.GIT_SSH && !process.env.GIT_SSH_COMMAND ? 'ssh' : undefined
  const sshCommand = configured.code === 0 ? batchSsh(configured.stdout.trim()) : fallback && batchSsh(fallback)
  const settings = ['-c', 'credential.interactive=never', ...(sshCommand ? ['-c', `core.sshCommand=${sshCommand}`] : [])]
  const result = await run(root.git, ['-C', path, ...settings, 'fetch', '--all', '--prune'], { cwd: root.cwd, timeoutMs: NETWORK_TIMEOUT_MS, env: noPromptEnv(), signal })
  const output = [result.stdout, result.stderr]
    .map((text) => text.trim())
    .filter(Boolean)
    .join('\n')
    .slice(-MAX_OUTPUT)
  if (result.code === 0) return { outcome: 'fetched', output }
  if (signal?.aborted) return { outcome: 'cancelled', output }
  return { outcome: CREDENTIAL_PROMPT.test(output) ? 'credentials' : 'failed', output: output || `${root.git} fetch exited with ${result.code}` }
}

export interface FetchOptions {
  // locks a repository during its fetch and returns the function that unlocks it, or returns nothing when another command runs in it
  lock?: (system: string, path: string) => (() => void) | undefined
  // receives each repository when its fetch ends, so that a terminal shows the progress
  onResult?: (result: Fetched) => void
  // stops the fetches running and starts no other one, because a prompt that chade cannot refuse, such as a window, waits until its timeout
  signal?: AbortSignal
}

// fetches the repositories one at a time until one is fetched, then the others at the same time.
// Stops at a request for credentials only before a first fetch, because a fetch that went through shows that the credentials work, and the request is then for this repository only.
export async function fetchRepositories(jobs: FetchJob[], run: Run, options: FetchOptions = {}): Promise<Fetched[]> {
  const results = jobs.map(({ root, relative }): Fetched => {
    const path = repositoryPath(root, relative)
    return { system: root.system, name: relative.length > 0 ? relative.join('/') : path, path, outcome: 'skipped', output: '' }
  })
  let next = 0
  const fetchNext = async (): Promise<Fetched> => {
    const index = next++
    const result = results[index]
    const release = options.lock ? options.lock(result.system, result.path) : () => undefined
    if (release) {
      try {
        Object.assign(result, await fetchOne(jobs[index], run, options.signal))
      } finally {
        release()
      }
    } else {
      Object.assign(result, { outcome: 'failed', output: 'another action is running in this repository' })
    }
    options.onResult?.(result)
    return result
  }
  const more = (): boolean => next < jobs.length && !options.signal?.aborted
  let stopped = false
  while (!stopped && more()) {
    const { outcome } = await fetchNext()
    if (outcome === 'fetched') break
    stopped = outcome === 'credentials'
  }
  const worker = async (): Promise<void> => {
    while (!stopped && more()) await fetchNext()
  }
  await Promise.all(Array.from({ length: FETCH_CONCURRENCY }, worker))
  return results
}

// gives the result in one line, then each repository that failed and why, with the same text in the terminal and on the page
export function fetchReport(results: Fetched[]): string {
  const count = (outcome: Fetched['outcome']): number => results.filter((result) => result.outcome === outcome).length
  const asked = results.find((result) => result.outcome === 'credentials')
  const failed = count('failed') + count('credentials')
  const head = [`Fetched ${count('fetched')} of ${results.length} ${results.length === 1 ? 'repository' : 'repositories'}`]
  if (failed > 0) head.push(`${failed} failed`)
  if (count('cancelled') > 0) head.push(`${count('cancelled')} cancelled`)
  if (count('skipped') > 0) head.push(`${count('skipped')} not started`)
  const lines = [head.join(', ')]
  if (asked) lines.push(`${asked.name} asks for credentials${count('fetched') === 0 && count('skipped') > 0 ? ', so the fetch stopped' : ''}. A git fetch in a terminal, in ${asked.path}, gives them.`)
  for (const result of results.filter((one) => one.outcome === 'failed' || one.outcome === 'credentials')) lines.push('', `${result.name}: ${result.output}`)
  return lines.join('\n')
}
