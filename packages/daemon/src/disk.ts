// defines the disk usage model shared by chade disk --json and the web interface
export interface DiskEntry {
  name: string
  bytes: number
  // distinguishes large files (no child entries) from folders
  kind: 'folder' | 'file'
  // lists entries above the size threshold largest first; bytes minus their sum is the smaller remainder
  entries?: DiskEntry[]
  // set on a folder that could not be read, as only root or an administrator reads it, so its size counts nothing of its content
  unreadable?: boolean
}

// holds the disk measurement of one system from the measured root down to the threshold
export interface DiskMeasure {
  system: string
  // joins path segments with / on Linux and \ on Windows
  separator: '/' | '\\'
  // holds filesystem totals from df, absent when unreadable
  usage?: { size: number; used: number; available: number }
  // sets the minimum byte size shown before collapsing entries into the smaller remainder
  threshold: number
  // holds the root folder measured, named by its full path such as / or C:\
  tree: DiskEntry
  // lists folders skipped because they could not be read
  unreadable: string[]
  // flags Windows measurements where sizes are file sizes, so sparse files and hard links count in full
  fileSizes?: boolean
}

export interface Disk {
  machine: string
  date: string
  measures: DiskMeasure[]
  // lists systems whose measurement failed while the other systems still succeeded
  failures?: { system: string; error: string }[]
}

// says what the measure could not count, so that a total far from what is used is not taken for the whole disk
export function diskNotes(measure: DiskMeasure, format: (bytes: number) => string): string[] {
  const notes: string[] = []
  const { tree, usage, unreadable } = measure
  // compares against filesystem usage only when the measurement covers the whole root
  const whole = tree.name === '/' || /^[A-Za-z]:\\$/.test(tree.name)
  if (unreadable.length > 0) {
    const reader = measure.separator === '\\' ? 'an administrator' : 'root'
    const one = unreadable.length === 1
    const folders = one ? 'folder' : 'folders'
    const are = one ? 'is' : 'are'
    const missing = usage && whole ? usage.used - tree.bytes : 0
    notes.push(
      missing > 0
        ? `${format(missing)} of the ${format(usage?.used ?? 0)} used are not measured, in ${unreadable.length} ${folders} that only ${reader} reads.`
        : `${unreadable.length} ${folders} that only ${reader} reads ${are} not measured.`,
    )
  }
  if (unreadable.includes('/var/lib/docker')) notes.push('Docker keeps its data in /var/lib/docker, which the report measures with Docker itself.')
  if (measure.fileSizes) notes.push('The sizes are those of the files, so a sparse file, such as the disk image of WSL, and the hard links of Windows count in full.')
  return notes
}
