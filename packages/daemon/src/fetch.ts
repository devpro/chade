import { existsSync } from 'node:fs'
import { NETWORK_TIMEOUT_MS } from './actions.js'
import { findRepositories, GIT_TIMEOUT_MS, repositoryPath, type Root, type Run } from './repositories.js'

// A repository to fetch, among those the roots hold.
export interface FetchJob {
  root: Root
  relative: string[]
}

export interface Fetched {
  system: string
  name: string
  path: string
  // credentials: git asked for a password, a passphrase or a host key, which stops the fetch of the others.
  // skipped: never started, as the fetch stopped before.
  outcome: 'fetched' | 'failed' | 'credentials' | 'skipped'
  output: string
}

// A few fetches side by side, as each one mostly waits for its remote, but not so many that the remotes refuse them.
const FETCH_CONCURRENCY = 4
const MAX_OUTPUT = 2000

// What git, the Git Credential Manager and ssh say when they would have asked a person, a prompt being refused below.
const CREDENTIAL_PROMPT = /terminal prompts disabled|could not read (?:username|password)|unable to get (?:username|password) from user|user interactivity has been disabled|permission denied \(|host key verification failed/i

// Variables that make a prompt fail at once, where a server without a terminal would wait for nobody, and parallel prompts would mix in a terminal.
const NO_PROMPT: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }

function noPromptEnv(): Record<string, string> {
  // The git of Windows, started from WSL, gets only the variables that WSLENV names.
  const names = [process.env.WSLENV, ...Object.keys(NO_PROMPT)].filter(Boolean).join(':')
  return { ...NO_PROMPT, WSLENV: names }
}

// The ssh command with BatchMode, so ssh fails rather than asks for a passphrase or a host key.
// Only OpenSSH knows this option, so another program, plink for instance, is left as it is.
export function batchSsh(command: string): string | undefined {
  const program = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command)
  const first = program?.[1] ?? program?.[2] ?? program?.[3] ?? ''
  return /(?:^|[\\/])ssh(?:\.exe)?$/i.test(first) ? `${command} -o BatchMode=yes` : undefined
}

// The repositories of the roots, of one system when given, and only those of the paths when given, with the paths that name none.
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
  // An empty core.sshCommand on Windows leaves GIT_SSH in effect, which this process cannot read, and which may name plink.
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
  // Takes a repository for the time of its fetch, and gives what frees it, or nothing when another command runs in it.
  lock?: (system: string, path: string) => (() => void) | undefined
  // Each repository as its fetch ends, for a terminal to show the progress.
  onResult?: (result: Fetched) => void
}

// Fetches the repositories side by side, and starts no other once one asks for credentials, as the others would likely ask too.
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

// What the fetch did, in a line, then each repository that was not fetched and why, the same in the terminal and on the page.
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
