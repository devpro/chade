import { join } from 'node:path'
import type { Alert } from './alerts.js'
import { checkDataChange, runAction, type ActionRequest, type DataChange } from './actions.js'
import { fetchReport, fetchRepositories, selectRepositories } from './fetch.js'
import { branchLoss, repositoryDetail, repositoryDiff, repositoryFilePatch } from './history.js'
import { existsSync } from 'node:fs'
import { pathKey, readChecks, readRepositories, type IstarciServer, type RepositoryCheck } from './istarci.js'
import { findRepositories, findRepository, listRepositories, repositoryPath, type Root, type Run } from './repositories.js'
import { updateCounts, type Inventory } from './inventory.js'
import type { LogLine } from './log.js'
import type { Disk } from './disk.js'
import type { Report } from './report.js'
import { repositoryCounts, type Scan } from './scan.js'
import { RequestError, type ServerOptions } from './server.js'
import { readMachine, readSnapshotFile, readStore, storeRepository } from './store.js'

export interface ApiOptions {
  version: string
  machine: string
  // The folders to look into, asked at each call, so a change of the configuration shows without a restart.
  roots: () => Promise<Root[]>
  // The folder of the store, asked at each call for the same reason, and undefined when the configuration names none.
  store: () => Promise<string | undefined>
  // What chade report measures, which takes the seconds its commands take.
  report: () => Promise<Report>
  // The last report saved, by the daily run or a measure, which the page shows at once.
  savedReport?: () => Promise<Report | undefined>
  // What takes the disk, folder by folder, which du measures in seconds or minutes, and its last measure saved.
  // Both stay absent on a server that cannot measure it.
  disk?: () => Promise<Disk>
  savedDisk?: () => Promise<Disk | undefined>
  // The last scan chade scan saved, and a new one, which takes minutes.
  scan?: { read: () => Promise<Scan | undefined>; run: () => Promise<Scan> }
  // What needs an action now, from the last scan and the last check, and a new check, which takes seconds.
  alerts?: { read: () => Promise<Alert[]>; run: () => Promise<Alert[]> }
  // The last inventory saved, and a new one, which asks the registries.
  inventory?: { read: () => Promise<Inventory | undefined>; run: () => Promise<Inventory> }
  // The last lines of the log of the jobs.
  logs?: () => Promise<LogLine[]>
  // Where IstarCI answers on this machine, asked at each call, and absent when it is not set up.
  istarci?: () => Promise<IstarciServer | undefined>
  // writes the data of the machine into the store, and stays absent on a server that cannot write it
  provision?: (change: DataChange) => Promise<string>
  run: Run
}

// The one route that changes a repository, at the request of the person at the interface.
export function createActions(options: ApiOptions): NonNullable<ServerOptions['actions']> {
  // Two commands in one repository at the same time would fight over its index.
  const busy = new Set<string>()
  // A scan asked while one runs is that one, as two would read the same disk twice at once.
  let scanning: Promise<Scan> | undefined
  let listing: Promise<Inventory> | undefined
  // the fetch of the repositories running, which cancel-fetch stops
  let fetching: AbortController | undefined
  return {
    scan: async () => {
      if (!options.scan) throw new RequestError(404, 'this server does not scan')
      const scan = options.scan
      scanning ??= scan.run().finally(() => {
        scanning = undefined
      })
      return { version: options.version, ...(await scanning) }
    },
    alerts: async () => {
      if (!options.alerts) throw new RequestError(404, 'this server does not check the alerts')
      return { alerts: await options.alerts.run() }
    },
    inventory: async () => {
      if (!options.inventory) throw new RequestError(404, 'this server makes no inventory')
      const inventory = options.inventory
      listing ??= inventory.run().finally(() => {
        listing = undefined
      })
      return { version: options.version, ...(await listing) }
    },
    // writes the data only, and gives the commands, because chade never changes the system
    provision: async (body) => {
      if (!options.provision) throw new RequestError(404, 'this server writes no data of provisioning')
      const change = checkDataChange(await options.inventory?.read(), body)
      if (busy.has('provisioning')) throw new RequestError(409, 'the data of provisioning is being written')
      busy.add('provisioning')
      try {
        return { output: await options.provision(change), commands: change.provisioning.commands }
      } finally {
        busy.delete('provisioning')
      }
    },
    // fetches the repositories that the page lists, or all of them, and locks each one as an action does
    fetch: async (body) => {
      const { system, paths } = (typeof body === 'object' && body !== null ? body : {}) as { system?: unknown; paths?: unknown }
      if ((system !== undefined && typeof system !== 'string') || (paths !== undefined && (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string')))) {
        throw new RequestError(400, 'the request names a system and the paths of its repositories, or none of them for all the repositories')
      }
      const { jobs, unknown } = await selectRepositories(await options.roots(), system, paths as string[] | undefined)
      if (unknown.length > 0) throw new RequestError(404, `${unknown.join(', ')} ${unknown.length === 1 ? 'is not a repository' : 'are not repositories'} under the repos folders`)
      if (fetching) throw new RequestError(409, 'a fetch of the repositories is running')
      const controller = new AbortController()
      fetching = controller
      try {
        const lock = (system: string, path: string): (() => void) | undefined => {
          const key = `${system}\n${path}`
          if (busy.has(key)) return undefined
          busy.add(key)
          return () => busy.delete(key)
        }
        const results = await fetchRepositories(jobs, options.run, { lock, signal: controller.signal })
        return { output: fetchReport(results), results }
      } finally {
        fetching = undefined
      }
    },
    // stops the fetch of the repositories, as Ctrl+C does for chade fetch, and the fetch route gives what was fetched
    'cancel-fetch': () => {
      if (!fetching) return Promise.reject(new RequestError(409, 'no fetch of the repositories is running'))
      fetching.abort()
      return Promise.resolve({ output: 'Fetch cancelled' })
    },
    action: async (body) => {
      if (typeof body !== 'object' || body === null) throw new RequestError(400, 'the request names a repository and an action')
      const { system, path, ...request } = body as { system?: unknown; path?: unknown } & ActionRequest
      if (typeof system !== 'string' || typeof path !== 'string' || typeof request.action !== 'string') {
        throw new RequestError(400, 'the request names a repository, by its system and its path, and an action')
      }
      const found = await findRepository(await options.roots(), system, path)
      if (!found) throw new RequestError(404, `${path} is not a repository under the repos folders of ${system}`)
      const key = `${system}\n${path}`
      if (busy.has(key)) throw new RequestError(409, 'another action is running in this repository')
      busy.add(key)
      try {
        return await runAction(found.root, found.relative, options.run, request)
      } finally {
        busy.delete(key)
      }
    },
  }
}

// The routes of the interface that read: everything it shows comes from one of them.
export function createApi(options: ApiOptions): ServerOptions['api'] {
  const repository = async (query: URLSearchParams) => {
    const system = query.get('system')
    const path = query.get('path')
    if (!system || !path) throw new RequestError(400, 'a repository is named by its system and its path')
    const found = await findRepository(await options.roots(), system, path)
    if (!found) throw new RequestError(404, `${path} is not a repository under the repos folders of ${system}`)
    return found
  }
  const configuredStore = async (): Promise<string> => {
    const folder = await options.store()
    if (folder === undefined) throw new RequestError(404, 'the configuration names no store, chade config set store <path> names one')
    return folder
  }
  const limitOf = (query: URLSearchParams): number | undefined => {
    const limit = Number(query.get('limit') ?? undefined)
    return Number.isFinite(limit) ? limit : undefined
  }
  const snapshot = (query: URLSearchParams) => {
    const machine = query.get('machine')
    const commit = query.get('commit')
    if (!machine || !commit) throw new RequestError(400, 'a snapshot is named by its machine and its commit')
    return { machine, commit }
  }
  // IstarCI, when it is set up, whose configuration a mistake in leaves the interface as it is without it.
  const istarci = async (): Promise<IstarciServer | undefined> => options.istarci?.().catch(() => undefined)
  // A report asked while one is measured is that one, as two would measure the same machine twice at once.
  let measuring: Promise<Report> | undefined
  let sizing: Promise<Disk> | undefined
  return {
    ping: () => Promise.resolve({ version: options.version, machine: options.machine }),
    state: async () => ({
      version: options.version,
      machine: options.machine,
      scannedAt: new Date().toISOString(),
      ...(await listRepositories(await options.roots(), options.run)),
    }),
    repository: async (query) => {
      const { root, relative } = await repository(query)
      return { version: options.version, machine: options.machine, scannedAt: new Date().toISOString(), ...(await repositoryDetail(root, relative, options.run, limitOf(query), query.getAll('hide'))) }
    },
    // What deleting a branch would lose, read when the deletion is asked, a count that costs a walk of the history.
    branch: async (query) => {
      const { root, relative } = await repository(query)
      return branchLoss(root, relative, options.run, query.get('name') ?? '')
    },
    // Apart from the repository, so the history shows without waiting for IstarCI.
    checks: async (query) => {
      const { root, relative } = await repository(query)
      const server = await istarci()
      const watched = (await readRepositories(server)).get(pathKey(join(root.folder, ...relative)))
      return { checks: watched ? await readChecks(server, watched.path) : {} }
    },
    // The latest check of each repository of the list, read after the list so that it never waits for IstarCI.
    'latest-checks': async () => {
      const watched = await readRepositories(await istarci())
      const checks: { system: string; path: string; check: RepositoryCheck }[] = []
      if (watched.size === 0) return { checks }
      for (const root of await options.roots()) {
        if (!existsSync(root.folder)) continue
        for (const relative of await findRepositories(root.folder)) {
          const latest = watched.get(pathKey(join(root.folder, ...relative)))?.latest
          if (latest) checks.push({ system: root.system, path: repositoryPath(root, relative), check: latest })
        }
      }
      return { checks }
    },
    diff: async (query) => {
      const { root, relative } = await repository(query)
      const target = query.get('target') ?? ''
      if (!/^(staged|unstaged|untracked|[0-9a-f]{40})$/.test(target)) throw new RequestError(400, 'the target of a diff is staged, unstaged, untracked or the full hash of a commit')
      const path = query.get('file')
      return path ? repositoryFilePatch(root, relative, options.run, target, path) : repositoryDiff(root, relative, options.run, target)
    },
    store: async (query) => {
      const folder = await options.store()
      if (folder === undefined) return { version: options.version, machine: options.machine, scannedAt: new Date().toISOString(), machines: [] }
      const store = await readStore(folder, options.run, limitOf(query))
      const repository = store.error === undefined ? await storeRepository(folder, await options.roots(), options.run) : undefined
      return { version: options.version, machine: options.machine, scannedAt: new Date().toISOString(), ...store, ...(repository ? { repository } : {}) }
    },
    // A machine as its last snapshot holds it, the lists read as what they are.
    'store-machine': async (query) => {
      const machine = query.get('machine')
      if (!machine) throw new RequestError(400, 'a machine of the store is named by its folder')
      return readMachine(await configuredStore(), options.run, machine)
    },
    // The last scan, never one started here, as a scan takes minutes and a read of the page is a glance.
    scan: async () => {
      const scan = await options.scan?.read()
      return { version: options.version, machine: options.machine, ...(scan ? { scan } : {}) }
    },
    // Read by every page, for the count in the header.
    alerts: async () => ({ alerts: (await options.alerts?.read()) ?? [] }),
    // The last inventory. A read of the page never asks a registry.
    inventory: async () => {
      const inventory = await options.inventory?.read()
      return { version: options.version, machine: options.machine, ...(inventory ? { inventory } : {}) }
    },
    logs: async () => ({ version: options.version, machine: options.machine, scannedAt: new Date().toISOString(), lines: (await options.logs?.()) ?? [] }),
    // The counts alone, as the list reads them twice a minute.
    updates: async () => ({ updates: updateCounts((await options.inventory?.read())?.dependencies ?? []) }),
    // gives the findings of each repository, which its page links to, without the scan itself, which can be megabytes
    findings: async () => {
      const scan = await options.scan?.read()
      return { findings: scan ? repositoryCounts(scan) : [] }
    },
    // The saved report unless asked to measure again, a page opening on what the day measured.
    report: async (query) => {
      const saved = query.get('fresh') === '1' ? undefined : await options.savedReport?.()
      if (saved) return { version: options.version, machine: saved.machine, scannedAt: saved.date, sections: saved.sections }
      measuring ??= options.report().finally(() => {
        measuring = undefined
      })
      const { machine, date, sections } = await measuring
      return { version: options.version, machine, scannedAt: date, sections }
    },
    // The saved measure unless asked to measure again, as for the report.
    disk: async (query) => {
      const saved = query.get('fresh') === '1' ? undefined : await options.savedDisk?.()
      if (saved) return { version: options.version, scannedAt: saved.date, ...saved }
      if (!options.disk) throw new RequestError(404, 'this server does not measure the disk')
      sizing ??= options.disk().finally(() => {
        sizing = undefined
      })
      const measured = await sizing
      return { version: options.version, scannedAt: measured.date, ...measured }
    },
    'snapshot-file': async (query) => {
      const { machine, commit } = snapshot(query)
      const path = query.get('path')
      if (!path) throw new RequestError(400, 'a file of a snapshot is named by its path')
      return readSnapshotFile(await configuredStore(), options.run, machine, commit, path)
    },
  }
}
