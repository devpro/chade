// schedules daily scan, inventory, report and disk runs inside the running web server without system timers,
// catching up missed days on the next server start

export const DAY_MS = 24 * 3600 * 1000
const HOUR_MS = 3600 * 1000
// uses a 50-minute threshold under the hourly tick so a job finishing slightly late does not skip the next tick
export const HOURLY_MS = 50 * 60_000
// delays the first check by one minute so startup serves the page before background work starts
const FIRST_MS = 60_000

export interface DailyJob {
  name: string
  // reads the job's last run timestamp, or undefined before its first run
  last: () => Promise<string | undefined>
  run: () => Promise<unknown>
  // overrides the recurrence interval in ms, defaulting to one day
  every?: number
}

// runs due jobs sequentially so heavy tasks like scan and report do not contend for the machine
export async function runDue(jobs: DailyJob[], log: (line: string) => void, now = Date.now()): Promise<string[]> {
  const ran: string[] = []
  for (const job of jobs) {
    const last = await job.last()
    if (last !== undefined && now - Date.parse(last) < (job.every ?? DAY_MS)) continue
    const name = `${job.every === undefined ? 'daily' : 'hourly'} ${job.name}`
    log(`${name}: starting`)
    try {
      await job.run()
      ran.push(job.name)
      log(`${name}: done`)
    } catch (error) {
      log(`${name}: failed, ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return ran
}

// polls hourly to catch up any overdue job and returns a stop function
export function startDaily(jobs: DailyJob[], log: (line: string) => void): () => void {
  let running = false
  const look = (): void => {
    if (running) return
    running = true
    void runDue(jobs, log).finally(() => {
      running = false
    })
  }
  const first = setTimeout(look, FIRST_MS)
  const every = setInterval(look, HOUR_MS)
  first.unref()
  every.unref()
  return () => {
    clearTimeout(first)
    clearInterval(every)
  }
}

// deduplicates concurrent calls so page triggers and scheduled runs share one in-flight execution
export function single<T>(work: () => Promise<T>): () => Promise<T> {
  let going: Promise<T> | undefined
  return () => {
    going ??= work().finally(() => {
      going = undefined
    })
    return going
  }
}
