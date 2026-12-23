import type { Problem } from './inventory.js'

// defines the compliance model shared by chade compliance, its --json output and the web interface

export type RuleScope = 'system' | 'repository'

export interface Rule {
  id: string
  scope: RuleScope
  title: string
  // says what makes a system or a repository compliant
  text: string
  // names the page that gives the detail of the rule, and its tab
  page?: { name: 'security' | 'updates' | 'disk' | 'store'; tab?: string }
}

export const RULES = [
  { id: 'system-updates', scope: 'system', title: 'Security updates', text: 'Every security update of the system is installed', page: { name: 'security', tab: 'system' } },
  { id: 'runtimes', scope: 'system', title: 'Runtimes', text: 'No Node.js of the system has a critical or high vulnerability', page: { name: 'security', tab: 'runtime' } },
  { id: 'installed-packages', scope: 'system', title: 'Installed packages', text: 'No package installed for the user is malicious or has a critical vulnerability', page: { name: 'security', tab: 'machine' } },
  { id: 'held-packages', scope: 'system', title: 'Packages on hold', text: 'No package is left out of the upgrades', page: { name: 'updates', tab: 'tools' } },
  { id: 'tool-copies', scope: 'system', title: 'One copy of each tool', text: 'No tool has several copies', page: { name: 'updates', tab: 'tools' } },
  { id: 'provisioned-tools', scope: 'system', title: 'Provisioned tools', text: 'Each tool that Puppet manages has the version that its data asks for', page: { name: 'updates', tab: 'tools' } },
  { id: 'firewall', scope: 'system', title: 'Firewall', text: 'The firewall of Windows is on for each kind of network' },
  { id: 'secure-boot', scope: 'system', title: 'Secure Boot', text: 'The machine starts only a signed system' },
  { id: 'account-control', scope: 'system', title: 'User Account Control', text: 'Windows asks before a program gets the rights of an administrator' },
  { id: 'private-keys', scope: 'system', title: 'Private SSH keys', text: 'Only the user reads the private keys of ~/.ssh' },
  { id: 'stored-passwords', scope: 'system', title: 'Stored passwords', text: 'git and Docker keep no password or token in a plain file' },
  { id: 'free-disk', scope: 'system', title: 'Free disk space', text: 'The disk has at least 10% of its space free', page: { name: 'disk' } },
  { id: 'recent-checks', scope: 'system', title: 'Recent checks', text: 'The last scan and the last inventory are less than 7 days old' },
  { id: 'recent-snapshot', scope: 'system', title: 'Recent snapshot', text: 'The store has a snapshot of the system from the last 30 days', page: { name: 'store' } },
  { id: 'shared-pipelines', scope: 'repository', title: 'Shared pipelines', text: 'Each CI platform uses a shared part: a reusable workflow, an action of the owner, a component or a file of another project' },
  { id: 'pinned-references', scope: 'repository', title: 'Pinned references', text: 'Each part of a pipeline that comes from another repository is named by a full commit hash' },
  { id: 'limited-tokens', scope: 'repository', title: 'Limited tokens', text: 'Each GitHub workflow sets the permissions of its token, and none gives every one' },
  { id: 'safe-scripts', scope: 'repository', title: 'Safe scripts', text: 'No GitHub workflow runs a text or the code that anyone can send, such as the title of an issue' },
  { id: 'recommended-images', scope: 'repository', title: 'Recommended images', text: 'The images of compose files and pipelines are official or recommended' },
  { id: 'recommended-base-images', scope: 'repository', title: 'Recommended base images', text: 'The images that Dockerfiles start from are official or recommended' },
  { id: 'versioned-images', scope: 'repository', title: 'Versioned images', text: 'Each image has a digest, or a tag other than latest' },
  { id: 'non-root-images', scope: 'repository', title: 'Non-root images', text: 'The last stage of each Dockerfile sets a user other than root' },
  { id: 'locked-dependencies', scope: 'repository', title: 'Locked dependencies', text: 'Each package.json, composer.json and Gemfile with dependencies has a lock file' },
  { id: 'tracked-secrets', scope: 'repository', title: 'Tracked secrets', text: 'git tracks no private key and no state of Terraform' },
  { id: 'repository-remote', scope: 'repository', title: 'Remote', text: 'The repository has a remote, so its commits are not on this machine alone' },
  { id: 'repository-packages', scope: 'repository', title: 'Repository packages', text: 'No package installed in the repository is malicious or has a critical vulnerability', page: { name: 'security' } },
  { id: 'vulnerability-fixes', scope: 'repository', title: 'Vulnerability fixes', text: 'No dependency has an update that fixes a known vulnerability', page: { name: 'updates' } },
] as const satisfies Rule[]

export type RuleId = (typeof RULES)[number]['id']

// keeps unknown apart from pass, so that a missing scan or an unread image never counts as compliant
export type CheckState = 'pass' | 'fail' | 'unknown'

// gives one fact behind the state, with the file or the folder it comes from
export interface Note {
  file?: string
  text: string
}

// holds one rule applied to one system or one repository, and stays absent when the rule does not apply to it
export interface RuleCheck {
  rule: RuleId
  system: string
  repository?: { path: string; name: string }
  state: CheckState
  notes: Note[]
}

export interface Compliance {
  machine: string
  date: string
  checks: RuleCheck[]
  // lists the repositories that could not be read
  problems: Problem[]
}

export interface RuleResult {
  rule: Rule
  // gives those to fix first, then the unknown ones
  checks: RuleCheck[]
  passed: number
  failed: number
  unknown: number
}

const ORDER: CheckState[] = ['fail', 'unknown', 'pass']

// groups the checks by rule, the least followed first, for one system or for the whole machine,
// without the rules that apply to nothing
export function resultsOf(value: Compliance, system: string | undefined, scope: RuleScope): RuleResult[] {
  const results: RuleResult[] = []
  for (const rule of RULES.filter((one) => one.scope === scope)) {
    const checks = value.checks.filter((check) => check.rule === rule.id && (system === undefined || check.system === system))
    if (checks.length === 0) continue
    checks.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || (a.repository?.name ?? a.system).localeCompare(b.repository?.name ?? b.system))
    const count = (state: CheckState): number => checks.filter((check) => check.state === state).length
    results.push({ rule, checks, passed: count('pass'), failed: count('fail'), unknown: count('unknown') })
  }
  return results.sort((a, b) => a.passed / a.checks.length - b.passed / b.checks.length)
}

export interface Score {
  passed: number
  total: number
  percent: number
}

// gives each check the same weight, and rounds down so that 100% means that nothing is left
export function scoreOf(checks: RuleCheck[]): Score {
  const passed = checks.filter((check) => check.state === 'pass').length
  return { passed, total: checks.length, percent: checks.length === 0 ? 100 : Math.floor((passed / checks.length) * 100) }
}

export interface RepositoryResult {
  system: string
  path: string
  name: string
  checks: RuleCheck[]
  score: Score
}

// gives the score of each repository, the lowest first
export function repositoriesOf(value: Compliance, system?: string): RepositoryResult[] {
  const found = new Map<string, RuleCheck[]>()
  for (const check of value.checks) {
    if (!check.repository || (system !== undefined && check.system !== system)) continue
    const key = `${check.system}\n${check.repository.path}`
    found.set(key, [...(found.get(key) ?? []), check])
  }
  return [...found.values()]
    .flatMap((checks) => {
      const [{ system: id, repository }] = checks
      return repository ? [{ system: id, ...repository, checks, score: scoreOf(checks) }] : []
    })
    .sort((a, b) => a.score.passed / a.score.total - b.score.passed / b.score.total || a.name.localeCompare(b.name))
}

export interface Overview {
  all: Score
  systems: { system: string; score: Score }[]
  // stays absent on a machine without a repository
  repositories?: { score: Score; count: number; compliant: number }
}

// sums the whole machine in one score, and gives the parts it is made of
export function overviewOf(value: Compliance): Overview {
  const own = value.checks.filter((check) => !check.repository)
  const repositories = repositoriesOf(value)
  const compliant = repositories.filter((one) => one.score.passed === one.score.total).length
  return {
    all: scoreOf(value.checks),
    systems: [...new Set(own.map((check) => check.system))].map((system) => ({ system, score: scoreOf(own.filter((check) => check.system === system)) })),
    ...(repositories.length > 0
      ? { repositories: { score: scoreOf(repositories.flatMap((one) => one.checks)), count: repositories.length, compliant } }
      : {}),
  }
}
