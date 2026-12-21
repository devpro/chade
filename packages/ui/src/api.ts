const TOKEN_KEY = 'chade-token'

// distinguishes missing tokens, expired tokens, server errors and network failures
export class ApiError extends Error {
  constructor(
    readonly kind: 'signed-out' | 'ended' | 'refused' | 'offline',
    message: string,
  ) {
    super(message)
  }
}

// parses fragment parameters (repository, commit, sign-in token, or named page such as #store?machine=PC)
export function route(): URLSearchParams {
  const hash = location.hash.slice(1)
  const mark = hash.indexOf('?')
  const name = mark < 0 ? hash : hash.slice(0, mark)
  if (name === '' || name.includes('=')) return new URLSearchParams(hash)
  const params = new URLSearchParams(mark < 0 ? '' : hash.slice(mark + 1))
  params.set('page', name)
  return params
}

export function address(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(values)) if (value !== undefined && name !== 'page') params.set(name, value)
  if (values.page === undefined) return `#${params}`
  const query = params.size > 0 ? `?${params}` : ''
  return `#${values.page}${query}`
}

// updates the address fragment without adding a history entry, so filters survive reload without polluting Back
export function keepAddress(values: Record<string, string | undefined>): void {
  const next = address(values)
  if (next !== (location.hash || '#')) history.replaceState(null, '', location.pathname + (next === '#' ? '' : next))
}

// extracts the sign-in token from the URL fragment and strips it from the address bar and history immediately
function takeToken(): string | null {
  const params = route()
  const given = params.get('token')
  if (given) {
    sessionStorage.setItem(TOKEN_KEY, given)
    params.delete('token')
    history.replaceState(null, '', location.pathname + (params.size > 0 ? address(Object.fromEntries(params)) : ''))
  }
  return sessionStorage.getItem(TOKEN_KEY)
}

// sends a GET API request, repeating query parameter names for array values
export function get<T>(name: string, query: Record<string, string | string[]> = {}): Promise<T> {
  const search = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((one) => [key, one])))
  const suffix = search.size > 0 ? `?${search}` : ''
  return call<T>(`api/${name}${suffix}`, {})
}

// sends a mutating POST action request, where get only reads
export function post<T>(name: string, body: unknown): Promise<T> {
  return call<T>(`api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

async function call<T>(url: string, init: RequestInit): Promise<T> {
  const token = takeToken()
  if (!token) throw new ApiError('signed-out', 'Not signed in. The chade ui command opens this page with the address that signs in.')
  let response: Response
  try {
    response = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } })
  } catch {
    throw new ApiError('offline', 'The server does not answer. The chade ui command starts it.')
  }
  if (response.status === 401) {
    // clears the stale token from a stopped server so the next chade ui sign-in replaces it
    sessionStorage.removeItem(TOKEN_KEY)
    throw new ApiError('ended', 'The session ended with the server it came from. The chade ui command opens a new one.')
  }
  const body = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new ApiError('refused', body.error ?? `The server answered ${response.status}.`)
  return body
}
