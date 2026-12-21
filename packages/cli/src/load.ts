import { cpus, freemem, totalmem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { seconds, type Progress } from './activity.js'
import { formatBytes } from './report.js'
import { isNativeWindows, type Host } from './system.js'

// delays scans while the machine is busy and runs scan commands at low CPU priority

export interface Load {
  system: string
  // holds fractional CPU utilization between 0 and 1
  cpu: number
  // holds free and total memory in bytes
  free: number
  total: number
}

const BUSY_CPU = 0.5
// covers the match of the packages of Ubuntu, which takes more than 2 GB, and leaves some to the other work
const FREE_MEMORY = 4e9
const SAMPLE_MS = 5000
const LOOK_MS = 60_000
// caps wait time at one hour so a continuously busy machine still gets scanned
const LONGEST_MS = 60 * 60_000

// prints Windows CPU usage percent, total memory kB and free memory kB on separate lines
const WINDOWS_LOAD = '(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; Get-CimInstance Win32_OperatingSystem | ForEach-Object { $_.TotalVisibleMemorySize; $_.FreePhysicalMemory }'

function processorTimes(): { idle: number; all: number } {
  const times = cpus().map((cpu) => cpu.times)
  return { idle: times.reduce((sum, one) => sum + one.idle, 0), all: times.reduce((sum, one) => sum + one.idle + one.user + one.nice + one.sys + one.irq, 0) }
}

// reads the system chade runs on
async function ownLoad(system: string, sampleMs: number): Promise<Load> {
  const start = processorTimes()
  await delay(sampleMs)
  const end = processorTimes()
  const all = end.all - start.all
  return { system, cpu: all > 0 ? 1 - (end.idle - start.idle) / all : 0, free: freemem(), total: totalmem() }
}

// asks Windows itself, as WSL sees the load of its own virtual machine only
async function windowsLoad(host: Host, system: string): Promise<Load | undefined> {
  const result = await host.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LOAD], { cwd: host.windows?.cwd(), timeoutMs: 60_000 })
  const [percent, total, free] = result.stdout.trim().split(/\s+/).map(Number)
  if (result.code !== 0 || !(percent >= 0 && total > 0 && free >= 0)) return undefined
  return { system, cpu: percent / 100, free: free * 1024, total: total * 1024 }
}

export async function readLoads(host: Host, sampleMs = SAMPLE_MS): Promise<Load[]> {
  const own = host.systems.find((system) => system.kind === 'linux') ?? host.systems[0]
  const loads = [await ownLoad(own.id, sampleMs)]
  const windows = isNativeWindows(host) ? undefined : host.systems.find((system) => system.kind === 'windows')
  const other = windows && (await windowsLoad(host, windows.id))
  return other ? [...loads, other] : loads
}

// returns the reason any system is busy, or undefined when all systems are free
export function busyWith(loads: Load[]): string | undefined {
  for (const { system, cpu, free, total } of loads) {
    if (cpu >= BUSY_CPU) return `${system} uses ${Math.round(cpu * 100)}% of its processor`
    // asks a small machine for a quarter of its memory only, as it may never have 4 GB free
    if (free < Math.min(FREE_MEMORY, total / 4)) return `${system} has ${formatBytes(free)} of free memory`
  }
  return undefined
}

interface Clock {
  now: () => number
  sleep: (ms: number) => Promise<unknown>
}

const REAL_CLOCK: Clock = { now: Date.now, sleep: delay }

export async function waitUntilFree(read: () => Promise<Load[]>, log: Progress, clock = REAL_CLOCK): Promise<void> {
  const start = clock.now()
  let busy = busyWith(await read())
  if (!busy) return
  log(`waiting up to ${LONGEST_MS / 60_000} min for the machine to be less busy: ${busy}`)
  while (busy && clock.now() - start < LONGEST_MS) {
    await clock.sleep(LOOK_MS)
    busy = busyWith(await read())
  }
  const waited = seconds(start, clock.now())
  log(busy ? `starting on a busy machine after ${waited}: ${busy}` : `the machine is free after ${waited}`)
}

// wraps a host so its commands run at background CPU priority in case interactive work starts during a scan
export function inBackground(host: Host): Host {
  return { ...host, run: (command, args, options) => host.run(command, args, { ...options, background: true }) }
}
