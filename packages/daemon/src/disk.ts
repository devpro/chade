// What chade disk measures, as the command gives it with --json and the interface shows it.
export interface DiskEntry {
  name: string
  bytes: number
  // A file is listed only when it is large enough, and has no entries.
  kind: 'folder' | 'file'
  // The folders and files large enough to be listed, largest first, and bytes less their sum is what is smaller.
  entries?: DiskEntry[]
  // set on a folder that could not be read, as only root or an administrator reads it, so its size counts nothing of its content
  unreadable?: boolean
}

// The measure of one system, from the folder measured down to what is large.
export interface DiskMeasure {
  system: string
  // what joins the names of a path: a slash on Linux, a backslash on Windows
  separator: '/' | '\\'
  // the file system as df gives it, absent when it could not be read
  usage?: { size: number; used: number; available: number }
  // The smallest size listed, under which folders and files count in what is smaller.
  threshold: number
  // The folder measured, whose name is its whole path, such as / or C:\.
  tree: DiskEntry
  // The folders that could not be read, which the measure skips.
  unreadable: string[]
  // On Windows, the sizes are those of the files, so a sparse file and the hard links count at their full size.
  fileSizes?: boolean
}

export interface Disk {
  machine: string
  date: string
  measures: DiskMeasure[]
  // The systems whose measure failed, and why, the others being measured all the same.
  failures?: { system: string; error: string }[]
}

// says what the measure could not count, so that a total far from what is used is not taken for the whole disk
export function diskNotes(measure: DiskMeasure, format: (bytes: number) => string): string[] {
  const notes: string[] = []
  const { tree, usage, unreadable } = measure
  // A total compares with what the file system uses only when the whole file system was measured.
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
