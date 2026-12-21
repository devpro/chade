import { trimTrailing } from './text.js'

// identifies the git hosting forge from a remote URL
export type Forge = 'github' | 'gitlab' | 'azure' | 'git'

export interface Remote {
  name: string
  forge: Forge
  // stays absent for folder remotes and local network names
  host?: string
}

// maps forge hosts to their branch URL path segment
const BRANCH_PAGES: Record<string, string> = { 'github.com': '/tree/', 'gitlab.com': '/-/tree/', 'bitbucket.org': '/src/' }

// converts git@host:owner/name.git or https://host/owner/name.git remotes to a base web URL
function webBase(remote: string): URL | undefined {
  let base: string
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(remote)
  if (scp) base = `https://${scp[1]}/${scp[2]}`
  else {
    let url: URL
    try {
      url = new URL(remote)
    } catch {
      return undefined
    }
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return undefined
    // strips SSH ports and embedded credentials before building a web link
    base = url.protocol === 'http:' || url.protocol === 'https:' ? `${url.protocol}//${url.host}${url.pathname}` : `https://${url.hostname}${url.pathname}`
  }
  const web = new URL(trimTrailing(base, '/').replace(/\.git$/, ''))
  // rejects hosts without a dot, because they are local paths such as C:/repos/name or local network names
  if (!web.hostname.includes('.') || web.pathname.split('/').filter(Boolean).length < 2) return undefined
  return web
}

// builds the web URL for a remote, appending the branch path on hosts that support it
export function webAddress(remote: string, branch?: string): string | undefined {
  const web = webBase(remote)
  if (!web) return undefined
  const page = BRANCH_PAGES[web.hostname]
  if (page && branch) web.pathname += page + branch.split('/').map(encodeURIComponent).join('/')
  return web.href
}

// classifies a remote URL by its host name, including self-hosted instances containing the forge name
export function forgeOf(remote: string): { forge: Forge; host?: string } {
  const host = webBase(remote)?.hostname
  if (!host) return { forge: 'git' }
  const azure = host === 'dev.azure.com' || host.endsWith('.dev.azure.com') || host.endsWith('.visualstudio.com')
  if (azure) return { forge: 'azure', host }
  const named = (name: string) => host.split(/[.-]/).includes(name)
  if (named('github')) return { forge: 'github', host }
  return { forge: named('gitlab') ? 'gitlab' : 'git', host }
}

// selects the primary remote: the tracked remote, origin, or the only remote
export function mainRemote(names: string[], tracked?: string): string | undefined {
  if (tracked && names.includes(tracked)) return tracked
  if (names.includes('origin')) return 'origin'
  return names.length === 1 ? names[0] : undefined
}

// parses git config --get-regexp ^remote\..*\.url$, including remote names that contain dots
export function parseRemoteUrls(text: string): Map<string, string> {
  const urls = new Map<string, string>()
  for (const line of text.split('\n')) {
    const match = /^remote\.(.+)\.url (.*)$/.exec(line)
    // keeps the first URL when a remote has several, because git fetches from the first
    if (match && !urls.has(match[1])) urls.set(match[1], match[2].trim())
  }
  return urls
}
