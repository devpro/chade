import type { Stats } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { posix } from 'node:path'
import type { Finding, Place } from '@chade/daemon'
import type { Incident } from './config.js'
import type { Run } from './exec.js'
import { readGoBuild } from './gobinary.js'
import { labelOf, type Side, type Target } from './places.js'

// finds what a publisher released or what was installed during an incident,
// because a stolen release pipeline gives signed artifacts that no vulnerability database names

const DAY_MS = 24 * 3600 * 1000

// reads each day as a whole day of UTC, so that every machine of an organization finds the same
export function dateWithin(incident: Incident, dates: number[]): number | undefined {
  const from = Date.parse(incident.from)
  const end = incident.to === undefined ? Infinity : Date.parse(incident.to) + DAY_MS
  return dates.find((date) => date >= from && date < end)
}

// compares whole segments, with or without the host, so that hashicorp never matches hashicorp-tools
export function publishedBy(publisher: string, name: string): boolean {
  const wanted = publisher.toLowerCase()
  const full = name.toLowerCase()
  return [full, full.slice(full.indexOf('/') + 1)].some((one) => one === wanted || one.startsWith(`${wanted}/`))
}

// names what is on the disk by the host and the path of its publisher
interface Artifact {
  ecosystem: 'Terraform' | 'Go' | 'Docker'
  name: string
  version: string
  // holds the dates of its build and of its install, as far as the disk or Docker keeps them
  dates: number[]
}

function findingsOf(incidents: Incident[], artifact: Artifact): Finding[] {
  return incidents.flatMap((incident): Finding[] => {
    const date = dateWithin(incident, artifact.dates)
    if (date === undefined || !incident.publishers.some((publisher) => publishedBy(publisher, artifact.name))) return []
    const period = incident.to === undefined ? `since ${incident.from}` : `from ${incident.from} to ${incident.to}`
    return [
      {
        ecosystem: artifact.ecosystem,
        package: artifact.name,
        version: artifact.version,
        ids: [incident.id],
        summary: `Built or installed on ${new Date(date).toISOString().slice(0, 10)}, during an incident of its publisher ${period}`,
        severity: 'high',
        malicious: false,
        tools: [],
        incident: incident.reference === undefined ? {} : { reference: incident.reference },
      },
    ]
  })
}

// reads both dates, because an archive keeps the date of the build in mtime while the creation of the file is the install
function datesOf(info: Stats): number[] {
  return [info.birthtimeMs, info.mtimeMs].filter((date) => date > 0)
}

const names = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [])).sort((a, b) => a.localeCompare(b))

// ─── Terraform providers ───────────────────────────────────────────────────

// reads <host>/<namespace>/<type>/<version>/<platform>, the layout of .terraform/providers and of the plugin cache
async function providersIn(folder: string): Promise<Artifact[]> {
  let paths = (await names(folder)).filter((host) => host.includes('.')).map((host) => [host])
  for (let level = 1; level < 5; level++) {
    const deeper = await Promise.all(paths.map(async (path) => (await names(posix.join(folder, ...path))).map((name) => [...path, name])))
    paths = deeper.flat()
  }
  const found: Artifact[] = []
  for (const path of paths) {
    const platform = posix.join(folder, ...path)
    for (const file of (await names(platform)).filter((name) => name.startsWith('terraform-provider-'))) {
      const info = await stat(posix.join(platform, file)).catch(() => undefined)
      if (info?.isFile()) found.push({ ecosystem: 'Terraform', name: path.slice(0, 3).join('/'), version: path[3], dates: datesOf(info) })
    }
  }
  return found
}

async function checkProviders(side: Side, incidents: Incident[], targets: Target[]): Promise<void> {
  for (const { place, folder } of targets) {
    if (folder === undefined) continue
    const local = await side.local(folder)
    const terraform = posix.basename(local.replaceAll('\\', '/')) === '.terraform'
    if (!terraform && place.kind !== 'cache') continue
    for (const artifact of await providersIn(terraform ? posix.join(local, 'providers') : local)) place.findings.push(...findingsOf(incidents, artifact))
  }
}

// ─── Programs ──────────────────────────────────────────────────────────────

// lists the folders of the programs, those of the packages of the distribution and of winget included
async function programFolders(side: Side): Promise<string[]> {
  const { home, join } = side
  const go = [join((await side.env('GOPATH')) ?? join(home, 'go'), 'bin'), await side.env('GOBIN')]
  if (side.windows) {
    const localAppData = await side.env('LOCALAPPDATA')
    const winget = localAppData && join(localAppData, 'Microsoft', 'WinGet', 'Packages')
    const packages = winget ? (await names(await side.local(winget))).map((name) => join(winget, name)) : []
    return [...go, ...packages].filter((folder) => folder !== undefined)
  }
  // leaves out the programs of Windows, which its own side reads, and the links of snap
  const path = ((await side.env('PATH')) ?? '').split(':').filter((folder) => folder.startsWith('/') && !folder.startsWith('/mnt/') && !folder.startsWith('/snap/'))
  return [...go, '/usr/local/bin', join(home, '.local', 'bin'), ...path].filter((folder) => folder !== undefined)
}

// reads the program and never runs it, as it may be the malicious one, so a build that gives no release has no version
async function programsIn(folder: string, incidents: Incident[], seen: Set<string>): Promise<Artifact[]> {
  const found: Artifact[] = []
  for (const name of await names(folder)) {
    const file = await realpath(posix.join(folder, name)).catch(() => undefined)
    if (file === undefined || seen.has(file)) continue
    seen.add(file)
    const info = await stat(file).catch(() => undefined)
    // looks at the dates first, because reading every program of /usr/bin in full takes long
    if (!info?.isFile() || !incidents.some((incident) => dateWithin(incident, datesOf(info)) !== undefined)) continue
    const build = await readGoBuild(file)
    if (build) found.push({ ecosystem: 'Go', name: build.module, version: build.version ?? '', dates: datesOf(info) })
  }
  return found
}

async function checkPrograms(side: Side, incidents: Incident[], targets: Target[]): Promise<Target[]> {
  const added: Target[] = []
  const seen = new Set<string>()
  for (const folder of new Set(await programFolders(side))) {
    const findings = (await programsIn(await side.local(folder), incidents, seen)).flatMap((artifact) => findingsOf(incidents, artifact))
    if (findings.length === 0) continue
    const known = targets.find((one) => one.place.path === folder)
    if (known) known.place.findings.push(...findings)
    else added.push({ place: { system: side.system.id, kind: 'machine', label: labelOf(side, folder), path: folder, packages: 0, findings, notes: [], tools: [] } })
  }
  return added
}

// adds the findings to the places read, and gives the folders of programs that the scanners do not read
export async function checkTargets(side: Side, incidents: Incident[], targets: Target[]): Promise<Target[]> {
  if (incidents.length === 0) return []
  await checkProviders(side, incidents, targets)
  return checkPrograms(side, incidents, targets)
}

// ─── Images ────────────────────────────────────────────────────────────────

// gives the full name of an image, as Docker leaves out docker.io and library
export function imageName(name: string): { name: string; version: string } {
  const tag = name.lastIndexOf(':')
  const [path, version] = tag > name.lastIndexOf('/') ? [name.slice(0, tag), name.slice(tag + 1)] : [name, '']
  const first = path.split('/')[0]
  if (path.includes('/') && (/[.:]/.test(first) || first === 'localhost')) return { name: path, version }
  return { name: path.includes('/') ? `docker.io/${path}` : `docker.io/library/${path}`, version }
}

// reads the build of each image and its last pull, and gives the reason when Docker gives no date
export async function checkImages(run: Run, incidents: Incident[], places: Place[]): Promise<string | undefined> {
  if (incidents.length === 0 || places.length === 0) return undefined
  const result = await run('docker', ['image', 'inspect', '--format', '{{.Id}}|{{json .Created}}|{{json .Metadata.LastTagTime}}', ...places.map((place) => place.path)])
  const lines = result.stdout.split('\n').filter((line) => line.includes('|'))
  if (lines.length === 0) {
    const reason = result.stderr.trim().split('\n')[0] || `exit code ${result.code}`
    return `the dates of the images cannot be read: ${reason}`
  }
  for (const line of lines) {
    const [id, ...dates] = line.trim().split('|')
    const place = places.find((one) => one.path === id)
    if (!place || place.label.startsWith('<none>')) continue
    const read = dates.map((date) => Date.parse(date.replaceAll('"', ''))).filter((date) => date > 0)
    for (const name of place.label.split(', ')) place.findings.push(...findingsOf(incidents, { ecosystem: 'Docker', ...imageName(name), dates: read }))
  }
  return undefined
}
