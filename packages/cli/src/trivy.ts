import type { Finding, Severity } from '@chade/daemon'
import { packageKey, plainVersion } from './merge.js'
import { compareVersions } from './osv.js'

// configures trivy (verified with 0.76.2, matching IstarCI image flags) using rootfs for installed packages
// and disabling version checks and telemetry requests to Aqua
export const TRIVY_QUIET = ['--quiet', '--skip-version-check', '--disable-telemetry']

const COMMON = ['--skip-db-update', '--scanners', 'vuln', '--list-all-pkgs', '--format', 'json', ...TRIVY_QUIET]

// updates trivy's main vulnerability database once up front instead of per scanned place
export function trivyDatabaseArgs(): string[] {
  return ['image', '--download-db-only', '--timeout', '60s', ...TRIVY_QUIET]
}

// skips updating the ~1 GB Java database when offline, downloading it otherwise only when scanning jars
const java = (offline: boolean) => (offline ? ['--skip-java-db-update'] : [])

export function trivyFolderArgs(folder: string, offline: boolean): string[] {
  return ['rootfs', ...COMMON, ...java(offline), folder]
}

// builds trivy args for a generated CycloneDX list covering folder-only caches
export function trivyListArgs(list: string, offline: boolean): string[] {
  return ['sbom', ...COMMON, ...java(offline), list]
}

// restricts trivy to the local Docker image without pulling from a remote registry
export function trivyImageArgs(imageId: string, offline: boolean): string[] {
  return ['image', ...COMMON, ...java(offline), '--image-src', 'docker', imageId]
}

interface TrivyReport {
  Metadata?: { OS?: { Family?: string; Name?: string; EOSL?: boolean } }
  Results?: {
    Type?: string
    Packages?: { Name?: string; Version?: string; Identifier?: { PURL?: string } }[] | null
    Vulnerabilities?:
      | {
          VulnerabilityID?: string
          VendorIDs?: string[]
          PkgName?: string
          InstalledVersion?: string
          FixedVersion?: string
          Severity?: string
          Title?: string
          PkgIdentifier?: { PURL?: string }
        }[]
      | null
  }[]
}

export interface TrivyRead {
  // holds each read package's normalized purl key matching merge.ts
  packages: string[]
  findings: Finding[]
  notes: string[]
}

const LEVELS = new Set<Severity>(['critical', 'high', 'medium', 'low'])

// picks the lowest fix above version from trivy's comma-separated branch list, keeping single distro versions verbatim
function fixOf(version: string, fixes: string | undefined): { fixed?: string } {
  const all = (fixes ?? '').split(',').map((one) => one.trim()).filter(Boolean)
  const fixed = all.length > 1 ? all.filter((one) => compareVersions(one, plainVersion(version)) > 0).toSorted(compareVersions)[0] : all[0]
  return fixed ? { fixed } : {}
}

export function readTrivy(text: string): TrivyRead {
  const report = JSON.parse(text === '' ? '{}' : text) as TrivyReport
  const results = report.Results ?? []
  const packages = results.flatMap((result) => (result.Packages ?? []).map((pkg) => packageKey(pkg.Identifier?.PURL, result.Type ?? '', pkg.Name ?? '', pkg.Version ?? '')))
  const findings = results.flatMap((result) =>
    (result.Vulnerabilities ?? []).map((vulnerability): Finding => {
      const severity = (vulnerability.Severity ?? '').toLowerCase() as Severity
      return {
        ecosystem: result.Type ?? '',
        package: vulnerability.PkgName ?? '',
        version: vulnerability.InstalledVersion ?? '',
        // includes VendorIDs (such as GHSAs) so findings merge cleanly with osv-scanner and grype
        ids: [vulnerability.VulnerabilityID ?? '', ...(vulnerability.VendorIDs ?? [])].filter(Boolean),
        summary: vulnerability.Title ?? '',
        severity: LEVELS.has(severity) ? severity : 'unknown',
        ...fixOf(vulnerability.InstalledVersion ?? '', vulnerability.FixedVersion),
        malicious: false,
        tools: ['trivy'],
      }
    }),
  )
  const os = report.Metadata?.OS
  const notes = os?.EOSL ? [`${os.Family} ${os.Name} is past its end of life, so its packages get no more fixes`] : []
  return { packages: [...new Set(packages)], findings, notes }
}
