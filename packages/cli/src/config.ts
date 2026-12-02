import { isAbsolute, join, resolve } from 'node:path'
import { parse } from 'yaml'
import { STEP_NAMES } from './clean.js'
import { INVENTORIES, type Kind } from './inventories.js'
import { expandHome, isSegment } from './paths.js'

export interface CustomInventory {
  name: string
  command: string
}

export interface CustomStep {
  name: string
  command: string
}

export interface SystemConfig {
  files: string[]
  inventories: (string | CustomInventory)[]
  repos: string[]
}

export const SCAN_PARTS = ['packages', 'images'] as const

export type ScanPart = (typeof SCAN_PARTS)[number]

export interface ScanConfig {
  // Days without a commit, a change or an install after which a repository's installed folders are called unused.
  unusedDays: number
  // Parts chade scan leaves out, a machine without Docker for instance.
  skip: ScanPart[]
}

export const DEFAULT_SCAN: ScanConfig = { unusedDays: 30, skip: [] }

export interface InventoryConfig {
  // Repositories that the inventory leaves out, or folders of them.
  skip: string[]
  // Tools that the catalog of chade does not have.
  tools: { name: string; github: string }[]
}

export interface ProvisioningConfig {
  linux?: { profiles: string[] }
  windows?: { profiles: string[] }
}

export interface Config {
  store: string
  machine?: string
  linux?: SystemConfig
  windows?: SystemConfig
  redact: string[]
  cleanup: (string | CustomStep)[]
  // Absent when the configuration leaves the defaults.
  scan?: ScanConfig
  inventory?: InventoryConfig
  // The scan, the inventory and the report run once a day while the server of the web interface runs, unless false.
  daily?: boolean
  provisioning?: ProvisioningConfig
}

// The JSON Schema of the configuration, which an editor and yamlctl read from the first line of the file.
export const SCHEMA_URL = 'https://cdn.jsdelivr.net/npm/@devprofr/chade/schema/config.schema.json'

// The keys of the top level, which the schema also lists.
export const TOP_KEYS = ['store', 'machine', 'linux', 'windows', 'redact', 'cleanup', 'scan', 'inventory', 'daily', 'provisioning']

export function configPath(env: NodeJS.ProcessEnv, home: string): string {
  return env.CHADE_CONFIG ?? join(home, '.chade', 'config.yml')
}

export function parseConfig(text: string, home: string): Config {
  const raw: unknown = parse(text) ?? {}
  if (!isObject(raw)) throw new Error('the configuration is not a YAML mapping')
  checkKeys(raw, TOP_KEYS, 'the configuration')
  if (typeof raw.store !== 'string' || raw.store === '') throw new Error('store is required, the path of the git repository snapshots are written to')
  const store = expandHome(raw.store, home)
  if (!isAbsolute(store)) throw new Error(`store ${raw.store} is not an absolute path`)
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
    store: resolve(store),
    machine: raw.machine as string | undefined,
    linux: parseSystem(raw.linux, 'linux'),
    windows: parseSystem(raw.windows, 'windows'),
    redact,
    cleanup: parseCleanup(raw.cleanup),
    ...(raw.scan === undefined || raw.scan === null ? {} : { scan: parseScan(raw.scan) }),
    ...(raw.inventory === undefined || raw.inventory === null ? {} : { inventory: parseInventory(raw.inventory) }),
    ...(raw.daily === undefined || raw.daily === null ? {} : { daily: parseDaily(raw.daily) }),
    ...(raw.provisioning === undefined || raw.provisioning === null ? {} : { provisioning: parseProvisioning(raw.provisioning) }),
  }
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

function parseDaily(raw: unknown): boolean {
  if (typeof raw !== 'boolean') throw new Error('daily is true or false')
  return raw
}

function parseInventory(raw: unknown): InventoryConfig {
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

function parseScan(raw: unknown): ScanConfig {
  if (!isObject(raw)) throw new Error('scan is a mapping of unusedDays and skip')
  checkKeys(raw, ['unusedDays', 'skip'], 'scan')
  const unusedDays = raw.unusedDays ?? DEFAULT_SCAN.unusedDays
  if (typeof unusedDays !== 'number' || !Number.isInteger(unusedDays) || unusedDays < 1) throw new Error('scan.unusedDays is a whole number of days, 1 or more')
  const skip = stringList(raw.skip, 'scan.skip')
  for (const part of skip) {
    if (!(SCAN_PARTS as readonly string[]).includes(part)) throw new Error(`scan.skip: ${part} is not one of ${SCAN_PARTS.join(', ')}`)
  }
  return { unusedDays, skip: skip as ScanPart[] }
}

function parseCleanup(raw: unknown): (string | CustomStep)[] {
  const names = new Set<string>()
  const unique = (name: string): void => {
    if (names.has(name)) throw new Error(`cleanup: ${name} is listed twice`)
    names.add(name)
  }
  return list(raw, 'cleanup').map((entry): string | CustomStep => {
    if (typeof entry === 'string') {
      unique(entry)
      if (!STEP_NAMES.includes(entry)) throw new Error(`cleanup: ${entry} is not one of ${STEP_NAMES.join(', ')}, and a custom one needs a name and a command`)
      return entry
    }
    const name = isObject(entry) ? entry.name : undefined
    if (typeof name !== 'string') throw new Error('cleanup: a custom step is a mapping with a name and a command')
    unique(name)
    const step = entry as Record<string, unknown>
    if (typeof step.command !== 'string' || STEP_NAMES.includes(name)) {
      throw new Error(`cleanup: ${name} must have a command and a name different from the built-in ones`)
    }
    return { name, command: step.command }
  })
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

// A section for each system the run captures, in the order of the systems.
export function initialConfig(store: string, kinds: Kind[]): string {
  const lines = [`# yaml-language-server: $schema=${SCHEMA_URL}`, '# chade configuration, changed with chade config, documented on the Docs page of chade ui', `store: ${store}`]
  for (const kind of (['linux', 'windows'] as const).filter((known) => kinds.includes(known))) {
    lines.push(
      `${kind}:`,
      `  # chade discover --add adds the files and the folders of repositories found, chade config add ${kind}.files <path> one file`,
      '  files: []',
      `  inventories: [${INVENTORIES[kind].map((inventory) => inventory.name).join(', ')}]`,
      '  repos: []',
    )
  }
  lines.push('redact: []', `# chade clean runs the steps listed here, among ${STEP_NAMES.join(', ')}`, 'cleanup: []', '')
  return lines.join('\n')
}

function isObject(value: unknown): value is Record<string, unknown> {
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
