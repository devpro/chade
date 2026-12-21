// defines the report model shared by chade report --json and the web interface
export interface Measure {
  label: string
  bytes?: number
  detail?: string
}

export interface Section {
  // names the system measured, absent in reports saved by older versions
  system?: string
  title: string
  measures: Measure[]
  // lists commands or settings that address the finding
  hints: string[]
  // points to the docs/cleanup.md anchor that explains the hints
  guide?: string
}

export interface Report {
  machine: string
  date: string
  sections: Section[]
}
