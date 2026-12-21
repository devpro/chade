import { element } from './dom.js'

let noticeTimer: ReturnType<typeof setTimeout> | undefined

// shows an action's progress, result or git refusal message in the corner notice
export function notify(title: string, text: string, state: 'running' | 'done' | 'failed'): void {
  clearTimeout(noticeTimer)
  const notice = element('notice')
  notice.hidden = false
  notice.className = state
  element('notice-title').textContent = title
  element('notice-text').textContent = text
  // auto-dismisses success notices while keeping failure notices visible until closed
  if (state === 'done') noticeTimer = setTimeout(() => (notice.hidden = true), 6000)
}

element('notice-close').addEventListener('click', () => (element('notice').hidden = true))

// maps actions to progress titles shown while waiting on git or its remote
export const RUNNING: Record<string, string> = {
  fetch: 'Fetching…',
  pull: 'Pulling…',
  push: 'Pushing…',
  checkout: 'Checking out…',
  branch: 'Creating the branch…',
  stage: 'Staging…',
  unstage: 'Unstaging…',
  commit: 'Committing…',
  amend: 'Amending…',
  delete: 'Deleting the branch…',
}

// builds the corner notice title for a rejected git action
export const refused = (action: string): string => `${action[0].toUpperCase()}${action.slice(1)} did not go through`

export const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// signals that another page modified a repository so its detail view refreshes on next visit
export const CHANGED_EVENT = 'chade-changed'
