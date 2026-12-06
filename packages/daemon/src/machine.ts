// What a snapshot holds, read as what it is: packages, extensions, services, settings and files, rather than as lines of text.

export interface Entry {
  name: string
  // A version, a value or a schedule, shown beside the name.
  detail?: string
}

export type Group = 'packages' | 'editor' | 'services' | 'git' | 'system' | 'provisioning' | 'other'

export interface StoredList {
  // The name of the inventory in the configuration, or of the file for the data of Puppet.
  id: string
  title: string
  group: Group
  // The file of the store it is read from, which the page opens as it is.
  path: string
  entries: Entry[]
}

export interface StoredConfig {
  path: string
  // The path the file has on its system.
  shown: string
}

export interface EntryChange {
  kind: 'added' | 'removed' | 'updated'
  // The title of the list, or Configuration files.
  where: string
  name: string
  from?: string
  to?: string
  // The file of the store, for a configuration file, so the page opens it.
  path?: string
}

export const FILES_TITLE = 'Configuration files'

type Read = (content: string) => Entry[]

const lines = (content: string): string[] =>
  content
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')

const names: Read = (content) => lines(content).map((name) => ({ name: name.trim() }))

const withDetail = (name: string, detail: string | undefined): Entry => (detail ? { name, detail } : { name })

// splits at the last @, because a scoped npm package starts with one
function atVersion(line: string): Entry {
  const at = line.lastIndexOf('@')
  return at > 0 ? withDetail(line.slice(0, at), line.slice(at + 1)) : { name: line }
}

// reads the columns of a table a command prints for people, whose first line is a header when it starts with the word given
function columns(header: RegExp): Read {
  return (content) =>
    lines(content)
      .filter((line, index) => !(index === 0 && header.test(line)) && !/^-+$/.test(line.trim()))
      .map((line) => {
        const [name, detail] = line.trim().split(/\s+/)
        return withDetail(name, detail)
      })
}

function winget(content: string): Entry[] {
  try {
    const data = JSON.parse(content) as { Sources?: { Packages?: { PackageIdentifier?: string; Version?: string }[] }[] }
    return (data.Sources ?? []).flatMap((source) => source.Packages ?? []).flatMap((one) => (one.PackageIdentifier ? [withDetail(one.PackageIdentifier, one.Version)] : []))
  } catch {
    return []
  }
}

function settings(content: string): Entry[] {
  return lines(content).map((line) => {
    const equal = line.indexOf('=')
    return equal < 0 ? { name: line } : withDetail(line.slice(0, equal), line.slice(equal + 1))
  })
}

// gives one entry for each repository, its origin first, as a repository with two remotes has two lines
function repositories(content: string): Entry[] {
  const remotes = new Map<string, { name: string; url: string }[]>()
  for (const line of lines(content)) {
    const [path, name, url] = line.split('\t')
    const known = remotes.get(path) ?? []
    remotes.set(path, name && url ? [...known, { name, url }] : known)
  }
  return [...remotes].map(([path, found]) => {
    const sorted = [...found].sort((a, b) => Number(b.name === 'origin') - Number(a.name === 'origin'))
    const detail = sorted.map(({ name, url }, index) => (index === 0 && name === 'origin' ? url : `${name} ${url}`)).join(', ')
    return { name: path, detail: detail || 'no remote' }
  })
}

// keeps the jobs, because comments and variables are no job
function crontab(content: string): Entry[] {
  return lines(content)
    .filter((line) => !line.trim().startsWith('#') && !/^\s*\w+\s*=/.test(line))
    .map((line) => {
      const parts = line.trim().split(/\s+/)
      const fields = parts[0].startsWith('@') ? 1 : 5
      return { name: parts.slice(fields).join(' '), detail: parts.slice(0, fields).join(' ') }
    })
}

const versioned: Read = (content) => lines(content).map((line) => atVersion(line.trim()))

const tasks: Read = (content) => lines(content).map((line) => ({ name: line.replace(/^\\/, '') }))

// reads the two keys chade writes, as the page has no YAML parser and the rest of the file is the user's
function puppetData(content: string): Entry[] {
  const entries: Entry[] = []
  const all = content.split('\n')
  const flow = /^workstation::profiles:\s*\[(.*)\]\s*$/m.exec(content)
  const block = all.indexOf('workstation::profiles:')
  const profiles = flow ? flow[1].split(',') : []
  if (!flow && block >= 0) {
    // reads the items of the block list by hand, as a pattern for them backtracks on a long line
    for (const line of all.slice(block + 1)) {
      const item = line.trimStart()
      if (item === line || !item.startsWith('- ')) break
      profiles.push(item.slice(2))
    }
  }
  const unquoted = profiles.map((one) => one.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
  if (flow || block >= 0) entries.push({ name: 'Profiles', detail: unquoted.join(', ') })
  const versions = all.indexOf('workstation::versions:')
  if (versions >= 0) {
    for (const line of all.slice(versions + 1)) {
      const found = /^\s+([\w.-]+):\s*["']?([^"'\s]+)["']?\s*$/.exec(line)
      if (!found) break
      entries.push({ name: found[1], detail: found[2] })
    }
  }
  return entries
}

function puppetRun(content: string): Entry[] {
  try {
    const run = JSON.parse(content) as { date?: string; status?: string; noop?: boolean; total?: number; changed?: number; failed?: number; engineVersion?: string }
    const mode = run.noop ? ', dry run' : ''
    const detail = `${run.status}${mode}, ${run.changed} of ${run.total} resources changed, ${run.failed} failed, ${run.date}`
    return [{ name: 'Last run', detail }, ...(run.engineVersion ? [{ name: 'Puppet', detail: run.engineVersion }] : [])]
  } catch {
    return []
  }
}

interface Known {
  id: string
  title: string
  group: Group
  read: Read
}

// keeps the order of the page, so every machine shows its lists in the same places
const KNOWN: Record<string, Known> = Object.fromEntries(
  (
    [
      ['inventories/apt-manual.txt', 'apt-manual', 'APT, installed by hand', 'packages', names],
      ['inventories/snap.txt', 'snap', 'Snap', 'packages', columns(/^Name\s/)],
      ['inventories/winget.json', 'winget', 'WinGet', 'packages', winget],
      ['inventories/npm-global.txt', 'npm-global', 'npm, global', 'packages', versioned],
      ['inventories/dotnet-tools.txt', 'dotnet-tools', '.NET tools', 'packages', columns(/^Package Id\s/)],
      ['inventories/vscode-extensions.txt', 'vscode-extensions', 'VS Code extensions', 'editor', versioned],
      ['inventories/systemd-services.txt', 'systemd-services', 'systemd services', 'services', names],
      ['inventories/systemd-user-services.txt', 'systemd-user-services', 'systemd user services', 'services', names],
      ['inventories/crontab.txt', 'crontab', 'Crontab', 'services', crontab],
      ['inventories/scheduled-tasks.txt', 'scheduled-tasks', 'Scheduled tasks', 'services', tasks],
      ['inventories/git-config.txt', 'git-config', 'Git settings', 'git', settings],
      ['inventories/git-repos.txt', 'git-repos', 'Git repositories', 'git', repositories],
      ['inventories/wsl-distros.txt', 'wsl-distros', 'WSL distributions', 'system', names],
      ['provisioning/puppet.yaml', 'puppet', 'Puppet', 'provisioning', puppetData],
      ['inventories/puppet-last-run.json', 'puppet-last-run', 'Puppet, last run', 'provisioning', puppetRun],
    ] as const
  ).map(([path, id, title, group, read]) => [path, { id, title, group, read }]),
)

const ORDER = Object.keys(KNOWN)

// gives the list a file of a system folder holds, the path taken from that folder, or nothing for a file that is no list
export function readList(path: string, content: string): StoredList | undefined {
  const known = KNOWN[path]
  if (known) return { id: known.id, title: known.title, group: known.group, path, entries: known.read(content) }
  // An inventory of the configuration with a command of its own is a list of lines named as the configuration names it.
  const custom = /^inventories\/([^/]+)\.txt$/.exec(path)
  if (custom) return { id: custom[1], title: custom[1], group: 'other', path, entries: names(content) }
  return undefined
}

// sorts the lists as the page shows them, the known ones first in their order, then the others by name
export function listOrder(a: { path: string; title: string }, b: { path: string; title: string }): number {
  const rank = (path: string) => (ORDER.includes(path) ? ORDER.indexOf(path) : ORDER.length)
  return rank(a.path) - rank(b.path) || a.title.localeCompare(b.title)
}

// gives back the path a snapshot took the file from, the home folder named as people write it
export function shownPath(path: string): string {
  const rest = path.replace(/^files\//, '')
  const drive = /^([A-Z])\/(.*)$/.exec(rest)
  if (drive) {
    const windows = `${drive[1]}:\\${drive[2].replaceAll('/', '\\')}`
    return windows.replace(/^C:\\Users\\[^\\]+\\/i, '%USERPROFILE%\\')
  }
  const home = /^home\/[^/]+\/(.*)$/.exec(rest)
  return home ? `~/${home[1]}` : `/${rest}`
}

// compares by name, because a list is a set whose order means nothing
export function compareLists(before: Pick<StoredList, 'title' | 'entries'> | undefined, after: Pick<StoredList, 'title' | 'entries'> | undefined): EntryChange[] {
  const where = (after ?? before)?.title ?? ''
  const old = new Map((before?.entries ?? []).map((entry) => [entry.name, entry.detail]))
  const now = new Map((after?.entries ?? []).map((entry) => [entry.name, entry.detail]))
  const added: EntryChange[] = []
  const updated: EntryChange[] = []
  const removed: EntryChange[] = []
  const side = (name: 'from' | 'to', value: string | undefined) => (value === undefined ? {} : { [name]: value })
  for (const [name, detail] of now) {
    if (!old.has(name)) added.push({ kind: 'added', where, name, ...side('to', detail) })
    else if (old.get(name) !== detail) updated.push({ kind: 'updated', where, name, ...side('from', old.get(name)), ...side('to', detail) })
  }
  for (const [name, detail] of old) if (!now.has(name)) removed.push({ kind: 'removed', where, name, ...side('from', detail) })
  return [...added, ...updated, ...removed]
}
