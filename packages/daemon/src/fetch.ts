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
  // credentials: git asked for a password, a passphrase or a host key, and the fetch stopped
  // skipped: the fetch stopped before this repository
  outcome: 'fetched' | 'failed' | 'credentials' | 'skipped'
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

async function fetchOne({ root, relative }: FetchJob, run: Run): Promise<Pick<Fetched, 'outcome' | 'output'>> {
  const path = repositoryPath(root, relative)
  const configured = await run(root.git, ['-C', path, 'config', '--get', 'core.sshCommand'], { cwd: root.cwd, timeoutMs: GIT_TIMEOUT_MS })
  // keeps ssh as it is on Windows without core.sshCommand, because GIT_SSH can name plink, and this process cannot read it
  const fallback = root.separator === '/' && !process.env.GIT_SSH && !process.env.GIT_SSH_COMMAND ? 'ssh' : undefined
  const sshCommand = configured.code === 0 ? batchSsh(configured.stdout.trim()) : fallback && batchSsh(fallback)
  const settings = ['-c', 'credential.interactive=never', ...(sshCommand ? ['-c', `core.sshCommand=${sshCommand}`] : [])]
  const result = await run(root.git, ['-C', path, ...settings, 'fetch', '--all', '--prune'], { cwd: root.cwd, timeoutMs: NETWORK_TIMEOUT_MS, env: noPromptEnv() })
  const output = [result.stdout, result.stderr]
    .map((text) => text.trim())
    .filter(Boolean)
    .join('\n')
    .slice(-MAX_OUTPUT)
  if (result.code === 0) return { outcome: 'fetched', output }
  return { outcome: CREDENTIAL_PROMPT.test(output) ? 'credentials' : 'failed', output: output || `${root.git} fetch exited with ${result.code}` }
}

export interface FetchOptions {
  // locks a repository during its fetch and returns the function that unlocks it, or returns nothing when another command runs in it
  lock?: (system: string, path: string) => (() => void) | undefined
  // receives each repository when its fetch ends, so that a terminal shows the progress
  onResult?: (result: Fetched) => void
}

// fetches the repositories at the same time, and starts no other fetch after one asks for credentials, because the others probably ask too
export async function fetchRepositories(jobs: FetchJob[], run: Run, options: FetchOptions = {}): Promise<Fetched[]> {
  const results = jobs.map(({ root, relative }): Fetched => {
    const path = repositoryPath(root, relative)
    return { system: root.system, name: relative.length > 0 ? relative.join('/') : path, path, outcome: 'skipped', output: '' }
  })
  let next = 0
  let stopped = false
  const worker = async (): Promise<void> => {
    while (!stopped && next < jobs.length) {
      const index = next++
      const result = results[index]
      const release = options.lock ? options.lock(result.system, result.path) : () => undefined
      if (release) {
        try {
          Object.assign(result, await fetchOne(jobs[index], run))
        } finally {
          release()
        }
      } else {
        Object.assign(result, { outcome: 'failed', output: 'another action is running in this repository' })
      }
      if (result.outcome === 'credentials') stopped = true
      options.onResult?.(result)
    }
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
  if (count('skipped') > 0) head.push(`${count('skipped')} not started`)
  const lines = [head.join(', ')]
  if (asked) lines.push(`${asked.name} asks for credentials, so the fetch stopped. A git fetch in a terminal, in ${asked.path}, gives them.`)
  for (const result of results.filter((one) => one.outcome === 'failed' || one.outcome === 'credentials')) lines.push('', `${result.name}: ${result.output}`)
  return lines.join('\n')
}
