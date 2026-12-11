import type { Entry, EntryChange, StoredConfig, StoredList, SystemView } from '@chade/daemon'

// A line of a panel: the name people know, what tells it apart under it, and a version or a value on its right.
export interface Row {
  primary: string
  secondary?: string
  aside?: string
}

// The short name of a list, for the sentence of a tile.
const SHORT: Record<string, string> = {
  'apt-manual': 'APT',
  snap: 'Snap',
  winget: 'WinGet',
  'npm-global': 'npm',
  'dotnet-tools': '.NET',
  'systemd-services': 'systemd',
  'systemd-user-services': 'user services',
  crontab: 'cron jobs',
  'scheduled-tasks': 'scheduled tasks',
}

export const shortName = (list: StoredList): string => SHORT[list.id] ?? list.title

// splits an id at its first dot, as WinGet and VS Code name a package publisher first
function publisherFirst(name: string): Row {
  const dot = name.indexOf('.')
  return dot > 0 ? { primary: name.slice(dot + 1), secondary: name.slice(0, dot) } : { primary: name }
}

// gives the host and the owner of a remote, as the name of the repository is already the row
export function shortRemote(url: string): string {
  const cleaned = url
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(/\.git$/, '')
  const [host, ...path] = cleaned.replace(/:(?!\d)/, '/').split('/')
  return [host, ...path.slice(0, -1)].join('/')
}

const lastSegment = (path: string): { folder: string; name: string } => {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  return { folder: path.slice(0, cut), name: path.slice(cut) }
}

export function rowOf(list: StoredList, entry: Entry): Row {
  const aside = entry.detail
  switch (list.id) {
    case 'winget':
    case 'vscode-extensions':
      return { ...publisherFirst(entry.name), aside }
    case 'npm-global': {
      const scoped = /^(@[^/]+)\/(.+)$/.exec(entry.name)
      return scoped ? { primary: scoped[2], secondary: scoped[1], aside } : { primary: entry.name, aside }
    }
    case 'git-repos': {
      const { folder, name } = lastSegment(entry.name)
      const [first] = (entry.detail ?? '').split(', ')
      if (!first || first === 'no remote') return { primary: name, secondary: folder, aside: 'no remote' }
      // The origin comes alone, and another remote comes after its name.
      const remote = first.includes(' ') ? first.slice(first.indexOf(' ') + 1) : first
      return { primary: name, secondary: folder, aside: shortRemote(remote) }
    }
    case 'git-config':
    case 'puppet':
    case 'puppet-last-run':
      return { primary: entry.name, secondary: entry.detail }
    case 'crontab':
      return { primary: entry.name, secondary: entry.detail }
    case 'scheduled-tasks': {
      const { folder, name } = lastSegment(entry.name)
      return { primary: name, secondary: folder || undefined }
    }
    case 'systemd-services':
    case 'systemd-user-services': {
      const unit = /^(.*)\.(service|timer)$/.exec(entry.name)
      return unit ? { primary: unit[1], aside: unit[2] === 'timer' ? 'timer' : undefined } : { primary: entry.name }
    }
    default:
      return { primary: entry.name, aside }
  }
}

// The files under the folder they are in, as a machine keeps many of them in a few folders.
export function filesByFolder(files: StoredConfig[]): { folder: string; files: (StoredConfig & { name: string })[] }[] {
  const folders = new Map<string, (StoredConfig & { name: string })[]>()
  for (const file of files) {
    const { folder, name } = lastSegment(file.shown)
    folders.set(folder, [...(folders.get(folder) ?? []), { ...file, name }])
  }
  return [...folders].sort(([a], [b]) => a.localeCompare(b)).map(([folder, members]) => ({ folder, files: members }))
}

// A tile of the page: one kind of thing the machine holds, one value, and one sentence.
export interface Category {
  // packages, extensions, files, services, git, or the id of a list that takes a tile of its own
  id: string
  label: string
  value: string
  text: string
  lists: StoredList[]
  files: StoredConfig[]
  changes: EntryChange[]
}

export const FILES = 'Configuration files'

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

function preview(names: string[], count = 3): string {
  const shown = names.slice(0, count).join(', ')
  return names.length > count ? `${shown} and ${names.length - count} more` : shown
}

const entriesOf = (lists: StoredList[]) => lists.flatMap((list) => list.entries.map((entry) => rowOf(list, entry).primary))
const total = (lists: StoredList[]) => lists.reduce((sum, list) => sum + list.entries.length, 0)
const breakdown = (lists: StoredList[]) =>
  lists
    .filter((list) => list.entries.length > 0)
    .map((list) => `${list.entries.length} ${shortName(list)}`)
    .join(' · ')

type Tile = Pick<Category, 'value' | 'text'>

// names the user of Git on the tile, as the name says whose machine it is better than a count
function gitTile(git: StoredList[]): Tile {
  const settings = git.find((list) => list.id === 'git-config')?.entries ?? []
  const user = settings.find((entry) => entry.name === 'user.name')?.detail
  const email = settings.find((entry) => entry.name === 'user.email')?.detail
  const repositories = new Set(git.find((list) => list.id === 'git-repos')?.entries.map((entry) => entry.name)).size
  const counted = repositories > 0 ? plural(repositories, 'repository', 'repositories') : undefined
  return { value: user ?? counted ?? '0 repositories', text: [email, counted].filter(Boolean).join(' · ') }
}

// gives a list of its own the words that say it best: the profiles of Puppet, the result of its last run, a few names, or a count
function listTile(list: StoredList): Tile {
  const names = list.entries.map((entry) => rowOf(list, entry).primary)
  const detail = (name: string) => list.entries.find((entry) => entry.name === name)?.detail
  const profiles = list.id === 'puppet' ? detail('Profiles') : undefined
  const run = list.id === 'puppet-last-run' ? detail('Last run') : undefined
  if (profiles !== undefined) return { value: profiles || 'no profile', text: plural(list.entries.length - 1, 'version pinned', 'versions pinned') }
  if (run !== undefined) return { value: run.split(',')[0], text: run.split(', ').slice(1, 3).join(', ') }
  if (names.length <= 3) return { value: names.join(', '), text: '' }
  return { value: String(names.length), text: preview(names) }
}

// The tiles of a system, in the order of the page, each with the changes of the last snapshot that belong to it.
export function categoriesOf(system: SystemView): Category[] {
  const changesOf = (titles: string[]) => system.changes.filter((change) => titles.includes(change.where))
  const of = (test: (list: StoredList) => boolean) => system.lists.filter(test)
  const categories: Category[] = []
  const add = (id: string, label: string, lists: StoredList[], value: string, text: string, files: StoredConfig[] = []) => {
    const titles = [...lists.map((list) => list.title), ...(files.length > 0 ? [FILES] : [])]
    categories.push({ id, label, value, text, lists, files, changes: changesOf(titles) })
  }
  const packages = of((list) => list.group === 'packages')
  if (total(packages) > 0) add('packages', 'Packages', packages, String(total(packages)), breakdown(packages))
  const extensions = of((list) => list.group === 'editor')
  if (total(extensions) > 0) add('extensions', 'VS Code extensions', extensions, String(total(extensions)), preview(entriesOf(extensions)))
  if (system.files.length > 0) {
    const names = system.files.map((file) => lastSegment(file.shown).name)
    add('files', FILES, [], String(system.files.length), preview(names), system.files)
  }
  const services = of((list) => list.group === 'services')
  if (total(services) > 0) add('services', 'Services and jobs', services, String(total(services)), breakdown(services))
  const git = of((list) => list.group === 'git')
  if (total(git) > 0) {
    const { value, text } = gitTile(git)
    add('git', 'Git', git, value, text)
  }
  for (const list of of((one) => one.group === 'system' || one.group === 'provisioning' || one.group === 'other')) {
    if (list.entries.length === 0) continue
    const { value, text } = listTile(list)
    add(list.id, list.title, [list], value, text)
  }
  return categories
}

// The lists left empty, named once under the tiles.
export const emptyLists = (system: SystemView): string[] => system.lists.filter((list) => list.entries.length === 0).map((list) => list.title)
