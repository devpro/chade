// computes lane geometry for each commit row in newest-first history, where each lane tracks a line to a parent
export interface GraphRow {
  // identifies the commit's lane column
  column: number
  // lists lanes entering the commit from child rows above
  into: number[]
  // lists lanes leaving the commit toward parent rows below
  out: number[]
  // lists lanes passing straight through this row to older commits
  through: number[]
  // lists lanes shifting column as they pass through this row
  moved: [number, number][]
  // holds the total lane count needed for this row
  width: number
}

export function layout(commits: { hash: string; parents: string[] }[]): GraphRow[] {
  // tracks the target parent commit hash currently expected on each lane
  const lanes: (string | null)[] = []
  const free = (): number => {
    const index = lanes.indexOf(null)
    return index < 0 ? lanes.push(null) - 1 : index
  }
  return commits.map((commit) => {
    const before = lanes.slice()
    const into = before.flatMap((hash, index) => (hash === commit.hash ? [index] : []))
    // opens a new lane for a branch tip that no child lane targets
    const column = into.length > 0 ? into[0] : free()
    for (const index of into) lanes[index] = null
    const moved: [number, number][] = []
    const out = commit.parents.map((parent, position) => {
      let index = lanes.indexOf(parent)
      if (index < 0) {
        // keeps the first parent on the commit's lane so mainlines stay straight
        index = position === 0 ? column : free()
        lanes[index] = parent
      } else if (position === 0 && index > column) {
        // shifts an existing lane for the first parent leftward so merges do not drift branches right
        lanes[index] = null
        lanes[column] = parent
        moved.push([index, column])
        index = column
      }
      return index
    })
    const through = before.flatMap((hash, index) => (hash !== null && hash !== commit.hash && !moved.some(([from]) => from === index) ? [index] : []))
    const width = Math.max(before.length, lanes.length, column + 1)
    while (lanes.length > 0 && lanes.at(-1) === null) lanes.pop()
    return { column, into, out, through, moved, width }
  })
}
