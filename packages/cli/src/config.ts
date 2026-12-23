import { isAbsolute, join, resolve } from 'node:path'
import { parse } from 'yaml'
import { INVENTORIES, type Kind } from './inventories.js'
import { expandHome, isSegment } from './paths.js'

export interface CustomInventory {
  name: string
  command: string
}

export interface SystemConfig {
  files: string[]
  inventories: (string | CustomInventory)[]
  repos: string[]
}

export const SCAN_PARTS = ['packages', 'images', 'updates'] as const

export type ScanPart = (typeof SCAN_PARTS)[number]

export interface ScanConfig {
  // defines days without commits, edits or installs before repository folders count as unused
  unusedDays: number
  // lists scan parts to skip, such as images on a machine without Docker
  skip: ScanPart[]
}

export const DEFAULT_SCAN: ScanConfig = { unusedDays: 30, skip: [] }

export interface InventoryConfig {
  // lists repositories or folders excluded from chade inventory
  skip: string[]
  // defines extra tools outside chade's built-in catalog
  tools: { name: string; github: string }[]
}

export interface ComplianceConfig {
  // adds patterns of images to the official ones
  images: string[]
  // gives the only base images accepted, the images above when empty
  baseImages: string[]
  // lists repositories, or folders in or above them, left out of the rules
  skip: string[]
}

// names the API that an organization shares its incidents, its exceptions and its settings with
export interface OrganizationConfig {
  url: string
  // holds the path of the token, which never lies in the configuration
  tokenFile?: string
}

export interface ProvisioningConfig {
  linux?: { profiles: string[] }
  windows?: { profiles: string[] }
}

// describes a period during which the releases of a publisher are not safe, such as after a breach that has no CVE
export interface Incident {
  id: string
  // names an owner, such as hashicorp, or one of its projects, with or without the host
  publishers: string[]
  // gives the first and the last day, YYYY-MM-DD, the last one absent while the incident is open
  from: string
  to?: string
  reference?: string
}

export interface Config {
  // stays absent when no store is configured, as only snapshot, diff and provision require one
  store?: string
  machine?: string
  linux?: SystemConfig
  windows?: SystemConfig
  redact: string[]
  // holds only the settings given, as the defaults come after those of an organization
  scan?: Partial<ScanConfig>
  inventory?: InventoryConfig
  compliance?: ComplianceConfig
  // enables daily background jobs in the web server unless explicitly set to false
  daily?: boolean
  provisioning?: ProvisioningConfig
  incidents?: Incident[]
  organization?: OrganizationConfig
}

// points editors and yamlctl to the published JSON Schema via the YAML header comment
export const SCHEMA_URL = 'https://cdn.jsdelivr.net/npm/@devprofr/chade/schema/config.schema.json'

// lists allowed top-level config keys matching the schema, keeping cleanup ignored so older configs load until unset
export const TOP_KEYS = ['store', 'machine', 'linux', 'windows', 'redact', 'cleanup', 'scan', 'inventory', 'compliance', 'daily', 'provisioning', 'incidents', 'organization']

export function configPath(env: NodeJS.ProcessEnv, home: string): string {
  return env.CHADE_CONFIG ?? join(home, '.chade', 'config.yml')
}

export function parseConfig(text: string, home: string): Config {
  const raw: unknown = parse(text) ?? {}
  if (!isObject(raw)) throw new Error('the configuration is not a YAML mapping')
  checkKeys(raw, TOP_KEYS, 'the configuration')
  const store = parseStore(raw.store, home)
  if (raw.machine !== undefined && (typeof raw.machine !== 'string' || !isSegment(raw.machine))) {
    throw new Error('machine is a folder name made of letters, digits, dots, dashes and underscores')
  }
  const redact = stringList(raw.redact, 'redact')
  for (const key of redact) {
    try {
      new RegExp(key)
    } catch {
      throw new Error(`redact key ${key} is not a valid regular expression`)
    }
  }
  return {
    ...(store === undefined ? {} : { store }),
    machine: raw.machine as string | undefined,
    linux: parseSystem(raw.linux, 'linux'),
    windows: parseSystem(raw.windows, 'windows'),
    redact,
    ...(raw.scan === undefined || raw.scan === null ? {} : { scan: parseScan(raw.scan) }),
    ...(raw.inventory === undefined || raw.inventory === null ? {} : { inventory: parseInventory(raw.inventory) }),
    ...(raw.compliance === undefined || raw.compliance === null ? {} : { compliance: parseCompliance(raw.compliance) }),
    ...(raw.daily === undefined || raw.daily === null ? {} : { daily: parseDaily(raw.daily) }),
    ...(raw.provisioning === undefined || raw.provisioning === null ? {} : { provisioning: parseProvisioning(raw.provisioning) }),
    ...(raw.incidents === undefined || raw.incidents === null ? {} : { incidents: parseIncidents(raw.incidents) }),
    ...(raw.organization === undefined || raw.organization === null ? {} : { organization: parseOrganizationConfig(raw.organization) }),
  }
}

function parseStore(raw: unknown, home: string): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string' || raw === '') throw new Error('store is the path of a git repository, or of a folder in one, that snapshots are written to')
  const store = expandHome(raw, home)
  if (!isAbsolute(store)) throw new Error(`store ${raw} is not an absolute path`)
  return resolve(store)
}

// gives the store of a command that writes or reads snapshots
export function requireStore(config: Config): string {
  if (config.store === undefined) throw new Error('the configuration names no store, chade config set store <path> names one')
  return config.store
}

function parseProvisioning(raw: unknown): ProvisioningConfig {
  if (!isObject(raw)) throw new Error('provisioning is a mapping of linux and windows')
  checkKeys(raw, ['linux', 'windows'], 'provisioning')
  const found: ProvisioningConfig = {}
  for (const kind of ['linux', 'windows'] as const) {
    const section = raw[kind]
    if (section === undefined || section === null) continue
    if (!isObject(section)) throw new Error(`provisioning.${kind} is a mapping of profiles`)
    checkKeys(section, ['profiles'], `provisioning.${kind}`)
    const profiles = stringList(section.profiles, `provisioning.${kind}.profiles`)
    // accepts only the form of a Puppet class name, because each profile becomes a class of the module
    for (const profile of profiles) if (!/^[a-z][a-z0-9_]*$/.test(profile)) throw new Error(`provisioning.${kind}.profiles: ${profile} is not a name of lower-case letters, digits and underscores`)
    found[kind] = { profiles: [...new Set(profiles)] }
  }
  return found
}

// refuses a day that does not exist, such as 2026-02-30, which Date.parse would read as another one
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function parseOrganizationConfig(raw: unknown): OrganizationConfig {
  if (!isObject(raw)) throw new Error('organization is a mapping of url and tokenFile')
  checkKeys(raw, ['url', 'tokenFile'], 'organization')
  const { url, tokenFile } = raw
  if (typeof url !== 'string' || !URL.canParse(url)) throw new Error('organization.url is the address of the API of the organization')
  const { protocol, hostname, username, password, search, hash } = new URL(url)
  // refuses HTTP to another machine, because the token would cross the network as it is
  if (protocol !== 'https:' && !(protocol === 'http:' && LOOPBACK.has(hostname))) throw new Error('organization.url starts with https://, http:// being for this machine only')
  if (username || password || search || hash) throw new Error('organization.url holds no user, password, query nor fragment')
  if (tokenFile !== undefined && (typeof tokenFile !== 'string' || !/^([/~]|[A-Za-z]:[\\/])/.test(tokenFile))) throw new Error('organization.tokenFile is an absolute path, or one that starts with ~')
  // ends without a slash, because each route starts with one
  let base = url
  while (base.endsWith('/')) base = base.slice(0, -1)
  return { url: base, ...(tokenFile === undefined ? {} : { tokenFile }) }
}

export function parseIncidents(raw: unknown): Incident[] {
  const ids = new Set<string>()
  return list(raw, 'incidents').map((entry) => {
    if (!isObject(entry) || typeof entry.id !== 'string' || !isSegment(entry.id)) throw new Error('incidents: an incident has an id, made of letters, digits, dots, dashes and underscores')
    const { id, from, to, reference } = entry
    const where = `incidents: ${id}`
    checkKeys(entry, ['id', 'publishers', 'from', 'to', 'reference'], where)
    if (ids.has(id)) throw new Error(`${where} is there twice`)
    ids.add(id)
    const publishers = stringList(entry.publishers, `${where}: publishers`)
    if (publishers.length === 0) throw new Error(`${where} names no publisher`)
    for (const publisher of publishers) {
      if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(publisher)) throw new Error(`${where}: ${publisher} is not a publisher, such as hashicorp or registry.terraform.io/hashicorp`)
    }
    if (!isDay(from)) throw new Error(`${where}: from is a day, YYYY-MM-DD`)
    if (to !== undefined && !isDay(to)) throw new Error(`${where}: to is a day, YYYY-MM-DD`)
    if (to !== undefined && to < from) throw new Error(`${where}: to is before from`)
    // accepts only a web address, because the page makes a link of it
    if (reference !== undefined && (typeof reference !== 'string' || !/^https?:\/\/\S+$/.test(reference))) throw new Error(`${where}: reference is an http or https address`)
    return { id, publishers, from, ...(to === undefined ? {} : { to }), ...(reference === undefined ? {} : { reference }) }
  })
}

function parseDaily(raw: unknown): boolean {
  if (typeof raw !== 'boolean') throw new Error('daily is true or false')
  return raw
}

export function parseInventory(raw: unknown): InventoryConfig {
  if (!isObject(raw)) throw new Error('inventory is a mapping of skip and tools')
  checkKeys(raw, ['skip', 'tools'], 'inventory')
  const tools = list(raw.tools, 'inventory.tools').map((entry) => {
    if (!isObject(entry) || typeof entry.name !== 'string' || typeof entry.github !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(entry.github)) {
      throw new Error('inventory.tools: a tool has a name, and github is its repository, owner/name')
    }
    return { name: entry.name, github: entry.github }
  })
  return { skip: stringList(raw.skip, 'inventory.skip'), tools }
}

function parseCompliance(raw: unknown): ComplianceConfig {
  if (!isObject(raw)) throw new Error('compliance is a mapping of images, baseImages and skip')
  checkKeys(raw, ['images', 'baseImages', 'skip'], 'compliance')
  const patterns = (key: 'images' | 'baseImages'): string[] => {
    const found = stringList(raw[key], `compliance.${key}`)
    // refuses a tag, because it would match no image, as the name alone is compared
    for (const one of found) if (!/^[\w.*-]+(?::\d+(?=\/))?(?:\/[\w.*-]+)*$/.test(one)) throw new Error(`compliance.${key}: ${one} is not the name of an image without its tag, such as node or ghcr.io/owner/*`)
    return found
  }
  return { images: patterns('images'), baseImages: patterns('baseImages'), skip: stringList(raw.skip, 'compliance.skip') }
}

export function parseScan(raw: unknown): Partial<ScanConfig> {
  if (!isObject(raw)) throw new Error('scan is a mapping of unusedDays and skip')
  checkKeys(raw, ['unusedDays', 'skip'], 'scan')
  const unusedDays = raw.unusedDays ?? undefined
  if (unusedDays !== undefined && (typeof unusedDays !== 'number' || !Number.isInteger(unusedDays) || unusedDays < 1)) throw new Error('scan.unusedDays is a whole number of days, 1 or more')
  const skip = stringList(raw.skip, 'scan.skip')
  for (const part of skip) {
    if (!(SCAN_PARTS as readonly string[]).includes(part)) throw new Error(`scan.skip: ${part} is not one of ${SCAN_PARTS.join(', ')}`)
  }
  return { ...(unusedDays === undefined ? {} : { unusedDays }), ...(raw.skip === undefined || raw.skip === null ? {} : { skip: skip as ScanPart[] }) }
}

function parseSystem(raw: unknown, kind: Kind): SystemConfig | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isObject(raw)) throw new Error(`${kind} is a mapping of files, inventories and repos`)
  checkKeys(raw, ['files', 'inventories', 'repos'], kind)
  const files = stringList(raw.files, `${kind}.files`)
  for (const file of files) {
    const valid = kind === 'linux' ? /^[/~]/.test(file) : /^([A-Za-z]:[\\/]|%[^%]+%)/.test(file)
    if (!valid) throw new Error(`${kind}.files: ${file} is not an absolute path`)
  }
  const known = INVENTORIES[kind].map((inventory) => inventory.name)
  const names = new Set<string>()
  const inventories = list(raw.inventories, `${kind}.inventories`).map((entry): string | CustomInventory => {
    if (typeof entry === 'string') {
      if (!known.includes(entry)) throw new Error(`${kind}.inventories: ${entry} is not one of ${known.join(', ')}, and a custom one needs a name and a command`)
      names.add(entry)
      return entry
    }
    if (!isObject(entry) || typeof entry.name !== 'string' || typeof entry.command !== 'string') {
      throw new Error(`${kind}.inventories: a custom inventory is a mapping with a name and a command`)
    }
    if (!isSegment(entry.name) || [...known, 'git-repos'].includes(entry.name) || names.has(entry.name)) {
      throw new Error(`${kind}.inventories: ${entry.name} must be a unique file name, different from the built-in ones`)
    }
    names.add(entry.name)
    return { name: entry.name, command: entry.command }
  })
  return { files, inventories, repos: stringList(raw.repos, `${kind}.repos`) }
}

// generates the initial config YAML with one section per detected system kind in order
export function initialConfig(store: string | undefined, kinds: Kind[]): string {
  const lines = [`# yaml-language-server: $schema=${SCHEMA_URL}`, '# chade configuration, changed with chade config, documented on the Docs page of chade ui']
  if (store !== undefined) lines.push(`store: ${store}`)
  for (const kind of (['linux', 'windows'] as const).filter((known) => kinds.includes(known))) {
    lines.push(
      `${kind}:`,
      `  # chade discover --add adds the files and the folders of repositories found, chade config add ${kind}.files <path> one file`,
      '  files: []',
      `  inventories: [${INVENTORIES[kind].map((inventory) => inventory.name).join(', ')}]`,
      '  repos: []',
    )
  }
  lines.push('redact: []', '')
  return lines.join('\n')
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkKeys(raw: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw new Error(`${where} has an unknown key ${key}, expected one of ${allowed.join(', ')}`)
  }
}

function list(raw: unknown, where: string): unknown[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error(`${where} is a list`)
  return raw
}

function stringList(raw: unknown, where: string): string[] {
  const items = list(raw, where)
  if (items.some((item) => typeof item !== 'string')) throw new Error(`${where} is a list of strings`)
  return items as string[]
}
