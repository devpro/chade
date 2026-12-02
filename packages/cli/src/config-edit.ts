import { posix, win32 } from 'node:path'
import { isMap, isScalar, isSeq, parseDocument, Scalar, type Document, type Node, type YAMLMap, type YAMLSeq } from 'yaml'
import { parseConfig } from './config.js'
import { expandHome } from './paths.js'

// A list of the configuration: what its values are, and what a custom entry carries besides its name.
interface ListKey {
  values: 'paths' | 'names' | 'patterns'
  entry?: 'command' | 'github'
  // writes the list one value per line, because paths and custom entries are long
  block: boolean
}

const SCALARS = ['store', 'machine', 'daily', 'scan.unusedDays'] as const

// The keys that chade config changes, the one place that lists them.
export const CONFIG_KEYS = [
  'store',
  'machine',
  'daily',
  'linux.files',
  'linux.inventories',
  'linux.repos',
  'windows.files',
  'windows.inventories',
  'windows.repos',
  'redact',
  'cleanup',
  'scan.unusedDays',
  'scan.skip',
  'inventory.skip',
  'inventory.tools',
  'provisioning.linux.profiles',
  'provisioning.windows.profiles',
]

// The sections that unset also removes whole.
const SECTIONS = new Set(['linux', 'windows', 'scan', 'inventory', 'provisioning'])

function listKey(key: string): ListKey | undefined {
  const system = /^(linux|windows)\.(files|inventories|repos)$/.exec(key)
  if (system) return system[2] === 'inventories' ? { values: 'names', entry: 'command', block: false } : { values: 'paths', block: true }
  if (/^provisioning\.(linux|windows)\.profiles$/.test(key) || key === 'scan.skip') return { values: 'names', block: false }
  if (key === 'redact') return { values: 'patterns', block: true }
  if (key === 'cleanup') return { values: 'names', entry: 'command', block: true }
  if (key === 'inventory.skip') return { values: 'paths', block: true }
  if (key === 'inventory.tools') return { values: 'names', entry: 'github', block: true }
  return undefined
}

export interface EditContext {
  home: string
  // the folder that a relative path is read from
  cwd: string
}

export interface ListChange {
  text: string
  changed: string[]
  unchanged: string[]
}

function knownKey(key: string): void {
  if (!CONFIG_KEYS.includes(key)) throw new Error(`${key} is not a key of the configuration, expected one of ${CONFIG_KEYS.join(', ')}`)
}

function listOf(key: string): ListKey {
  knownKey(key)
  const found = listKey(key)
  if (!found) throw new Error(`${key} is not a list, chade config set gives its value`)
  return found
}

function isWindowsPath(value: string): boolean {
  return /^([A-Za-z]:[\\/]|%[^%]+%)/.test(value)
}

// writes a Linux path from the home with ~, as the documentation does, and reads a relative path from the current folder
export function normalizePath(value: string, context: EditContext): string {
  if (isWindowsPath(value)) return value
  // resolves with the rules of the current folder, so that a Windows folder gives a Windows path
  const paths = context.cwd.startsWith('/') ? posix : win32
  const absolute = value.startsWith('~') ? value : paths.resolve(context.cwd, value)
  if (absolute === context.home) return '~'
  if (absolute.startsWith(`${context.home}/`)) return `~/${absolute.slice(context.home.length + 1)}`
  return absolute
}

function readDocument(text: string): Document {
  const document = parseDocument(text)
  if (document.errors.length > 0) throw new Error(document.errors[0].message)
  document.contents ??= document.createNode({}) as unknown as typeof document.contents
  if (!isMap(document.contents)) throw new Error('the configuration is not a YAML mapping')
  return document
}

// makes each parent of the key a mapping, because an empty section such as "linux:" reads as null
function parentMap(document: Document, path: string[]): YAMLMap {
  let map = document.contents as YAMLMap
  for (const part of path.slice(0, -1)) {
    const child = map.get(part, true)
    if (isMap(child)) {
      map = child
      continue
    }
    const created = document.createNode({}) as YAMLMap
    map.set(part, created)
    map = created
  }
  return map
}

// checks the result with the parser of every command, so that a change never leaves a configuration that chade refuses
function finish(document: Document, home: string): string {
  // keeps each flow list on one line, as chade init writes it
  const text = document.toString({ lineWidth: 0, flowCollectionPadding: false })
  parseConfig(text, home)
  return text
}

function entryName(item: unknown): string | undefined {
  if (isScalar(item)) return String(item.value)
  if (isMap(item)) {
    const name = item.get('name')
    return typeof name === 'string' ? name : undefined
  }
  return undefined
}

function sameValue(list: ListKey, a: string, b: string, home: string): boolean {
  return list.values === 'paths' ? expandHome(a, home) === expandHome(b, home) : a === b
}

function newNode(document: Document, list: ListKey, value: string, extra: string | undefined): Node {
  if (list.entry && extra !== undefined) return document.createNode({ name: value, [list.entry]: extra }) as Node
  const node = document.createNode(value) as unknown as Scalar
  // keeps the backslashes of a Windows path as they are, as the documentation writes them
  if (list.values === 'paths' && isWindowsPath(value)) node.type = Scalar.QUOTE_SINGLE
  return node
}

export interface AddOptions {
  command?: string
  github?: string
}

// gives the command or the repository of a custom entry, and refuses an option that the list does not take
function extraOf(list: ListKey, key: string, values: string[], options: AddOptions): string | undefined {
  if (options.command !== undefined && list.entry !== 'command') throw new Error(`--command applies to a custom entry of the inventories or of cleanup, not to ${key}`)
  if (options.github !== undefined && list.entry !== 'github') throw new Error(`--github applies to inventory.tools, not to ${key}`)
  if (list.entry === 'github' && options.github === undefined) throw new Error('a tool of inventory.tools needs --github, its repository, owner/name')
  const extra = list.entry === 'command' ? options.command : options.github
  if (extra !== undefined && values.length > 1) throw new Error(`--${list.entry} applies to one ${key} entry at a time`)
  return extra
}

// finds a value, or a custom entry by its name
function indexOf(items: unknown[], list: ListKey, value: string, home: string): number {
  return items.findIndex((item) => {
    const name = entryName(item)
    return name !== undefined && sameValue(list, name, value, home)
  })
}

// adds values to a list, and leaves a value already there as it is
export function addToConfig(text: string, key: string, values: string[], options: AddOptions, context: EditContext): ListChange {
  const list = listOf(key)
  if (values.length === 0) throw new Error(`no value to add to ${key}`)
  const extra = extraOf(list, key, values, options)
  const document = readDocument(text)
  const path = key.split('.')
  const parent = parentMap(document, path)
  const current = parent.get(path.at(-1), true)
  const seq = isSeq(current) ? current : (document.createNode([]) as unknown as YAMLSeq)
  if (!isSeq(current)) parent.set(path.at(-1), seq)
  const changed: string[] = []
  const unchanged: string[] = []
  for (const raw of values) {
    const value = list.values === 'paths' ? normalizePath(raw, context) : raw
    if (indexOf(seq.items, list, value, context.home) !== -1) {
      unchanged.push(value)
      continue
    }
    seq.items.push(newNode(document, list, value, extra))
    changed.push(value)
  }
  if (list.block || extra !== undefined) seq.flow = false
  if (seq.items.length === 0) seq.flow = true
  return { text: finish(document, context.home), changed, unchanged }
}

// removes values from a list, by their value or, for a custom entry, by its name
export function removeFromConfig(text: string, key: string, values: string[], context: EditContext): ListChange {
  const list = listOf(key)
  if (values.length === 0) throw new Error(`no value to remove from ${key}`)
  const document = readDocument(text)
  const seq = document.getIn(key.split('.'), true)
  const changed: string[] = []
  const unchanged: string[] = []
  for (const raw of values) {
    const value = list.values === 'paths' ? normalizePath(raw, context) : raw
    const index = isSeq(seq) ? indexOf(seq.items, list, value, context.home) : -1
    if (index === -1) {
      unchanged.push(value)
      continue
    }
    ;(seq as { items: unknown[] }).items.splice(index, 1)
    changed.push(value)
  }
  if (isSeq(seq) && seq.items.length === 0) seq.flow = true
  return { text: finish(document, context.home), changed, unchanged }
}

// gives a value to a key, or replaces the whole of a list with the names given
export function setInConfig(text: string, key: string, values: string[], context: EditContext): string {
  knownKey(key)
  const document = readDocument(text)
  const path = key.split('.')
  const list = listKey(key)
  if (list) {
    if (list.entry === 'github') throw new Error('a tool of inventory.tools has a repository, chade config add inventory.tools <name> --github <owner/name> adds one')
    const items = values.map((value) => newNode(document, list, list.values === 'paths' ? normalizePath(value, context) : value, undefined))
    const seq = document.createNode([]) as unknown as YAMLSeq
    seq.items.push(...items)
    seq.flow = !list.block || items.length === 0
    parentMap(document, path).set(path.at(-1), seq)
    return finish(document, context.home)
  }
  if (values.length !== 1) throw new Error(`${key} takes one value`)
  parentMap(document, path).set(path.at(-1), scalarValue(key as (typeof SCALARS)[number], values[0], context))
  return finish(document, context.home)
}

function scalarValue(key: (typeof SCALARS)[number], value: string, context: EditContext): string | number | boolean {
  if (key === 'daily') {
    if (value !== 'true' && value !== 'false') throw new Error('daily is true or false')
    return value === 'true'
  }
  if (key === 'scan.unusedDays') {
    if (!/^\d+$/.test(value)) throw new Error('scan.unusedDays is a whole number of days, 1 or more')
    return Number(value)
  }
  if (key === 'store') return normalizePath(value, context)
  return value
}

function listLine(item: unknown): string {
  if (isScalar(item)) return String(item.value)
  if (!isMap(item)) return String(item)
  const extra = item.get('command') ?? item.get('github')
  return `${String(item.get('name'))}, ${String(extra)}`
}

// gives the value of a key as YAML, undefined when it is not set
export function getFromConfig(text: string, key: string): string | undefined {
  if (!SECTIONS.has(key)) knownKey(key)
  const node = readDocument(text).getIn(key.split('.'), true) as Node | undefined
  if (node === undefined || node === null) return undefined
  if (isScalar(node)) return String(node.value)
  // prints a list one value per line, a custom entry with what it runs
  if (isSeq(node)) {
    return node.items.map(listLine).join('\n')
  }
  return String(node).trimEnd()
}

// removes a key, or a whole section, and tells whether it was there
export function unsetInConfig(text: string, key: string, context: EditContext): { text: string; removed: boolean } {
  if (key === 'store') throw new Error('store is required, chade config set store <path> changes it')
  if (!SECTIONS.has(key)) knownKey(key)
  const document = readDocument(text)
  const path = key.split('.')
  if (!document.hasIn(path)) return { text, removed: false }
  document.deleteIn(path)
  return { text: finish(document, context.home), removed: true }
}
