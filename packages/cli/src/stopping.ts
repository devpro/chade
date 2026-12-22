import type { ChildProcess } from 'node:child_process'
import { rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'

const folders = new Set<string>()
const commands = new Set<ChildProcess>()
let stopping = false

// gives a command this time to end by itself, because a scanner first closes its database
const GRACE_MS = 5000

// gives the work a new folder that starts with this path, and removes it at the end of the work or of chade
export async function inTemporaryFolder<T>(path: string, work: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(path)
  folders.add(folder)
  try {
    return await work(folder)
  } finally {
    // lets the stop remove the folder, and never gives back the result of commands that were stopped, which would be saved as a whole scan
    if (stopping) await new Promise(() => undefined)
    await rm(folder, { recursive: true, force: true })
    folders.delete(folder)
  }
}

// ends this command with chade, because a scanner left alone keeps using the memory and writing to its folder
export function endWithChade(child: ChildProcess): void {
  commands.add(child)
  child.once('close', () => commands.delete(child))
  // stops it at once, because work whose command was stopped goes on with its next one
  if (stopping) child.kill()
}

function removeFolders(): void {
  for (const folder of folders) {
    try {
      rmSync(folder, { recursive: true, force: true })
      folders.delete(folder)
    } catch {
      // keeps the folder for the next try, because a command that ends can still write a file in it
    }
  }
}

process.on('exit', () => {
  for (const child of commands) child.kill()
  removeFolders()
})

// ends the background commands before chade, because one that still runs writes to its folder while it is removed
export async function exitWith(code: number): Promise<never> {
  stopping = true
  for (const child of commands) child.kill()
  const end = Date.now() + GRACE_MS
  while (commands.size > 0 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20))
  for (const child of commands) child.kill('SIGKILL')
  removeFolders()
  for (let tries = 0; folders.size > 0 && tries < 20; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    removeFolders()
  }
  process.exit(code)
}

// goes through the exit of chade at Ctrl+C and at a stop, because a signal ends Node.js without it
export function exitOnSignals(): void {
  process.once('SIGINT', () => void exitWith(130))
  process.once('SIGTERM', () => void exitWith(143))
}
