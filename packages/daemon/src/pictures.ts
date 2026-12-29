import { lstat, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { ChangedFile } from './changes.js'
import type { Git } from './history.js'

// holds one side of a changed image, named so that the container images of a scan are never confused with it
export interface Picture {
  side: 'before' | 'after'
  // holds the bytes as a data URL, because an img element cannot send the token that the server asks for
  url?: string
  // says why the image is not there
  error?: string
}

const TYPES: Record<string, string> = { '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' }

// caps the size, because the page holds the whole image as text
const MAX_MEGABYTES = 20
const MAX_BYTES = MAX_MEGABYTES * 1024 * 1024
const TOO_LARGE = `The image is larger than ${MAX_MEGABYTES} MB.`

// gives undefined for a file that is no image, and for a nested repository, whose path ends with a slash
const typeOf = (path: string): string | undefined => (path.endsWith('/') ? undefined : TYPES[extname(path).toLowerCase()])

async function readBlob(git: Git, name: string): Promise<Buffer> {
  const size = await git(['cat-file', '-s', name])
  if (size.code !== 0) throw new Error((size.stderr || size.stdout).trim().split('\n')[0])
  if (Number(size.stdout) > MAX_BYTES) throw new Error(TOO_LARGE)
  const blob = await git(['cat-file', 'blob', name], 'base64')
  if (blob.code !== 0) throw new Error(blob.stderr.trim().split('\n')[0])
  return Buffer.from(blob.stdout, 'base64')
}

async function readWorkingFile(file: string): Promise<Buffer> {
  // never follows a link, which can lead out of the repository
  const facts = await lstat(file)
  if (!facts.isFile()) throw new Error('The image is not a regular file.')
  if (facts.size > MAX_BYTES) throw new Error(TOO_LARGE)
  return readFile(file)
}

async function readSide(side: Picture['side'], path: string, read: () => Promise<Buffer>): Promise<Picture[]> {
  const type = typeOf(path)
  if (type === undefined) return []
  try {
    return [{ side, url: `data:${type};base64,${(await read()).toString('base64')}` }]
  } catch (error) {
    return [{ side, error: error instanceof Error ? error.message : String(error) }]
  }
}

// reads a changed image before and after its change, and nothing for a file that is no image.
// Expects a file from the list of git, so that its path reaches nothing else.
export async function readPictures(git: Git, folder: string, target: string, file: ChangedFile): Promise<Picture[]> {
  const from = file.from ?? file.path
  const readBefore = (): Promise<Buffer> => {
    if (target === 'staged') return readBlob(git, `HEAD:${from}`)
    return readBlob(git, target === 'unstaged' ? `:0:${from}` : `${target}^1:${from}`)
  }
  const readAfter = (): Promise<Buffer> => {
    if (target === 'unstaged' || target === 'untracked') return readWorkingFile(join(folder, file.path))
    return readBlob(git, target === 'staged' ? `:0:${file.path}` : `${target}:${file.path}`)
  }
  const [before, after] = await Promise.all([
    file.status === 'A' ? [] : readSide('before', from, readBefore),
    file.status === 'D' ? [] : readSide('after', file.path, readAfter),
  ])
  // gives one image when only the name or the mode of the file changed
  if (before[0]?.url !== undefined && before[0].url === after[0]?.url) return after
  return [...before, ...after]
}
