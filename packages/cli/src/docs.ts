// matches the section titles bundled on the Docs page of chade ui
const TITLES = { cleanup: 'System clean-up', scan: 'Packages and images' }

// points users to the bundled Docs page, which always matches the installed chade version unlike GitHub
export function docsPointer(page: keyof typeof TITLES, heading: string): string {
  return `How to: chade ui, Docs, ${TITLES[page]}, #${heading}`
}
