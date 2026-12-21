import type { Finding, Severity } from '@chade/daemon'
import { packageKey } from './merge.js'

// integrates grype (verified with 0.104.4 and 0.122.1) for its Anchore advisory database,
// feeding it a CycloneDX 1.5 list from osv-scanner and trivy because grype ignores installed node_modules and refuses CycloneDX 1.7

export function grypeListArgs(list: string): string[] {
  return [`sbom:${list}`, '--output', 'json', '--quiet']
}

// restricts grype to the local Docker image without pulling from a registry
export function grypeImageArgs(imageId: string): string[] {
  return [`docker:${imageId}`, '--output', 'json', '--quiet']
}

// updates grype's advisory database once before scanning images
export function grypeDatabaseArgs(): string[] {
  return ['db', 'update', '--quiet']
}

// disables automatic database and app update checks when scanning offline or after pre-updating
export const GRYPE_OFFLINE = { GRYPE_DB_AUTO_UPDATE: 'false', GRYPE_CHECK_FOR_APP_UPDATE: 'false' }

interface GrypeReport {
  matches?: {
    vulnerability?: { id?: string; severity?: string; description?: string; fix?: { versions?: string[]; state?: string } }
    relatedVulnerabilities?: { id?: string; description?: string }[]
    artifact?: { name?: string; version?: string; type?: string; purl?: string }
  }[]
}

const LEVELS = new Set<Severity>(['critical', 'high', 'medium', 'low'])

// parses grype JSON findings keyed by package so findings map back to every place holding that package
export function readGrype(text: string): { key: string; finding: Finding }[] {
  const report = JSON.parse(text === '' ? '{}' : text) as GrypeReport
  return (report.matches ?? []).map((match) => {
    const artifact = match.artifact ?? {}
    const vulnerability = match.vulnerability ?? {}
    const severity = (vulnerability.severity ?? '').toLowerCase() as Severity
    const fixed = vulnerability.fix?.state === 'fixed' ? vulnerability.fix.versions?.[0] : undefined
    const related = match.relatedVulnerabilities ?? []
    return {
      key: packageKey(artifact.purl, artifact.type ?? '', artifact.name ?? '', artifact.version ?? ''),
      finding: {
        ecosystem: artifact.type ?? '',
        package: artifact.name ?? '',
        version: artifact.version ?? '',
        ids: [vulnerability.id ?? '', ...related.map((one) => one.id ?? '')].filter(Boolean),
        summary: (vulnerability.description ?? related.find((one) => one.description)?.description ?? '').split('\n')[0],
        severity: LEVELS.has(severity) ? severity : 'unknown',
        ...(fixed ? { fixed } : {}),
        malicious: false,
        tools: ['grype'],
      },
    }
  })
}
