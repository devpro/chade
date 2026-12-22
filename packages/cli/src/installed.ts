import { existsSync } from 'node:fs'
import { access, constants, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { HeldPackage, InstalledTool, Inventory, Problem, Provisioning } from '@chade/daemon'
import { NOT_FOUND } from './exec.js'
import { readGoBuild } from './gobinary.js'
import { managedPath } from './puppet.js'
import type { Latest, Registries } from './registries.js'
import type { Host, System } from './system.js'
import { versionOf } from './tools.js'

// discovers tools installed on a system with their source, version and newest available release

interface Known {
  // names the GitHub repository publishing tool releases
  github?: string
  // strips this tag prefix before comparing release versions
  prefix?: string
  // supplies version-printing arguments for binaries that do not embed build info
  version?: string[]
  note?: string
}

// restricts version command execution strictly to known catalog binaries
const CATALOG: Record<string, Known> = {
  argocd: { github: 'argoproj/argo-cd' },
  aztfexport: { github: 'Azure/aztfexport', version: ['--version'] },
  bun: { github: 'oven-sh/bun', prefix: 'bun-', version: ['--version'] },
  cosign: { github: 'sigstore/cosign' },
  docker: { version: ['--version'] },
  dotnet: { version: ['--version'] },
  flux: { github: 'fluxcd/flux2' },
  gh: { github: 'cli/cli', version: ['--version'] },
  gitleaks: { github: 'gitleaks/gitleaks', version: ['version'] },
  glab: { version: ['--version'] },
  go: { version: ['version'] },
  grype: { github: 'anchore/grype' },
  helm: { github: 'helm/helm', version: ['version', '--short'], note: 'Helm 4 is another major version than Helm 3: read its migration guide first' },
  helmfile: { github: 'helmfile/helmfile' },
  jq: { github: 'jqlang/jq', prefix: 'jq-', version: ['--version'] },
  k3d: { github: 'k3d-io/k3d', version: ['--version'] },
  k9s: { github: 'derailed/k9s' },
  kind: { github: 'kubernetes-sigs/kind' },
  kubectl: { github: 'kubernetes/kubernetes', note: 'kubectl supports clusters of one minor version older or newer' },
  'kubectl-oidc_login': { github: 'int128/kubelogin', version: ['--version'] },
  kubeseal: { github: 'bitnami/sealed-secrets', note: 'Use the version of the controller of the cluster' },
  kustomize: { github: 'kubernetes-sigs/kustomize', prefix: 'kustomize/' },
  node: { version: ['--version'] },
  'osv-scanner': { github: 'google/osv-scanner' },
  poutine: { github: 'boostsecurityio/poutine' },
  skopeo: { version: ['--version'] },
  sops: { github: 'getsops/sops' },
  syft: { github: 'anchore/syft' },
  task: { github: 'go-task/task' },
  terraform: { github: 'hashicorp/terraform', version: ['version'] },
  tofu: { github: 'opentofu/opentofu' },
  trivy: { github: 'aquasecurity/trivy' },
  trufflehog: { github: 'trufflesecurity/trufflehog', version: ['--version'] },
  uv: { github: 'astral-sh/uv', version: ['--version'] },
  yq: { github: 'mikefarah/yq' },
  zizmor: { github: 'zizmorcore/zizmor', version: ['--version'] },
}

export interface ToolResult {
  tools: InstalledTool[]
  problems: Problem[]
  held: HeldPackage[]
  apt?: Inventory['apt'][number]
}

export interface Environment {
  path: string
  // lists user-managed bin directories scanned in full rather than filtered by catalog
  direct: string[]
}

export function environmentOf(home: string, env: NodeJS.ProcessEnv): Environment {
  return { path: env.PATH ?? '', direct: ['/usr/local/bin', posix.join(home, '.local', 'bin'), posix.join(home, 'go', 'bin'), ...(env.GOBIN ? [env.GOBIN] : [])] }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

interface Found {
  name: string
  path: string
  real: string
  shadowed: boolean
}

async function executable(path: string): Promise<string | undefined> {
  try {
    const real = await realpath(path)
    await access(real, constants.X_OK)
    return (await stat(real)).isFile() ? real : undefined
  } catch {
    return undefined
  }
}

// scans every binary in direct folders, and across the rest of PATH the catalog and the names of the direct folders, to find their other copies
async function findTools(environment: Environment): Promise<Found[]> {
  // skips Windows /mnt/ mounts and /snap/bin symlinks on WSL PATH
  const onPath = environment.path.split(':').filter((folder) => folder.startsWith('/') && !folder.startsWith('/mnt/') && !folder.startsWith('/snap/'))
  const found: Found[] = []
  const first = new Map<string, string>()
  const inDirect = new Map<string, string[]>()
  for (const folder of environment.direct) inDirect.set(folder, await readdir(folder).catch(() => []))
  const elsewhere = new Set([...Object.keys(CATALOG), ...[...inDirect.values()].flat()])
  for (const folder of new Set([...onPath, ...environment.direct])) {
    for (const name of inDirect.get(folder) ?? elsewhere) {
      const path = posix.join(folder, name)
      const real = await executable(path)
      if (real === undefined) continue
      const runs = first.get(name)
      if (runs === undefined) first.set(name, real)
      // deduplicates aliases such as /bin and /usr/bin or symlinks resolving to the same binary
      if (found.some((other) => other.name === name && other.real === real)) continue
      found.push({ name, path, real, shadowed: runs !== undefined && runs !== real })
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

// detects binaries located inside a git repository so they report the repository as their source
export function inRepository(real: string, home: string): boolean {
  for (let folder = dirname(real); folder !== '/' && folder !== home; folder = dirname(folder)) if (existsSync(posix.join(folder, '.git'))) return true
  return false
}

// finds the global npm package of a file, and the folder that npm installed it under
export function npmPackage(real: string): { prefix: string; name: string } | undefined {
  const [prefix, inside, ...more] = real.split('/lib/node_modules/')
  const name = more.length === 0 && inside ? /^(?:@[\w.~-]+\/)?[\w.~-]+(?=\/)/.exec(inside)?.[0] : undefined
  return name === undefined ? undefined : { prefix, name }
}

async function owner(host: Host, real: string): Promise<string | undefined> {
  // checks both /usr/bin and /bin paths because dpkg may record pre-usrmerge paths
  for (const path of [real, real.replace(/^\/usr(?=\/s?bin\/)/, '')]) {
    const result = await host.run('dpkg', ['-S', path])
    if (result.code === NOT_FOUND) return undefined
    const name = result.code === 0 ? /^([\w.+-]+)(?::\w+)?:/.exec(result.stdout)?.[1] : undefined
    if (name) return name
  }
  return undefined
}

// parses installed and candidate package versions from apt-cache policy output
export function parsePolicy(text: string): Map<string, { installed: string; candidate: string }> {
  const found = new Map<string, { installed: string; candidate: string }>()
  for (const block of text.split(/^(?=\S[^\n]*:$)/m)) {
    const name = /^(\S+?):$/m.exec(block)?.[1]
    const installed = /^ {2}Installed: (\S+)$/m.exec(block)?.[1]
    const candidate = /^ {2}Candidate: (\S+)$/m.exec(block)?.[1]
    if (name && installed && candidate && installed !== '(none)') found.set(name, { installed, candidate })
  }
  return found
}

async function aptHeld(host: Host, system: System): Promise<HeldPackage[]> {
  const names = (await host.run('apt-mark', ['showhold'])).stdout.split('\n').filter((name) => /^[a-z\d][\w.+:-]*$/.test(name))
  if (names.length === 0) return []
  const versions = parsePolicy((await host.run('apt-cache', ['policy', ...names], { env: { LC_ALL: 'C' } })).stdout)
  return names.map((name) => {
    const { installed, candidate } = versions.get(name) ?? {}
    const latest = candidate === installed ? undefined : candidate
    return { system: system.id, manager: 'apt', name, ...(installed ? { version: installed } : {}), ...(latest ? { latest } : {}), command: `sudo apt-mark unhold ${name}` }
  })
}

// leaves the packages on hold out of the count, because apt upgrade does not upgrade them
async function aptState(host: Host, system: System, held: HeldPackage[]): Promise<Inventory['apt'][number] | undefined> {
  const list = await host.run('apt', ['list', '--upgradable'], { env: { LC_ALL: 'C' } })
  if (list.code !== 0) return undefined
  const stamp = (await stat('/var/lib/apt/periodic/update-success-stamp').catch(() => undefined)) ?? (await stat('/var/lib/apt/lists').catch(() => undefined))
  const names = new Set(held.map((one) => one.name))
  const upgradable = list.stdout.split('\n').filter((line) => {
    // gives the architecture after the name, as apt-mark does for a package of another architecture
    const [, name, architecture] = /^([^/\s]+)\/\S+ \S+ (\S+) \[upgradable from/.exec(line) ?? []
    return name !== undefined && !names.has(name) && !names.has(`${name}:${architecture}`)
  }).length
  return { system: system.id, upgradable, ...(stamp ? { date: stamp.mtime.toISOString() } : {}) }
}

// asks the tool only when its build gives no release, because some release builds record (devel) or a pseudo-version, terraform and kubelogin for instance
async function installedVersion(host: Host, path: string, known: Known | undefined, embedded: string | undefined): Promise<string | undefined> {
  if (embedded !== undefined) return embedded
  if (!known?.version) return undefined
  // disables the check of terraform for a newer version, because the registries give it
  const result = await host.run(path, known.version, { cwd: host.home, timeoutMs: 20_000, env: { CHECKPOINT_DISABLE: '1' } })
  // strips tool-specific version prefixes such as go1.27.3 or jq-1.8.1 before parsing
  const text = `${result.stdout}\n${result.stderr}`.replace(/\b(?:go|jq-)(?=\d)/g, '').replace(/\((?=v?\d)/g, ' ')
  const version = versionOf(text)
  return version === 'unknown' ? undefined : version
}

async function newest(name: string, version: string | undefined, known: Known | undefined, module: string | undefined, registries: Registries): Promise<Latest | undefined> {
  if (name === 'node' && version) return registries.node(version.split('.')[0])
  if (name === 'go') return registries.go()
  if (known?.github) return registries.github(known.github, known.prefix)
  // queries only public hosts so private corporate Go module paths never leave the machine
  const repository = module?.split('/').slice(1, 3).join('/')
  if (module?.startsWith('github.com/') && repository) return registries.github(repository)
  if (module?.startsWith('golang.org/x/')) return registries.goModule(module)
  return undefined
}

async function readNpmTool(tool: InstalledTool, { prefix, name }: { prefix: string; name: string }, registries: Registries): Promise<InstalledTool> {
  const text = await readFile(posix.join(prefix, 'lib', 'node_modules', name, 'package.json'), 'utf8').catch(() => '{}')
  const found: InstalledTool = { ...tool, source: 'npm', package: name }
  try {
    const { version } = JSON.parse(text) as { version?: string }
    if (version) found.version = version
    const latest = await registries.npm(name)
    Object.assign(found, { latest: latest.version, url: latest.url, command: `npm install --global ${name}@${latest.version}` })
  } catch (error) {
    found.note = message(error)
  }
  return found
}

async function readTool(host: Host, system: System, one: Found, extra: Record<string, Known>, registries: Registries): Promise<InstalledTool> {
  // checks own properties so binary names like constructor never match Object prototype keys
  const known = [extra, CATALOG].find((entries) => Object.hasOwn(entries, one.name))?.[one.name]
  const tool: InstalledTool = { system: system.id, name: one.name, source: 'direct', path: one.path, ...(one.shadowed ? { shadowed: true } : {}) }
  const npm = npmPackage(one.real)
  // checks nvm and npm first, because the folder of nvm is a git repository
  const nvm = one.real.includes('/.nvm/versions/node/')
  if (!nvm && !npm && inRepository(one.real, host.home)) return { ...tool, source: 'repository' }
  const apt = await owner(host, one.real)
  if (apt) return { ...tool, source: 'apt', package: apt }
  if (npm) return readNpmTool(tool, npm, registries)
  if (nvm) tool.source = 'nvm'
  const build = await readGoBuild(one.real)
  tool.version = await installedVersion(host, one.path, known, build?.version)
  try {
    const latest = await newest(one.name, tool.version, known, build?.module, registries)
    if (latest) Object.assign(tool, { latest: latest.version, url: latest.url })
    tool.note = latest ? known?.note : 'Unknown project: inventory.tools can name it'
  } catch (error) {
    tool.note = message(error)
  }
  if (tool.source === 'nvm' && tool.latest) tool.command = `nvm install ${tool.latest}`
  if (tool.note === undefined) delete tool.note
  if (tool.version === undefined) delete tool.version
  return tool
}

async function readApt(host: Host, tools: InstalledTool[]): Promise<void> {
  const owned = tools.filter((tool) => tool.source === 'apt' && tool.package)
  if (owned.length === 0) return
  const policy = await host.run('apt-cache', ['policy', ...new Set(owned.map((tool) => tool.package as string))], { env: { LC_ALL: 'C' } })
  const versions = parsePolicy(policy.stdout)
  for (const tool of owned) {
    const found = versions.get(tool.package as string)
    if (!found) continue
    tool.version = found.installed
    tool.latest = found.candidate
    if (found.installed !== found.candidate) tool.command = `sudo apt update && sudo apt install --only-upgrade ${tool.package}`
  }
}

// parses global npm packages while skipping symlinked packages coming from local repositories
export function parseNpmGlobal(text: string): { name: string; version: string }[] {
  const { dependencies = {} } = JSON.parse(text) as { dependencies?: Record<string, { version?: string; resolved?: string; link?: boolean }> }
  return Object.entries(dependencies).flatMap(([name, { version, resolved, link }]) => (version && !link && !resolved?.startsWith('file:') ? [{ name, version }] : []))
}

async function npmGlobal(host: Host, system: System, registries: Registries): Promise<InstalledTool[]> {
  const result = await host.run('npm', ['ls', '--global', '--depth=0', '--json'], { cwd: host.home })
  if (result.stdout.trim() === '') return []
  const tools: InstalledTool[] = []
  for (const { name, version } of parseNpmGlobal(result.stdout)) {
    const tool: InstalledTool = { system: system.id, name, version, source: 'npm' }
    try {
      const latest = await registries.npm(name)
      Object.assign(tool, { latest: latest.version, url: latest.url, command: `npm install --global ${name}@${latest.version}` })
    } catch (error) {
      tool.note = message(error)
    }
    tools.push(tool)
  }
  return tools
}

export async function linuxTools(host: Host, system: System, environment: Environment, extra: Record<string, Known>, registries: Registries): Promise<ToolResult> {
  const tools: InstalledTool[] = []
  for (const one of await findTools(environment)) tools.push(await readTool(host, system, one, extra, registries))
  await readApt(host, tools)
  const held = await aptHeld(host, system)
  for (const tool of tools) {
    if (tool.source !== 'apt' || !held.some((one) => one.name === tool.package)) continue
    tool.note = 'On hold, so apt does not upgrade it'
    delete tool.command
  }
  const apt = await aptState(host, system, held)
  // leaves out a package that the PATH already gave
  const listed = (one: InstalledTool): boolean => tools.some((tool) => tool.source === 'npm' && tool.package === one.name && tool.version === one.version)
  const global = await npmGlobal(host, system, registries).catch(() => [])
  tools.push(...global.filter((one) => !listed(one)))
  return { tools, problems: [], held, ...(apt ? { apt } : {}) }
}

// gives the cells of a winget table by position, because headers are localized
function wingetRows(text: string): string[][] {
  const lines = text.split(/\r?\n|\r/)
  const rule = lines.findIndex((line) => /^-{10,}\s*$/.test(line))
  if (rule < 1) return []
  // skips blank lines that winget may emit between headers and the horizontal rule
  const titles = lines.slice(0, rule).findLast((line) => line.trim() !== '') ?? ''
  const starts = [...titles.matchAll(/\S+/g)].map((match) => match.index)
  if (starts.length < 4) return []
  const rows = lines.slice(rule + 1).filter((line) => line.trim() !== '')
  // ignores trailing summary count lines that do not match a package row
  return rows.map((line) => starts.map((start, index) => line.slice(start, starts[index + 1]).trim())).filter((cells) => /^[\w.+-]+$/.test(cells[1]))
}

// reads name, ID, version and available version
export function parseWinget(text: string): { name: string; id: string; version: string; latest: string }[] {
  return wingetRows(text)
    .filter((cells) => /\d/.test(cells[3]) && !/\s/.test(cells[3]))
    .map(([name, id, version, latest]) => ({ name, id, version, latest }))
}

// reads only the first three columns, because the next ones, the kind and the source of the pin, change nothing to the command
export function parseWingetPins(text: string): { name: string; id: string; version: string }[] {
  return wingetRows(text).map(([name, id, version]) => ({ name, id, version }))
}

export async function windowsTools(host: Host, system: System): Promise<ToolResult> {
  if (!host.windows) return { tools: [], problems: [], held: [] }
  const result = await host.windows.exec(['winget', 'upgrade', '--disable-interactivity', '--accept-source-agreements'], { timeoutMs: 180_000 })
  if (result.code === NOT_FOUND) return { tools: [], problems: [{ system: system.id, subject: 'winget', reason: 'not installed' }], held: [] }
  const tools = parseWinget(result.stdout).map(
    ({ name, id, version, latest }): InstalledTool => ({ system: system.id, name, version, latest, source: 'winget', package: id, command: `winget upgrade --id ${id} --exact` }),
  )
  // asks for the pins apart, because winget upgrade leaves a pinned package out of its list
  const pins = await host.windows.exec(['winget', 'pin', 'list', '--disable-interactivity'], { timeoutMs: 60_000 })
  const held = parseWingetPins(pins.stdout).map(
    ({ name, id, version }): HeldPackage => ({ system: system.id, manager: 'winget', name, ...(/\d/.test(version) ? { version } : {}), command: `winget pin remove --id ${id} --exact` }),
  )
  return { tools, problems: [], held }
}

export type ExtraTools = Record<string, Known>

// reads the copies of the module in the profile, because winget lists only its own tools, and only the outdated ones
export async function windowsManaged(host: Host, system: System, provisioning: Provisioning, extra: ExtraTools, registries: Registries): Promise<InstalledTool[]> {
  if (provisioning.bin === undefined) return []
  const bin = await host.windows?.linuxPath(provisioning.bin)
  if (bin === undefined) return []
  const tools: InstalledTool[] = []
  for (const name of Object.keys(provisioning.desired).sort((a, b) => a.localeCompare(b))) {
    const file = join(bin, `${name}.exe`)
    if (!existsSync(file)) continue
    const known = [extra, CATALOG].find((entries) => Object.hasOwn(entries, name))?.[name]
    // reads the version in the file first, because a run of a Windows program from WSL is slow
    const build = await readGoBuild(file)
    const version = await installedVersion(host, file, known, build?.version)
    const tool: InstalledTool = { system: system.id, name, source: 'direct', path: managedPath(provisioning, name) ?? file, ...(version ? { version } : {}) }
    try {
      const latest = await newest(name, tool.version, known, build?.module, registries)
      if (latest) Object.assign(tool, { latest: latest.version, url: latest.url })
    } catch (error) {
      tool.note = message(error)
    }
    tools.push(tool)
  }
  return tools
}
