import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Disk, Inventory, Note, Scan } from '@chade/daemon'
import { isObject } from './config.js'
import { outcome, type Outcome, type Outcomes } from './outcome.js'
import type { Host, System } from './system.js'

// compares the settings of a system with common security practices, without the rights of an administrator,
// and never gives the content of a file that can hold a secret

export interface WorkstationOptions {
  scan?: Scan
  inventory?: Inventory
  disk?: Disk
  store?: string
  now?: number
}

const DAY_MS = 24 * 3600 * 1000
const CHECK_DAYS = 7
const SNAPSHOT_DAYS = 30
const FREE_PERCENT = 10

const unknown = (text: string): Outcome => ({ state: 'unknown', notes: [{ text }] })

// ─── Windows ───────────────────────────────────────────────────────────────

const FIREWALL = String.raw`HKLM\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy`
const NETWORKS = { DomainProfile: 'domain', StandardProfile: 'private', PublicProfile: 'public' }

// reads the registry, because the commands that show these settings answer in the language of Windows
async function isOn(host: Host, key: string, name: string): Promise<boolean | undefined> {
  const result = await host.windows?.exec(['reg', 'query', key, '/v', name], { timeoutMs: 30_000 })
  const value = result?.code === 0 ? /REG_DWORD\s+0x([0-9a-f]+)/i.exec(result.stdout)?.[1] : undefined
  return value === undefined ? undefined : Number.parseInt(value, 16) !== 0
}

async function settingRule(host: Host, key: string, name: string): Promise<Outcome> {
  const on = await isOn(host, key, name)
  if (on === undefined) return unknown('Windows does not give this setting')
  return outcome(on ? [] : [{ text: 'is off' }])
}

async function firewall(host: Host): Promise<Outcome> {
  const networks = await Promise.all(Object.entries(NETWORKS).map(async ([profile, name]) => ({ name, on: await isOn(host, `${FIREWALL}\\${profile}`, 'EnableFirewall') })))
  const notes = (on: boolean | undefined, text: string): Note[] => networks.filter((one) => one.on === on).map(({ name }) => ({ text: `${text} on a ${name} network` }))
  return outcome(notes(false, 'is off'), notes(undefined, 'is unknown'))
}

async function windowsRules(host: Host): Promise<Outcomes> {
  if (!host.windows) return []
  const [network, boot, control] = await Promise.all([
    firewall(host),
    settingRule(host, String.raw`HKLM\SYSTEM\CurrentControlSet\Control\SecureBoot\State`, 'UEFISecureBootEnabled'),
    settingRule(host, String.raw`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System`, 'EnableLUA'),
  ])
  return [['firewall', network], ['secure-boot', boot], ['account-control', control]]
}

// ─── Linux ─────────────────────────────────────────────────────────────────

const read = async (file: string): Promise<string> => readFile(file, 'utf8').catch(() => '')

async function privateKeys(home: string): Promise<Outcome | undefined> {
  const folder = join(home, '.ssh')
  const failures: Note[] = []
  let keys = 0
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const file = join(folder, entry.name)
    if (!entry.isFile() || !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(await read(file))) continue
    keys++
    const { mode } = await stat(file)
    if ((mode & 0o077) !== 0) failures.push({ file: `~/.ssh/${entry.name}`, text: `other users can read it: chmod 600 ~/.ssh/${entry.name}` })
  }
  return keys > 0 ? outcome(failures) : undefined
}

// names the registries whose password Docker keeps, an entry with a credential helper having none
function dockerRegistries(text: string): string[] {
  try {
    const config = JSON.parse(text) as unknown
    if (!isObject(config) || !isObject(config.auths)) return []
    return Object.entries(config.auths).flatMap(([registry, one]) => (isObject(one) && (one.auth || one.identitytoken) ? [registry] : []))
  } catch {
    return []
  }
}

async function storedPasswords(home: string): Promise<Outcome> {
  const registries = dockerRegistries(await read(join(home, '.docker', 'config.json')))
  const failures: Note[] = registries.map((registry) => ({ file: '~/.docker/config.json', text: `keeps the sign-in of ${registry}` }))
  if ((await read(join(home, '.git-credentials'))).trim() !== '') failures.unshift({ file: '~/.git-credentials', text: 'keeps the sign-ins of git' })
  return outcome(failures)
}

async function linuxRules(host: Host): Promise<Outcomes> {
  return [['private-keys', await privateKeys(host.home)], ['stored-passwords', await storedPasswords(host.home)]]
}

// ─── Both ──────────────────────────────────────────────────────────────────

const daysSince = (date: string, now: number): number => Math.floor((now - Date.parse(date)) / DAY_MS)

function freeDisk(disk: Disk | undefined, system: string): Outcome {
  const usage = disk?.measures.find((one) => one.system === system)?.usage
  if (!usage) return unknown('no measure of the disk yet: chade disk makes one')
  // adds what is available to what is used, because Linux keeps a part of the disk for root
  const free = Math.floor((usage.available / (usage.used + usage.available)) * 100)
  return outcome(free < FREE_PERCENT ? [{ text: `${free}% is free` }] : [])
}

function recentChecks({ scan, inventory }: WorkstationOptions, now: number): Outcome {
  const failures: Note[] = []
  const unread: Note[] = []
  for (const [name, date] of [['scan', scan?.date], ['inventory', inventory?.date]] as const) {
    if (date === undefined) unread.push({ text: `no ${name} yet: chade ${name} makes one` })
    else if (daysSince(date, now) >= CHECK_DAYS) failures.push({ text: `the last ${name} is ${daysSince(date, now)} days old: chade ${name} makes one` })
  }
  return outcome(failures, unread)
}

// applies only with a store, which is optional
async function recentSnapshot(host: Host, system: System, store: string | undefined, now: number): Promise<Outcome | undefined> {
  if (store === undefined) return undefined
  const result = await host.run('git', ['-C', store, 'log', '-1', '--format=%cI', '--', `${host.machine}/${system.id}`], { timeoutMs: 30_000 })
  if (result.code !== 0) return unknown('git cannot read the store')
  const date = result.stdout.trim()
  if (date === '') return outcome([{ text: 'no snapshot yet: chade snapshot takes one' }])
  const days = daysSince(date, now)
  return outcome(days >= SNAPSHOT_DAYS ? [{ text: `the last snapshot is ${days} days old: chade snapshot takes one` }] : [])
}

export async function workstationRules(system: System, host: Host, options: WorkstationOptions): Promise<Outcomes> {
  const now = options.now ?? Date.now()
  return [
    ...(system.kind === 'windows' ? await windowsRules(host) : await linuxRules(host)),
    ['free-disk', freeDisk(options.disk, system.id)],
    ['recent-checks', recentChecks(options, now)],
    ['recent-snapshot', await recentSnapshot(host, system, options.store, now)],
  ]
}
