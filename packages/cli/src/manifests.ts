import { posix } from 'node:path'
import { isCompose, isDockerfile, type DependencyKind } from '@chade/daemon'
import { parse } from 'yaml'

// parses direct dependencies from git-tracked manifests as plain text without running repository tools

export interface Declared {
  kind: DependencyKind
  file: string
  name: string
  // holds the exact locked version or the lowest version allowed by the range
  current: string
  // holds the declared range when no lock file gives an exact version
  range?: string
  command?: (latest: string) => string | undefined
  replace?: (latest: string) => string
}

// reads a git-tracked file as UTF-8 text, returning undefined when unreadable
export type ReadText = (file: string) => Promise<string | undefined>

// matches shell-safe single tokens so copyable update commands never allow injection
const PLAIN = /^(?!-)[\w./@-]+$/
const EXACT = /^v?\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?$/
const RANGE = /^[\^~]?v?(\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?)$/

const IGNORED = new Set(['node_modules', 'fixtures', 'testdata', 'vendor'])

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsed(text: string | undefined, read: (text: string) => unknown): Record<string, unknown> {
  if (text === undefined) return {}
  try {
    const value = read(text)
    return isObject(value) ? value : {}
  } catch {
    return {}
  }
}

const json = (text: string): unknown => JSON.parse(text.replace(/^﻿/, ''))

function field(value: Record<string, unknown>, name: string): Record<string, unknown> {
  const found = Object.hasOwn(value, name) ? value[name] : undefined
  return isObject(found) ? found : {}
}

// ─── npm ───────────────────────────────────────────────────────────────────

const GROUPS = ['dependencies', 'devDependencies', 'optionalDependencies']

// lists ancestor folder prefixes from a file's folder up to the root ''
function ancestors(folder: string): string[] {
  const found = [folder]
  for (let at = folder; at !== ''; ) {
    at = at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : ''
    found.push(at)
  }
  return found
}

const inFolder = (folder: string, name: string): string => (folder === '' ? name : `${folder}/${name}`)
const folderOf = (file: string): string => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '')

interface Lock {
  kind: 'npm' | 'pnpm' | 'yarn'
  folder: string
  content: Record<string, unknown>
}

const LOCKS: { name: string; kind: Lock['kind']; read?: (text: string) => unknown }[] = [
  { name: 'package-lock.json', kind: 'npm', read: json },
  { name: 'pnpm-lock.yaml', kind: 'pnpm', read: (text) => parse(text) as unknown },
  { name: 'yarn.lock', kind: 'yarn' },
]

async function lockOf(folder: string, tracked: Set<string>, read: ReadText, known: Map<string, Lock>): Promise<Lock | undefined> {
  for (const at of ancestors(folder)) {
    for (const { name, kind, read: content } of LOCKS) {
      const file = inFolder(at, name)
      if (!tracked.has(file)) continue
      const lock = known.get(file) ?? { kind, folder: at, content: content ? parsed(await read(file), content) : {} }
      known.set(file, lock)
      return lock
    }
  }
  return undefined
}

// relativizes a folder path beneath its enclosing lock file directory
const underLock = (lock: Lock, folder: string): string => (lock.folder === '' ? folder : folder.slice(lock.folder.length + 1))

// walks up hoisted node_modules entries in package-lock.json from the owning folder
function npmLocked(lock: Lock, own: string, name: string): unknown {
  const packages = field(lock.content, 'packages')
  const entry = ancestors(own)
    .map((at) => field(packages, inFolder(at, `node_modules/${name}`)))
    .find((one) => one.link === true || one.version !== undefined)
  return entry?.link === true ? undefined : entry?.version
}

function pnpmLocked(lock: Lock, own: string, name: string): unknown {
  const importer = field(field(lock.content, 'importers'), own === '' ? '.' : own)
  const version = GROUPS.map((group) => field(field(importer, group), name).version).find((one) => one !== undefined)
  // strips pnpm peer dependency suffixes appended in parentheses after the version
  return typeof version === 'string' ? version.split('(')[0] : undefined
}

// resolves the installed version of a dependency from the nearest enclosing lock file
function lockedVersion(lock: Lock, folder: string, name: string): string | undefined {
  if (lock.kind === 'yarn') return undefined
  const own = underLock(lock, folder)
  const version = lock.kind === 'npm' ? npmLocked(lock, own, name) : pnpmLocked(lock, own, name)
  return typeof version === 'string' && EXACT.test(version) ? version : undefined
}

function npmCommand(lock: Lock | undefined, folder: string, name: string): Declared['command'] {
  if (lock?.kind !== 'npm') return undefined
  const own = underLock(lock, folder)
  if (own !== '' && !PLAIN.test(own)) return undefined
  const workspace = own === '' ? '' : ` --workspace=${own}`
  return (latest) => `npm install ${name}@${latest}${workspace}`
}

// extracts one registry-backed npm dependency, returning undefined for non-registry specs
function npmDependency(file: string, name: string, range: unknown, lock: Lock | undefined): Declared | undefined {
  if (typeof range !== 'string') return undefined
  const folder = folderOf(file)
  // skips workspace:, file:, git and URL specs that do not come from an npm registry
  const locked = lock && !/[:/]/.test(range) ? lockedVersion(lock, folder, name) : undefined
  const current = locked ?? RANGE.exec(range)?.[1]
  if (current === undefined) return undefined
  return { kind: 'npm', file, name, current, ...(locked === undefined ? { range } : {}), command: npmCommand(lock, folder, name) }
}

async function npmDependencies(files: string[], tracked: Set<string>, read: ReadText): Promise<Declared[]> {
  const manifests = new Map<string, Record<string, unknown>>()
  for (const file of files.filter((one) => posix.basename(one) === 'package.json')) manifests.set(file, parsed(await read(file), json))
  // skips workspace packages defined within the same repository
  const own = new Set([...manifests.values()].map((manifest) => manifest.name))
  const locks = new Map<string, Lock>()
  const found: Declared[] = []
  for (const [file, manifest] of manifests) {
    const lock = await lockOf(folderOf(file), tracked, read, locks)
    const named = GROUPS.flatMap((group) => Object.entries(field(manifest, group))).filter(([name]) => !own.has(name))
    found.push(...named.flatMap(([name, range]) => npmDependency(file, name, range, lock) ?? []))
  }
  return found
}

// returns true when an npm range already permits installing version
export function accepts(range: string, version: string): boolean {
  const lowest = RANGE.exec(range)?.[1]
  if (lowest === undefined || !/^[\^~]/.test(range)) return false
  const [left, right] = [lowest.split('.'), version.split('.')]
  // locks the first non-zero segment for ^ ranges and major.minor for ~ ranges
  const kept = range.startsWith('~') ? 2 : left.slice(0, 2).findIndex((part) => part !== '0') + 1 || 3
  return left.slice(0, kept).every((part, index) => part === right[index])
}

// parses registry entries from .npmrc keyed by setting name
export function npmRegistries(text: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*((?:@[\w.~-]+:)?registry)\s*=\s*(\S+)/.exec(line)
    if (match) found.set(match[1], match[2])
  }
  return found
}

// ─── NuGet ─────────────────────────────────────────────────────────────────

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(String.raw`\s${name}\s*=\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]
}

// extracts NuGet PackageReference/PackageVersion entries whether version is an attribute or child element
export function nugetReferences(text: string): { name: string; version: string }[] {
  const found: { name: string; version: string }[] = []
  const content = text.replace(/<!--[\s\S]*?-->/g, '')
  for (const match of content.matchAll(/<(PackageReference|PackageVersion|GlobalPackageReference)(\s[^>]*)>/g)) {
    const tag = match[2]
    const name = attribute(tag, 'Include') ?? attribute(tag, 'Update')
    let version = attribute(tag, 'Version') ?? attribute(tag, 'VersionOverride')
    if (version === undefined && !tag.trimEnd().endsWith('/')) {
      const end = content.indexOf(`</${match[1]}>`, match.index)
      version = end < 0 ? undefined : /<Version>\s*([^<\s]+)\s*<\/Version>/.exec(content.slice(match.index, end))?.[1]
    }
    // skips MSBuild properties and floating versions that require MSBuild evaluation
    if (name !== undefined && version !== undefined && EXACT.test(version)) found.push({ name, version })
  }
  return found
}

// returns true when nuget.config leaves nuget.org as the unmapped default package source
export function usesNugetOrg(text: string): boolean {
  if (/<packageSourceMapping[\s>]/i.test(text)) return false
  return !/<clear\s*\/>/i.test(text) || /api\.nuget\.org/i.test(text)
}

async function nugetDependencies(files: string[], read: ReadText): Promise<Declared[]> {
  const found: Declared[] = []
  for (const file of files.filter((one) => /\.(?:cs|fs|vb)proj$/i.test(one) || /^directory\.(?:packages|build)\.(?:props|targets)$/i.test(posix.basename(one)))) {
    const project = /proj$/i.test(file)
    for (const { name, version } of nugetReferences((await read(file)) ?? '')) {
      const plain = project && PLAIN.test(file) && PLAIN.test(name)
      found.push({
        kind: 'nuget',
        file,
        name,
        current: version,
        command: plain ? (latest) => `dotnet add ${file} package ${name} --version ${latest}` : undefined,
        replace: project ? undefined : (latest) => `Version="${latest}"`,
      })
    }
  }
  return found
}

// ─── Images ────────────────────────────────────────────────────────────────

// extracts base image references from a Dockerfile while excluding earlier build stage aliases
export function dockerfileImages(text: string): string[] {
  const stages = new Set<string>()
  const found: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const words = line.trim().split(/\s+/)
    if (words[0]?.toUpperCase() !== 'FROM') continue
    const rest = words.slice(1).filter((word) => !word.startsWith('--'))
    if (rest[0] && !stages.has(rest[0].toLowerCase())) found.push(rest[0])
    if (rest[1]?.toUpperCase() === 'AS' && rest[2]) stages.add(rest[2].toLowerCase())
  }
  return found
}

// extracts image references from a compose file while skipping services built locally
export function composeImages(text: string): string[] {
  const services = field(parsed(text, (value) => parse(value) as unknown), 'services')
  return Object.values(services).flatMap((service) => (isObject(service) && service.build === undefined && typeof service.image === 'string' ? [service.image] : []))
}

async function imageDependencies(files: string[], read: ReadText): Promise<Declared[]> {
  const found: Declared[] = []
  for (const file of files) {
    const name = posix.basename(file)
    if (!isDockerfile(name) && !isCompose(name)) continue
    const text = (await read(file)) ?? ''
    const images = isCompose(name) ? composeImages(text) : dockerfileImages(text)
    for (const image of new Set(images)) found.push({ kind: 'image', file, name: image, current: image })
  }
  return found
}

// ─── Terraform ─────────────────────────────────────────────────────────────

// extracts public Terraform registry providers from .terraform.lock.hcl
export function terraformProviders(text: string): { name: string; version: string }[] {
  return [...text.matchAll(/^provider "registry\.terraform\.io\/([^"]+)" \{\s*version\s*=\s*"([^"]+)"/gm)].map((match) => ({ name: match[1], version: match[2] }))
}

async function terraformDependencies(files: string[], read: ReadText): Promise<Declared[]> {
  const found: Declared[] = []
  for (const file of files.filter((one) => posix.basename(one) === '.terraform.lock.hcl')) {
    for (const { name, version } of terraformProviders((await read(file)) ?? '')) {
      found.push({ kind: 'terraform', file, name, current: version, command: () => 'terraform init -upgrade' })
    }
  }
  return found
}

// leaves out the files of others and the data of tests, which say nothing about the repository itself
export function ownFiles(tracked: string[]): string[] {
  return tracked.filter((file) => !file.split('/').some((part) => IGNORED.has(part)))
}

export async function dependenciesOf(tracked: string[], read: ReadText): Promise<Declared[]> {
  const files = ownFiles(tracked)
  const found = [...(await npmDependencies(files, new Set(tracked), read)), ...(await nugetDependencies(files, read)), ...(await imageDependencies(files, read)), ...(await terraformDependencies(files, read))]
  // deduplicates dependencies listed in multiple sections of the same manifest
  const unique = new Map(found.map((one) => [`${one.kind}\n${one.file}\n${one.name}\n${one.current}`, one]))
  return [...unique.values()]
}
