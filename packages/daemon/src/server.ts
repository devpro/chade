import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'

export interface ServerOptions {
  port: number
  // holds the built web interface directory served statically
  uiDir: string
  // maps GET API route names to JSON handlers
  api: Record<string, (query: URLSearchParams) => Promise<unknown>>
  // maps POST action route names to JSON handlers
  actions?: Record<string, (body: unknown) => Promise<unknown>>
}

export interface Server {
  // holds the web interface base address without the token
  address: string
  // holds the sign-in URL with the token in its fragment, which browsers never send to servers or other sites
  url: string
  token: string
  close: () => Promise<void>
}

// carries an HTTP status code for rejected client requests
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

// binds to loopback only so other machines cannot reach this local server
const HOST = '127.0.0.1'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
}

const HEADERS = {
  // restricts execution to bundled self files so injected repository names or commit subjects cannot run scripts.
  // Allows data URLs for images alone, because the images of a repository come with its changes.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

function send(response: ServerResponse, status: number, type: string, body: string | Buffer, head = false): void {
  response.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) })
  response.end(head ? undefined : body)
}

function refuse(response: ServerResponse, status: number, error: string): void {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify({ error }))
}

const MAX_BODY = 1024 * 1024

async function readJson(request: IncomingMessage): Promise<unknown> {
  // requires application/json so cross-site HTML forms cannot trigger actions
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) throw new RequestError(415, 'the body of a request is JSON')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new RequestError(413, 'the body of the request is too large')
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, 'the body of the request is not valid JSON')
  }
}

// compares SHA-256 digests with timingSafeEqual to normalize length and avoid leaking token bytes
function sameToken(given: string, token: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(token))
}

// checks own properties only so names like constructor never match inherited Object members
function own<T>(routes: Record<string, T> | undefined, name: string): T | undefined {
  return routes && Object.hasOwn(routes, name) ? routes[name] : undefined
}

// distinguishes 405 Method Not Allowed from 404 when the route exists on the other HTTP method
function missing(other: unknown, why: string): [number, string] {
  return other === undefined ? [404, 'no such route'] : [405, why]
}

export async function startServer(options: ServerOptions): Promise<Server> {
  // preloads static UI files into a map so no request can traverse outside uiDir
  const files = new Map<string, Buffer>()
  for (const name of await readdir(options.uiDir)) {
    if (CONTENT_TYPES[extname(name)]) files.set(`/${name}`, await readFile(join(options.uiDir, name)))
  }
  if (!files.has('/index.html')) throw new Error(`${options.uiDir} holds no index.html`)
  // generates a fresh bearer token on each start so a leaked token expires when the server stops
  const token = randomBytes(32).toString('base64url')
  let hosts = new Set<string>()

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    // blocks DNS rebinding by rejecting any Host header other than this loopback address
    if (!hosts.has(request.headers.host ?? '')) return refuse(response, 403, 'this host is not the one chade serves')
    // rejects cross-origin requests from other web pages
    const origin = request.headers.origin
    if (origin !== undefined && !hosts.has(origin.replace(/^http:\/\//, ''))) return refuse(response, 403, 'this request comes from another site')
    const url = new URL(request.url ?? '/', `http://${HOST}`)
    if (url.pathname.startsWith('/api/')) return api(request, response, url)
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(response, 405, 'a page is read with GET')
    const name = url.pathname === '/' ? '/index.html' : url.pathname
    const file = files.get(name)
    if (!file) return refuse(response, 404, 'no such page')
    send(response, 200, CONTENT_TYPES[extname(name)], file, request.method === 'HEAD')
  }

  const api = async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
    const given = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
    if (given === undefined || !sameToken(given, token)) return refuse(response, 401, 'chade ui gives the address that signs in')
    const name = url.pathname.slice('/api/'.length)
    const action = own(options.actions, name)
    const route = own(options.api, name)
    if (request.method === 'POST') {
      if (!action) return refuse(response, ...missing(route, 'this route only reads'))
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(await action(await readJson(request))))
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(response, 405, 'a route is read with GET, or changed with POST')
    if (!route) return refuse(response, ...missing(action, 'this route is called with POST'))
    send(response, 200, 'application/json; charset=utf-8', JSON.stringify(await route(url.searchParams)), request.method === 'HEAD')
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (response.headersSent) return response.destroy()
      refuse(response, error instanceof RequestError ? error.status : 500, error instanceof Error ? error.message : String(error))
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'EADDRINUSE' ? new Error(`port ${options.port} is taken, --port chooses another one`) : error)
    })
    server.listen(options.port, HOST, resolve)
  })
  const { port } = server.address() as AddressInfo
  hosts = new Set([`${HOST}:${port}`, `localhost:${port}`])
  const address = `http://${HOST}:${port}`
  return {
    address,
    url: `${address}/#token=${token}`,
    token,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
