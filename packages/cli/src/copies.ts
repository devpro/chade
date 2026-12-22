import { lstat, realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import { copiesOf, type InstalledTool } from '@chade/daemon'
import { inRepository, npmPackage } from './installed.js'
import type { Host } from './system.js'

// finds how to remove each copy of a tool that is on the system several times

type Removal = Pick<InstalledTool, 'remove' | 'kept'>

const isUnder = (path: string, folder: string): boolean => path.startsWith(`${folder}/`)

// quotes a path that a shell would read as something else than one word
function word(path: string): string {
  if (/^[\w./@+-]+$/.test(path)) return path
  const quoted = path.replaceAll("'", String.raw`'\''`)
  return `'${quoted}'`
}

// needs root outside of the home folder
const asOwner = (host: Host, path: string, command: string): string => (isUnder(path, host.home) ? command : `sudo ${command}`)

const removeFile = (host: Host, path: string): Removal => ({ remove: asOwner(host, path, `rm ${word(path)}`) })

// escapes each field, because dpkg-query writes it as a template string does
const FACTS = `\${Package}\t\${Essential}\t\${Priority}\n`

// refuses a package that the system or another package needs, because its removal takes more than the copy away, python3 for instance
async function aptRemovals(host: Host, packages: string[]): Promise<Map<string, Removal>> {
  const removals = new Map<string, Removal>()
  if (packages.length === 0) return removals
  const facts = await host.run('dpkg-query', ['-W', '-f', FACTS, ...packages])
  const manual = new Set((await host.run('apt-mark', ['showmanual', ...packages])).stdout.split('\n'))
  for (const line of facts.stdout.split('\n')) {
    const [name, essential, priority] = line.split('\t')
    if (priority === undefined) continue
    if (essential === 'yes' || !['optional', 'extra'].includes(priority)) removals.set(name, { kept: 'part of the system' })
    else removals.set(name, manual.has(name) ? { remove: `sudo apt remove ${name}` } : { kept: 'another package needs it' })
  }
  return removals
}

async function removalOf(host: Host, tool: InstalledTool, path: string, apt: Map<string, Removal>): Promise<Removal> {
  const real = await realpath(path)
  const npm = npmPackage(real)
  const link = (await lstat(path)).isSymbolicLink()
  // removes the link alone when a link of the user points into the files of a package manager or of a repository
  const own = link && (isUnder(path, host.home) || isUnder(path, '/usr/local')) && dirname(path) !== (npm ? `${npm.prefix}/bin` : dirname(real))
  if (own) return removeFile(host, path)
  if (tool.source === 'apt') return apt.get(tool.package ?? '') ?? {}
  if (npm) return { remove: asOwner(host, npm.prefix, `npm uninstall --global --prefix ${word(npm.prefix)} ${npm.name}`) }
  if (tool.source === 'nvm') {
    const version = /\/versions\/node\/v?([\d.]+)\//.exec(real)?.[1]
    return tool.shadowed && version ? { remove: `nvm uninstall ${version}` } : { kept: 'nvm keeps the version in use' }
  }
  return inRepository(path, host.home) ? { kept: 'a file of a repository' } : removeFile(host, path)
}

export async function markRemovals(host: Host, tools: InstalledTool[]): Promise<void> {
  const copies = copiesOf(tools).flatMap((one) => one.tools)
  const packages = copies.flatMap((tool) => (tool.source === 'apt' && tool.package ? [tool.package] : []))
  const apt = await aptRemovals(host, [...new Set(packages)])
  // gives no command for a file that left since the inventory found it
  for (const tool of copies) if (tool.path) Object.assign(tool, await removalOf(host, tool, tool.path, apt).catch(() => ({})))
}
