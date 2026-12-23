import type { CheckState, Note, RuleId } from '@chade/daemon'

export interface Outcome {
  state: CheckState
  notes: Note[]
}

// gives no outcome for a rule that does not apply
export type Outcomes = [RuleId, Outcome | undefined][]

// fails on one fact to fix, and is unknown when nothing fails and something could not be read
export function outcome(failures: Note[], unread: Note[] = []): Outcome {
  if (failures.length > 0) return { state: 'fail', notes: failures }
  return { state: unread.length > 0 ? 'unknown' : 'pass', notes: unread }
}
