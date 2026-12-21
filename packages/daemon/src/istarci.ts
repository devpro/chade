import { trimTrailing } from './text.js'

// reads commit CI status from a local IstarCI HTTP API when running,
// showing nothing otherwise so the two tools stay separate

// holds the local IstarCI endpoint and token read fresh from its configuration
export interface IstarciServer {
  url: string
  token: string
}

export const CHECK_STATUSES = ['queued', 'running', 'success', 'failure', 'cancelled', 'skipped', 'not-run'] as const
export type CheckStatus = (typeof CHECK_STATUSES)[number]

// holds the IstarCI status and link for one commit
export interface Check {
  status: CheckStatus
  durationMs?: number
  // holds the reason IstarCI skipped or did not run the commit
  reason?: string
  url: string
}

// holds the latest IstarCI result for a repository, which may target another commit than HEAD
export interface RepositoryCheck extends Check {
  sha: string
  branch?: string
}

// normalizes WSL /mnt/<drive> and Windows <drive>:\ paths to one case-insensitive key
export function pathKey(path: string): string {
  const unix = trimTrailing(path.replaceAll('\\', '/'), '/')
  const mounted = /^\/mnt\/([a-zA-Z])(\/.*)?$/.exec(unix)
  const drive = mounted ? `${mounted[1]}:${mounted[2] ?? ''}` : unix
  return /^[a-zA-Z]:(\/|$)/.test(drive) ? drive.toLowerCase() : drive
}

// caps IstarCI requests at one second so slow or unreachable CI never stalls repository views
const TIMEOUT_MS = 1000
// matches the maximum page size IstarCI returns in one request
const LIMIT = 200
const SHA = /^[0-9a-f]{40}$/

type Fetch = typeof fetch

async function read(server: IstarciServer, route: string, query: URLSearchParams, fetcher: Fetch): Promise<unknown[]> {
  const search = query.size > 0 ? `?${query}` : ''
  const response = await fetcher(`${server.url}/api/v1/${route}${search}`, {
    headers: { Authorization: `Bearer ${server.token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) return []
  const body: unknown = await response.json()
  return Array.isArray(body) ? body : []
}

const runUrl = (server: IstarciServer, id: string): string => `${server.url}/#/run/${encodeURIComponent(id)}`
const repositoryUrl = (server: IstarciServer, path: string): string => `${server.url}/#/repo/${encodeURIComponent(path)}`
// excludes manual workflow runs because they do not reflect the commit pipeline
const byHand = (value: Record<string, unknown>): boolean => value.workflow !== null && value.workflow !== undefined

// maps an IstarCI run record to a commit check, returning undefined for unexpected shapes
function runCheck(server: IstarciServer, run: Record<string, unknown>): (Check & { sha: string }) | undefined {
  const { commitSha: sha, status, id } = run
  if (typeof sha !== 'string' || !SHA.test(sha) || byHand(run) || typeof id !== 'string') return undefined
  if (typeof status !== 'string' || !CHECK_STATUSES.includes(status as CheckStatus) || status === 'not-run') return undefined
  return { sha, status: status as CheckStatus, ...(typeof run.durationMs === 'number' ? { durationMs: run.durationMs } : {}), url: runUrl(server, id) }
}

// maps an IstarCI skipped-commit event to a check linking to the repository page
function eventCheck(server: IstarciServer, event: Record<string, unknown>, repoPath: string): (Check & { sha: string }) | undefined {
  const sha = event.commitSha
  if (typeof sha !== 'string' || !SHA.test(sha) || byHand(event)) return undefined
  return { sha, status: 'not-run', ...(typeof event.reason === 'string' ? { reason: event.reason } : {}), url: repositoryUrl(server, repoPath) }
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})

// indexes IstarCI-watched repositories by normalized path key with their latest check
export async function readRepositories(server: IstarciServer | undefined, fetcher: Fetch = fetch): Promise<Map<string, { path: string; latest?: RepositoryCheck }>> {
  const watched = new Map<string, { path: string; latest?: RepositoryCheck }>()
  if (!server) return watched
  for (const repository of (await read(server, 'repos', new URLSearchParams(), fetcher).catch(() => [])).map(record)) {
    const { path } = repository
    if (typeof path !== 'string' || path === '') continue
    const run = record(repository.latestRun)
    const event = record(repository.latestEvent)
    const ran = runCheck(server, run)
    const skipped = eventCheck(server, event, path)
    // prefers the newer of the last run and last event, keeping the run when a skipped commit was later run
    const newer = skipped !== undefined && (ran === undefined || (skipped.sha !== ran.sha && Number(event.at) > Number(run.triggeredAt)))
    const [check, source] = newer ? [skipped, event] : [ran, run]
    const branch = typeof source.branch === 'string' ? { branch: source.branch } : {}
    watched.set(pathKey(path), { path, ...(check ? { latest: { ...check, ...branch } } : {}) })
  }
  return watched
}

// fetches per-commit IstarCI checks keyed by full hash for a repository path IstarCI knows,
// returning empty when IstarCI is unavailable or does not watch it
export async function readChecks(server: IstarciServer | undefined, repoPath: string, fetcher: Fetch = fetch): Promise<Record<string, Check>> {
  if (!server) return {}
  const query = new URLSearchParams({ repoPath, limit: String(LIMIT) })
  const [runs, events] = await Promise.all([read(server, 'runs', query, fetcher).catch(() => []), read(server, 'events', query, fetcher).catch(() => [])])
  const checks: Record<string, Check> = {}
  // keeps the first result per commit, because both lists arrive newest first
  for (const answer of [...runs.map((run) => runCheck(server, record(run))), ...events.map((event) => eventCheck(server, record(event), repoPath))]) {
    if (!answer || checks[answer.sha]) continue
    const { sha, ...check } = answer
    checks[sha] = check
  }
  return checks
}
