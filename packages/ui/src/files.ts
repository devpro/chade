import type { ChangedFile, FilePatch, Picture } from '@chade/daemon'
import { parseDiff } from './diff.js'
import { element, node } from './dom.js'

// limits initial rendering and expands on demand so huge diffs stay fast to render and scroll
const FILES_SHOWN = 500
const LINES_SHOWN = 10_000
// caps line length initially because minified files can contain multi-megabyte lines
const CHARACTERS_SHOWN = 2000

const STATUS: Record<string, string> = { A: 'added', C: 'added', D: 'deleted', R: 'renamed' }

// remembers expanded file lists across re-renders
const expanded = new Set<string>()

// renders the first slice of a file list with an on-demand button for the rest
export function fileItems<T>(id: string, files: T[], item: (file: T) => HTMLElement): HTMLElement[] {
  const list = node('ul', '', 'files index')
  const first = expanded.has(id) ? files.length : FILES_SHOWN
  list.append(...files.slice(0, first).map(item))
  if (files.length <= first) return [list]
  const more = node('button', `Show all ${files.length} files`, 'more')
  more.addEventListener('click', () => {
    expanded.add(id)
    list.append(...files.slice(first).map(item))
    more.remove()
  })
  return [list, more]
}

export const label = (file: { path: string; from?: string }): string => (file.from ? `${file.from} → ${file.path}` : file.path)

export function statusOf(letter: string): HTMLElement {
  const status = STATUS[letter] ?? 'modified'
  const created = node('span', status[0].toUpperCase(), `status ${status}`)
  created.title = status
  return created
}

export function counts(file: ChangedFile): HTMLElement[] {
  const created: HTMLElement[] = []
  if (file.additions) created.push(node('span', `+${file.additions}`, 'additions'))
  if (file.deletions) created.push(node('span', `−${file.deletions}`, 'deletions'))
  return created
}

// renders the file viewer header with a close button back to history
export function fileHead(close: () => void, ...content: HTMLElement[]): HTMLElement {
  const button = node('button', 'Close', 'close')
  button.title = 'Back to the history (Escape)'
  button.addEventListener('click', close)
  const head = node('div', '', 'diff-head')
  head.append(...content, button)
  return head
}

interface NumberedLine {
  kind: string
  text: string
  before?: number
  after?: number
}

// renders a line truncated when overly long, expanding the rest on demand
function lineText(text: string): HTMLElement {
  const created = node('span', text.slice(0, CHARACTERS_SHOWN), 'text')
  const left = text.length - CHARACTERS_SHOWN
  if (left <= 0) return created
  const more = node('button', `Show ${left.toLocaleString('en')} more characters`, 'line-rest')
  more.addEventListener('click', () => (created.textContent = text))
  created.append(more)
  return created
}

function lineOf(line: NumberedLine): HTMLElement {
  const created = node('div', '', `line ${line.kind}`)
  // omits the old line number column when rendering raw file content rather than a diff
  if (line.kind !== 'content') created.append(node('span', line.before === undefined ? '' : String(line.before), 'number'))
  created.append(node('span', line.after === undefined ? '' : String(line.after), 'number'))
  created.append(lineText(line.kind === 'note' ? String.raw`\ ${line.text}` : line.text))
  return created
}

function numbered(lines: NumberedLine[]): HTMLElement[] {
  const block = node('div', '', 'lines')
  const more = node('button', '', 'more')
  let shown = 0
  const next = (): void => {
    for (const line of lines.slice(shown, shown + LINES_SHOWN)) block.append(lineOf(line))
    shown = Math.min(shown + LINES_SHOWN, lines.length)
    const left = lines.length - shown
    if (left === 0) more.remove()
    else more.textContent = left > LINES_SHOWN ? `Show ${LINES_SHOWN.toLocaleString('en')} more lines of the ${left.toLocaleString('en')} left` : `Show the last ${left.toLocaleString('en')} lines`
  }
  more.addEventListener('click', next)
  next()
  return shown < lines.length ? [block, more] : [block]
}

// renders a file's unified patch lines or explains why no lines are shown
export function diffLines({ file, patch, pictures }: FilePatch): HTMLElement[] {
  if (file.binary && pictures) return []
  if (file.binary) return [node('p', 'Binary file, not shown.', 'empty')]
  const parsed = parseDiff(patch)
  // filters to matching paths when a file becomes a directory or symlink, falling back if git quoted special characters
  const own = parsed.filter((candidate) => candidate.path === file.path)
  const lines = (own.length > 0 ? own : parsed).flatMap((part) => part.lines)
  if (lines.length === 0) return [node('p', file.status === 'R' ? 'Renamed, with no change of content.' : 'No change of content.', 'empty')]
  return numbered(lines)
}

// loads an image before the page shows it, so that its height is known when the scroll position is restored
function loaded(picture: Picture, path: string): Promise<HTMLElement> {
  if (picture.url === undefined) return Promise.resolve(node('p', picture.error, 'empty'))
  // uses an img element for an SVG file too, because a browser runs no script and loads no other file in one
  const image = node('img') as HTMLImageElement
  image.alt = `${path}, ${picture.side} the change`
  return new Promise((resolve) => {
    image.addEventListener('load', () => resolve(image))
    image.addEventListener('error', () => resolve(node('p', 'The image cannot be read.', 'empty')))
    image.src = picture.url as string
  })
}

// renders a changed image, with the name of each side only when there are two
export async function pictureViews({ file, pictures = [] }: FilePatch): Promise<HTMLElement[]> {
  if (pictures.length === 0) return []
  const block = node('div', '', 'pictures')
  const images = await Promise.all(pictures.map((picture) => loaded(picture, file.path)))
  for (const [index, image] of images.entries()) {
    const figure = node('figure')
    if (pictures.length > 1) figure.append(node('figcaption', pictures[index].side === 'before' ? 'Before' : 'After'))
    figure.append(image)
    block.append(figure)
  }
  return [block]
}

// renders raw file content with line numbers
export function contentLines(content: string): HTMLElement[] {
  if (content === '') return [node('p', 'Empty file.', 'empty')]
  const lines = content.replace(/\n$/, '').split('\n')
  return numbered(lines.map((text, index) => ({ kind: 'content', text, after: index + 1 })))
}

const WIDTH_KEY = 'chade-history-width'
const SIDE_KEY = 'chade-side-width'
const MIN_SIDE = 120
const MIN_HISTORY = 240
const MIN_CHANGES = 320

// wires pointer and keyboard resizing for a shared column width persisted across visits, resetting on double click or Home
function draggable(bar: HTMLElement, variable: string, key: string, measured: () => HTMLElement, clamp: (width: number) => number): void {
  const workspace = bar.parentElement as HTMLElement
  const apply = (width: number | undefined): void => {
    if (width === undefined) {
      workspace.style.removeProperty(variable)
      localStorage.removeItem(key)
      return
    }
    const clamped = Math.round(clamp(width))
    workspace.style.setProperty(variable, `${clamped}px`)
    localStorage.setItem(key, String(clamped))
  }
  // restores persisted width on view entry so widths set on another page apply immediately
  const restore = (): void => {
    const kept = Number(localStorage.getItem(key))
    if (kept > 0) workspace.style.setProperty(variable, `${kept}px`)
    else workspace.style.removeProperty(variable)
  }
  restore()
  window.addEventListener('hashchange', restore)
  bar.addEventListener('pointerdown', (event) => {
    const start = event.clientX
    const width = measured().offsetWidth
    bar.setPointerCapture(event.pointerId)
    bar.classList.add('dragging')
    const move = (moved: PointerEvent): void => apply(width + moved.clientX - start)
    const stop = (): void => {
      bar.classList.remove('dragging')
      bar.removeEventListener('pointermove', move)
      bar.removeEventListener('pointerup', stop)
      bar.removeEventListener('pointercancel', stop)
    }
    bar.addEventListener('pointermove', move)
    bar.addEventListener('pointerup', stop)
    bar.addEventListener('pointercancel', stop)
    event.preventDefault()
  })
  bar.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') apply(measured().offsetWidth - 40)
    else if (event.key === 'ArrowRight') apply(measured().offsetWidth + 40)
    else if (event.key === 'Home') apply(undefined)
    else return
    event.preventDefault()
  })
  bar.addEventListener('dblclick', () => apply(undefined))
}

// wires the splitter between history (or open file) and the changes panel
export function resizable(barId: string, historyId: string, fileId: string): void {
  const bar = element(barId)
  const workspace = bar.parentElement as HTMLElement
  // measures whichever pane currently occupies the history slot
  const shown = (): HTMLElement => (element(historyId).hidden ? element(fileId) : element(historyId))
  // clamps width so both panes stay readable
  draggable(bar, '--history-width', WIDTH_KEY, shown, (width) => Math.max(MIN_HISTORY, Math.min(width, workspace.clientWidth - shown().offsetLeft - bar.offsetWidth - MIN_CHANGES)))
}

// wires the splitter between the side list and history to give long names more room
export function resizableSide(barId: string, sideId: string, historyId: string, fileId: string, detailId: string): void {
  const bar = element(barId)
  const side = element(sideId)
  const shown = (): HTMLElement => (element(historyId).hidden ? element(fileId) : element(historyId))
  // borrows width from changes, and from history when unlocked, without shrinking either below its minimum
  const room = (): number => {
    const history = (bar.parentElement as HTMLElement).style.getPropertyValue('--history-width') ? 0 : shown().offsetWidth - MIN_HISTORY
    return Math.max(0, history) + Math.max(0, element(detailId).offsetWidth - MIN_CHANGES)
  }
  draggable(bar, '--side-width', SIDE_KEY, () => side, (width) => Math.max(MIN_SIDE, Math.min(width, side.offsetWidth + room())))
}
