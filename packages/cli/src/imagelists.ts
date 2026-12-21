import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OsvListed } from './osv.js'

// caches osv-scanner package lists per immutable image ID, never caching findings so every scan uses fresh advisory databases

interface KeptList {
  format: number
  image: string
  scanner: string
  version: string
  packages: OsvListed[]
}

// bumps to invalidate cached image package lists whenever the stored schema or extraction changes
const FORMAT = 1

const fileOf = (folder: string, image: string): string => join(folder, `${image.replace(/^sha256:/, '')}.json`)

function isPackage(value: unknown): value is OsvListed {
  if (typeof value !== 'object' || value === null) return false
  const { ecosystem, name, version, purl } = value as Record<string, unknown>
  return typeof ecosystem === 'string' && typeof name === 'string' && typeof version === 'string' && (purl === undefined || typeof purl === 'string')
}

// returns a cached package list only when scanner name, version and format match, forcing a re-read otherwise
export async function readKept(folder: string, image: string, scanner: string, version: string): Promise<OsvListed[] | undefined> {
  // skips the cache when scanner version is unknown, because two unknown versions may differ
  if (version === 'unknown') return undefined
  try {
    const kept = JSON.parse(await readFile(fileOf(folder, image), 'utf8')) as KeptList
    const same = kept.format === FORMAT && kept.image === image && kept.scanner === scanner && kept.version === version
    return same && Array.isArray(kept.packages) && kept.packages.every(isPackage) ? kept.packages : undefined
  } catch {
    return undefined
  }
}

// persists an image package list best-effort, because write failures merely cause a re-read next scan
export async function keepList(folder: string, image: string, scanner: string, version: string, packages: OsvListed[]): Promise<void> {
  const value: KeptList = { format: FORMAT, image, scanner, version, packages }
  const file = fileOf(folder, image)
  const temp = `${file}.${process.pid}.tmp`
  try {
    await mkdir(folder, { recursive: true })
    // writes atomically via a temporary file so an interrupted scan never leaves a truncated cache entry
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 })
    await rename(temp, file)
  } catch {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

// deletes cached lists for images no longer in Docker while preserving unrelated files in the folder
export async function dropLists(folder: string, images: string[]): Promise<void> {
  const held = new Set(images.map((image) => fileOf(folder, image)))
  for (const name of await readdir(folder).catch(() => [])) {
    if (/^[0-9a-z]+\.json(\.\d+\.tmp)?$/.test(name) && !held.has(join(folder, name))) await rm(join(folder, name), { force: true }).catch(() => undefined)
  }
}
