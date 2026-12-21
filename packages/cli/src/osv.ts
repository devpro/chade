import type { Finding, Severity } from '@chade/daemon'
import { packageKey } from './merge.js'

// configures osv-scanner (verified with 2.7.1) with artifact plugins plus javascript/packagejson for global npm installs,
// excluding default lockfile plugins because repository lock files belong to code scanning in IstarCI
export const OSV_PLUGINS = ['artifact', 'javascript/packagejson', 'sbom']

// marks osv-scanner exit code 1 for vulnerabilities found (distinct from 127 error)
export const OSV_FOUND = 1

export interface OsvInput {
  // lists directories scanned recursively with osv-scanner plugins
  folders: string[]
  // lists generated CycloneDX files for folder-only caches such as NuGet
  lists: string[]
  // skips downloading OSV databases, failing any ecosystem absent locally
  offline: boolean
}

export function osvArgs(input: OsvInput): string[] {
  return [
    'scan',
    'source',
    '--format',
    'json',
    '--all-packages',
    // ignores .gitignore rules because node_modules and .terraform are gitignored yet are the scan targets
    '--no-ignore',
    '--allow-no-lockfiles',
    // downloads OSV databases locally so installed package lists never leave the machine
    '--offline-vulnerabilities',
    ...(input.offline ? [] : ['--download-offline-databases']),
    '--x-no-default-plugins',
    ...OSV_PLUGINS.flatMap((plugin) => ['--x-plugins', plugin]),
    ...input.lists.flatMap((list) => ['-L', list]),
    ...(input.folders.length > 0 ? ['-r', ...input.folders] : []),
  ]
}

// disables the baseimage plugin so layer identifiers are never sent to an external server
const NO_BASE_IMAGE = ['--x-disable-plugins', 'baseimage']

// handles osv-scanner exit code 128 on package-less images such as busybox
const OSV_NO_PACKAGE = 128

export function osvFoundNoPackage(code: number, stderr: string): boolean {
  return code === OSV_NO_PACKAGE && stderr.includes('No package sources found') && !stderr.includes('Error during extraction')
}

// builds osv-scanner args for a tagged Docker image or an exported archive of an untagged image
export function osvImageArgs(image: string, archive: boolean, offline: boolean): string[] {
  return ['scan', 'image', '--format', 'json', '--offline-vulnerabilities', ...(offline ? [] : ['--download-offline-databases']), ...NO_BASE_IMAGE, ...(archive ? ['--archive'] : []), image]
}

// extracts an image's package list without matching (verified with 2.7.1) to avoid reloading multi-GB databases per image
export function osvImageListArgs(image: string, archive: boolean): string[] {
  return ['scan', 'image', '--format', 'json', '--offline-vulnerabilities', '--all-packages', ...NO_BASE_IMAGE, '--x-disable-plugins', 'vulnmatch/osvlocal', ...(archive ? ['--archive'] : []), image]
}

// builds args to match a CycloneDX package list, updating local databases unless disabled
export function osvListArgs(list: string, update: boolean): string[] {
  return ['scan', 'source', '--format', 'json', '--all-packages', '--allow-no-lockfiles', '--offline-vulnerabilities', ...(update ? ['--download-offline-databases'] : []), '--x-no-default-plugins', '--x-plugins', 'sbom', '-L', list]
}

// extracts missing database names from stderr because osv-scanner still exits with vulnerability code on missing DBs
export function osvMissing(stderr: string): string[] {
  return [...new Set([...stderr.matchAll(/could not load db for (.{1,40}?) ecosystem/g)].map((match) => match[1]))]
}

// maps an ecosystem string to its shared OSV database name (for example Debian:12 and Debian:13 share Debian)
export function osvDatabase(ecosystem: string): string {
  return ecosystem.split(':')[0]
}

// represents one extracted image package, naming OS packages by their source package
export interface OsvListed {
  ecosystem: string
  name: string
  version: string
  purl?: string
}

export function readOsvListed(text: string): OsvListed[] {
  const output = JSON.parse(text) as OsvOutput
  return (output.results ?? []).flatMap((result) =>
    (result.packages ?? []).map(({ package: { ecosystem, name, version, purl } }) => ({ ecosystem, name, version, ...(purl ? { purl } : {}) })),
  )
}

// normalizes Ubuntu:24.04 and Ubuntu:24.04:LTS to one lookup key across image and list scans
export function osvKey(pkg: OsvListed): string {
  return JSON.stringify([pkg.ecosystem.replace(/:LTS$/, ''), pkg.name, pkg.version])
}

// builds a CycloneDX purl for list matching using source package names for deb/apk, returning undefined for rpm where list matching loses findings
export function osvListPurl(pkg: OsvListed): string | undefined {
  if (!pkg.purl || pkg.purl.startsWith('pkg:rpm/')) return undefined
  if (!/^pkg:(deb|apk)\//.test(pkg.purl)) return pkg.purl
  const distro = /[?&](distro=[^&]+)/.exec(pkg.purl)?.[1]
  if (!distro) return undefined
  const version = encodeURIComponent(pkg.version).replaceAll('%3A', ':')
  return `${pkg.purl.split('/', 2).join('/')}/${encodeURIComponent(pkg.name)}@${version}?${distro}`
}

// serializes image packages into one CycloneDX list keeping raw names and versions unescaped
export function osvList(packages: OsvListed[]): string {
  const components = packages.map((pkg, index) => ({ type: 'library', 'bom-ref': String(index), name: pkg.name, version: pkg.version, purl: osvListPurl(pkg) }))
  return JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, components })
}

// parses list-match JSON into findings keyed by package, retaining packages with zero findings
export function readOsvMatches(text: string): Map<string, Finding[]> {
  const output = JSON.parse(text) as OsvOutput
  return new Map((output.results ?? []).flatMap((result) => (result.packages ?? []).map((entry) => [osvKey(entry.package), findingsOf(entry)] as const)))
}

// represents findings and packages read from one lock file, binary, package.json or list
export interface OsvSource {
  path: string
  // holds each read package's normalized purl key matching merge.ts
  packages: string[]
  findings: Finding[]
}

interface OsvEvent {
  introduced?: string
  fixed?: string
}

interface OsvRecord {
  id: string
  aliases?: string[]
  summary?: string
  details?: string
  database_specific?: { severity?: string; cwe_ids?: string[] }
  affected?: { package?: { name?: string; ecosystem?: string }; ranges?: { events?: OsvEvent[] }[] }[]
}

interface OsvPackage {
  package: { name: string; version: string; ecosystem: string; purl?: string }
  groups?: { ids: string[]; aliases?: string[]; max_severity?: string }[]
  vulnerabilities?: OsvRecord[]
}

interface OsvOutput {
  results?: { source: { path: string }; packages?: OsvPackage[] }[]
}

export function readOsvOutput(text: string): OsvSource[] {
  const output = JSON.parse(text === '' ? '{}' : text) as OsvOutput
  return (output.results ?? []).map((result) => ({
    path: result.source.path,
    packages: (result.packages ?? []).map(({ package: { ecosystem, name, version, purl } }) => packageKey(purl, ecosystem, name, version)),
    findings: (result.packages ?? []).flatMap(findingsOf),
  }))
}

// converts each osv-scanner advisory group (combining aliases like GHSA and CVE) into one Finding
function findingsOf(entry: OsvPackage): Finding[] {
  const { name, version, ecosystem } = entry.package
  return (entry.groups ?? []).map((group) => {
    const records = (entry.vulnerabilities ?? []).filter((record) => group.ids.includes(record.id))
    const ids = [...new Set([...group.ids, ...(group.aliases ?? []), ...records.flatMap((record) => record.aliases ?? [])])]
    const main = records[0]
    const fixed = fixedVersion(records, name, version)
    return {
      ecosystem,
      package: name,
      version,
      ids,
      summary: main?.summary ?? main?.details?.split('\n')[0] ?? '',
      severity: severityOf(group.max_severity, records),
      ...(fixed === undefined ? {} : { fixed }),
      malicious: ids.some((id) => id.startsWith('MAL-')) || records.some((record) => record.database_specific?.cwe_ids?.includes('CWE-506')),
      tools: ['osv-scanner'],
    }
  })
}

// derives severity from CVSS score when present, falling back to GitHub database severity for advisories without CVSS
export function severityOf(score: string | undefined, records: OsvRecord[]): Severity {
  const value = score ? Number(score) : Number.NaN
  if (Number.isFinite(value) && value > 0) {
    if (value >= 9) return 'critical'
    if (value >= 7) return 'high'
    if (value >= 4) return 'medium'
    return 'low'
  }
  const level = records.map((record) => record.database_specific?.severity?.toLowerCase()).find(Boolean)
  if (level === 'moderate') return 'medium'
  return level === 'critical' || level === 'high' || level === 'medium' || level === 'low' ? level : 'unknown'
}

// finds the lowest fixed version above the installed version across advisory ranges
function fixedVersion(records: OsvRecord[], name: string, version: string): string | undefined {
  const fixes = records
    .flatMap((record) => record.affected ?? [])
    .filter((affected) => affected.package?.name?.toLowerCase() === name.toLowerCase())
    .flatMap((affected) => affected.ranges ?? [])
    .flatMap((range) => range.events ?? [])
    .map((event) => event.fixed)
    .filter((fixed): fixed is string => fixed !== undefined && compareVersions(fixed, version) > 0)
  return fixes.toSorted(compareVersions)[0]
}

// compares ecosystem version strings numerically, ordering releases before their pre-releases
export function compareVersions(a: string, b: string): number {
  const split = (text: string) => {
    const [release, ...pre] = text.replace(/^v/, '').split('-')
    return { numbers: release.split(/[.+]/).map((part) => Number.parseInt(part, 10) || 0), pre: pre.join('-') }
  }
  const left = split(a)
  const right = split(b)
  for (let index = 0; index < Math.max(left.numbers.length, right.numbers.length); index++) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0)
    if (difference !== 0) return Math.sign(difference)
  }
  if (left.pre === right.pre) return 0
  if (left.pre === '') return 1
  if (right.pre === '') return -1
  return left.pre < right.pre ? -1 : 1
}

// maps ecosystems to purl types so one CycloneDX list can hold mixed ecosystems
const PURL_TYPES: Record<string, string> = { NuGet: 'nuget', npm: 'npm', PyPI: 'pypi', Go: 'golang' }

export interface Listed {
  ecosystem: keyof typeof PURL_TYPES
  name: string
  version: string
}

export function purlOf(pkg: Listed): string {
  const name = pkg.ecosystem === 'npm' ? pkg.name.replace(/^@/, '%40') : pkg.name
  return `pkg:${PURL_TYPES[pkg.ecosystem]}/${name}@${pkg.version}`
}

// formats purls as CycloneDX 1.5 (.cdx.json), the one format osv-scanner, trivy and grype all accept
export function cycloneDx(purls: string[]): string {
  const components = purls.map((purl, index) => {
    const at = purl.lastIndexOf('@')
    const path = purl.slice(0, at).replace(/^pkg:[^/]+\//, '')
    return { type: 'library', 'bom-ref': String(index), name: decodeURIComponent(path), version: purl.slice(at + 1), purl }
  })
  return JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, components })
}

// ─── The size of the output ────────────────────────────────────────────────

interface Affected {
  package?: { name?: string }
  ranges?: { events?: OsvEvent[] }[]
}

// skips bulky unused advisory sections while streaming osv-scanner JSON
const DROPPED = new Set(['references', 'credits', 'upstream', 'related'])

// buffers an indented advisory array until the matching closing indentation line arrives
interface Block {
  indent: string
  key: string
  lines: string[]
  found: Affected[]
}

const closes = (line: string, text: string): boolean => line === text || line === `${text},`

// accumulates lines for an advisory entry and retains only entries mentioning the current package
function addLine(block: Block, line: string, name: string): void {
  if (block.key !== 'affected') return
  block.lines.push(line)
  // detects the end of one entry object indented two spaces inside the list
  if (!closes(line, `${block.indent}  }`)) return
  const entry = JSON.parse(block.lines.join('\n').replace(/,$/, '')) as Affected
  block.lines = []
  if (entry.package?.name?.toLowerCase() !== name) return
  block.found.push({ package: { name: entry.package.name }, ranges: (entry.ranges ?? []).map(({ events }) => ({ events })) })
}

function openedBy(line: string): Block | undefined {
  const opened = /^(\s*)"(\w+)": \[$/.exec(line)
  if (!opened || (opened[2] !== 'affected' && !DROPPED.has(opened[2]))) return undefined
  return { indent: opened[1], key: opened[2], lines: [], found: [] }
}

// tracks the current package name as osv-scanner streams each package before its advisories
function nameReader(): (line: string) => string {
  let name = ''
  let named = true
  return (line) => {
    if (/^\s*"package": \{$/.test(line)) named = false
    const value = named ? undefined : /^\s*"name": (".*"),?$/.exec(line)?.[1]
    if (value) {
      name = (JSON.parse(value) as string).toLowerCase()
      named = true
    }
    return name
  }
}

// filters streamed osv-scanner JSON line by line to keep only entries for the scanned package,
// because osv-scanner repeats every affected distro package per advisory and can output hundreds of megabytes per image
export function osvFilter(): (line: string) => string | undefined {
  const readName = nameReader()
  let name = ''
  let block: Block | undefined
  return (raw) => {
    const line = raw.trimEnd()
    if (!block) {
      block = openedBy(line)
      if (block) return undefined
      name = readName(line)
      return line
    }
    if (!closes(line, `${block.indent}]`)) {
      addLine(block, line, name)
      return undefined
    }
    const { indent, key, found } = block
    block = undefined
    return `${indent}"${key}": ${JSON.stringify(found)}${line.endsWith(',') ? ',' : ''}`
  }
}
