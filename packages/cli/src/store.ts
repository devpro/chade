import { existsSync, readdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Run } from './exec.js'

// The store is any folder of a git repository, the root of a dedicated one or a subfolder of a repository holding other things.
export async function repositoryRoot(run: Run, store: string): Promise<string | undefined> {
  let folder = store
  // A store not created yet belongs to the repository of its closest existing parent.
  while (!existsSync(folder) && dirname(folder) !== folder) folder = dirname(folder)
  const result = await run('git', ['-C', folder, 'rev-parse', '--show-toplevel'])
  return result.code === 0 ? result.stdout.trim() : undefined
}

export async function git(run: Run, store: string, args: string[]): Promise<string> {
  const result = await run('git', ['-C', store, ...args])
  if (result.code !== 0) throw new Error(`git ${args[0]} failed in ${store}: ${(result.stderr || result.stdout).trim()}`)
  return result.stdout
}

export async function requireRepository(run: Run, store: string): Promise<string> {
  const root = existsSync(store) ? await repositoryRoot(run, store) : undefined
  if (!root) throw new Error(`the store ${store} is not a folder of a git repository, chade config set store ${store} creates it`)
  return root
}

// creates the folder of the store, and a git repository when it is in none, and tells which one it is
export async function prepareStore(run: Run, store: string): Promise<string> {
  const root = await repositoryRoot(run, store)
  if (root) {
    await mkdir(store, { recursive: true })
    return root === store ? `Using the git repository ${root} as the store` : `Using ${store} as the store, in the git repository ${root}`
  }
  // refuses a folder that holds files, so that a mistake in the path never turns a folder of the user into a repository
  if (existsSync(store) && readdirSync(store).length > 0) throw new Error(`${store} is neither empty nor in a git repository, another folder can be the store`)
  await mkdir(store, { recursive: true })
  await git(run, store, ['init', '--quiet', '--initial-branch=main'])
  return `Created the store ${store}, a new git repository, where each snapshot is a commit`
}
