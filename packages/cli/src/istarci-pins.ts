import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import type { IstarciCheck } from '@chade/daemon'
import { parse } from 'yaml'

// compares the binaries that IstarCI pins with the sha256 of the reviewed data of the module, and never trusts a sha256 because it is on the disk

export interface Reviewed {
  tool: string
  version: string
}

export interface IstarciSystem {
  // the configuration of IstarCI, as its system writes the path
  config: string
  // gives the path that chade reads for a path of the system, because WSL reads the files of Windows through /mnt
  read: (path: string) => Promise<string>
  windows: boolean
  // the folder of the tools of Puppet, as its system writes the path
  bin: string
  reviewed: Map<string, Reviewed>
  // the tools that the module installs
  managed: Set<string>
}

const mapping = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

// maps each sha256 of the module to its tool and version for one platform: the assets, the binaries in the archives, and cosign
export function reviewedBinaries(module: string, platform: string): Map<string, Reviewed> {
  const data = mapping(parse(module))
  const found = new Map<string, Reviewed>()
  for (const key of ['workstation::checksums', 'workstation::binary_checksums']) {
    for (const [tool, versions] of Object.entries(mapping(data[key]))) {
      for (const [version, assets] of Object.entries(mapping(versions))) {
        const sha256 = mapping(assets)[platform]
        if (typeof sha256 === 'string') found.set(sha256.toLowerCase(), { tool, version })
      }
    }
  }
  const version = data['workstation::cosign::version']
  const cosign = mapping(data['workstation::cosign::sha256'])[`cosign-${platform}${platform.startsWith('windows') ? '.exe' : ''}`]
  if (typeof version === 'string' && typeof cosign === 'string') found.set(cosign.toLowerCase(), { tool: 'cosign', version })
  return found
}

// finds each pair of binary and sha256, wherever the configuration puts it: the checks, the jobs of a pipeline
export function pinsOf(config: string): { binary: string; sha256: string }[] {
  const pins: { binary: string; sha256: string }[] = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk)
    if (typeof value !== 'object' || value === null) return
    const { binary, sha256 } = value as Record<string, unknown>
    if (typeof binary === 'string' && typeof sha256 === 'string') pins.push({ binary, sha256: sha256.toLowerCase() })
    Object.values(value).forEach(walk)
  }
  walk(parse(config))
  return pins
}

async function sha256Of(path: string): Promise<string | undefined> {
  try {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    return hash.digest('hex')
  } catch {
    return undefined
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

const label = (one: Reviewed | undefined): string => (one ? `${one.tool} ${one.version}` : 'a sha256 that the module does not know')

type Note = IstarciCheck['notes'][number]
type Pin = { binary: string; sha256: string }

// compares the file with the pin, and both with the module, because IstarCI refuses a file that differs from its pin
function shaNote(pin: Pin, actual: string | undefined, system: IstarciSystem, known: boolean): Note | undefined {
  const pinned = system.reviewed.get(pin.sha256)
  const installed = actual === undefined ? undefined : system.reviewed.get(actual)
  if (actual === undefined) return { level: 'warning', text: `${pin.binary} does not exist, and IstarCI refuses to run it` }
  if (actual !== pin.sha256 && installed) {
    return { level: 'warning', text: `${pin.binary} is ${label(installed)}, and the configuration pins ${label(pinned)}, so IstarCI refuses it. The sha256 of ${label(installed)} in the module is ${actual}` }
  }
  if (actual !== pin.sha256 && known) return { level: 'warning', text: `${pin.binary} matches no version that the module knows, so IstarCI refuses it, and its sha256 must not be pinned` }
  if (actual !== pin.sha256) return { level: 'warning', text: `${pin.binary} differs from its pin, so IstarCI refuses it` }
  if (!pinned && known) return { level: 'warning', text: `${pin.binary} matches no version that the module knows: its pin comes from no reviewed release` }
  return undefined
}

// tells when IstarCI runs another copy than the one of Puppet, because Puppet checks only its own copy on each run
async function copyNote(pin: Pin, tool: string, system: IstarciSystem): Promise<Note | undefined> {
  const managed = system.windows ? `${system.bin}\\${tool}.exe` : `${system.bin}/${tool}`
  const same = system.windows ? managed.toLowerCase() === pin.binary.toLowerCase() : managed === pin.binary
  if (!system.managed.has(tool) || same || !(await exists(await system.read(managed)))) return undefined
  return { level: 'tip', text: `Puppet does not manage ${pin.binary}, which IstarCI runs, and Puppet checks ${managed} on each run` }
}

async function pinNotes(pin: Pin, system: IstarciSystem, known: Set<string>): Promise<Note[]> {
  // checks the path first, because IstarCI refuses a path that is not absolute, ~ included, before it reads the file
  if (!(system.windows ? win32 : posix).isAbsolute(pin.binary)) return [{ level: 'warning', text: `${pin.binary} is not an absolute path, so IstarCI refuses it` }]
  const tool = (pin.binary.split(/[\\/]/).at(-1) ?? '').replace(/\.exe$/i, '')
  const actual = await sha256Of(await system.read(pin.binary))
  const notes = [shaNote(pin, actual, system, known.has(tool)), await copyNote(pin, tool, system)]
  return notes.filter((note): note is Note => note !== undefined)
}

// returns nothing without a configuration of IstarCI, because IstarCI is optional
export async function checkIstarci(system: IstarciSystem): Promise<IstarciCheck | undefined> {
  const text = await readFile(await system.read(system.config), 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  let pins: Pin[]
  try {
    pins = pinsOf(text)
  } catch {
    return { config: system.config, notes: [{ level: 'warning', text: 'The configuration is not valid YAML' }] }
  }
  const known = new Set([...system.reviewed.values()].map((one) => one.tool))
  const notes: Note[] = []
  for (const pin of pins) notes.push(...(await pinNotes(pin, system, known)))
  return { config: system.config, notes }
}
