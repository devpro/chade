import { posix } from 'node:path'
import { parseAllDocuments } from 'yaml'
import { isObject } from './config.js'
import { resolved, type Values } from './dockerfiles.js'

// reads the pipelines of each CI platform into one form, so that the rules do not depend on the platform,
// as plain text and without following what comes from another repository

export interface Reference {
  text: string
  // tells that the reference always gives the same content
  pinned: boolean
}

export interface Pipeline {
  // tells that the pipeline uses a part made to be shared
  shared: boolean
  // names the jobs that only have steps of their own
  raw: string[]
  // holds what comes from another repository
  references: Reference[]
  images: string[]
  // says what gives the token too many rights, and stays absent when the platform or the file has no such setting
  tokens?: string[]
  // says what runs a text or the code that anyone can send, absent in the same way
  scripts?: string[]
  // holds the files of the repository that the pipeline includes, as patterns from its root
  includes: string[]
}

export interface Platform {
  name: string
  // tells the files that the platform reads by itself
  matches: (file: string) => boolean
  // gives undefined for a file that is not a pipeline, so that it never counts as an empty one
  read: (text: string, owner: string | undefined) => Pipeline | undefined
}

type Mapping = Record<string, unknown>

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

// reads the merge keys, and the tags of a platform such as !reference as the plain values they hold
function documents(content: string): Mapping[] {
  try {
    const found = parseAllDocuments(content, { merge: true, logLevel: 'error' })
    if (!Array.isArray(found) || found.some((one) => one.errors.length > 0)) return []
    return found.map((one) => one.toJS() as unknown).filter(isObject)
  } catch {
    return []
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const mappings = (value: unknown): Mapping[] => (Array.isArray(value) ? value.filter(isObject) : [])

// reads an image given alone, or under a key with its settings
function imageOf(value: unknown, key: string): string[] {
  const image = isObject(value) ? value[key] : value
  return typeof image === 'string' ? [image] : []
}

// ─── GitHub Actions ────────────────────────────────────────────────────────

const DOCKER = 'docker://'

function usesOf(steps: unknown): string[] {
  return mappings(steps).flatMap((step) => (typeof step.uses === 'string' ? [step.uses] : []))
}

// recognizes $/ as well as ./, which both name the repository of the workflow
const isLocal = (target: string): boolean => /^(?:\.{1,2}|\$)\//.test(target)

function githubReferences(targets: string[]): Reference[] {
  return targets.filter((one) => !isLocal(one) && !one.startsWith(DOCKER)).map((text) => ({ text, pinned: COMMIT.test(text.split('@')[1] ?? '') }))
}

const dockerImages = (targets: string[]): string[] => targets.filter((one) => one.startsWith(DOCKER)).map((one) => one.slice(DOCKER.length))

// matches the texts of an event that its author writes, which a shell would run as commands
const UNTRUSTED = [
  /\bgithub\.head_ref\b/,
  /\bgithub\.event\.(?:issue|pull_request|discussion)\.(?:title|body)\b/,
  /\bgithub\.event\.(?:comment|review|review_comment)\.body\b/,
  /\bgithub\.event\.pull_request\.head\.(?:ref|label)\b/,
  /\bgithub\.event\.(?:head_commit|commits)\b.*\.(?:message|name|email)\b/,
  /\bgithub\.event\.workflow_run\.(?:head_branch|display_title|head_commit\.message)\b/,
]

// reads only what the platform replaces before the script runs
function hasUntrusted(script: string): boolean {
  return [...script.matchAll(/\$\{\{([^}]*)\}\}/g)].some(([, expression]) => UNTRUSTED.some((one) => one.test(expression)))
}

// names the events of a workflow, given as a text, a list or a mapping
function eventsOf(on: unknown): string[] {
  if (isObject(on)) return Object.keys(on)
  return [on].flat().filter((one) => typeof one === 'string')
}

function tokensOf(workflow: Mapping, jobs: [string, Mapping][]): string[] | undefined {
  const events = eventsOf(workflow.on)
  // leaves out a workflow that only others call, because it gets the permissions of its caller
  if (events.length > 0 && events.every((event) => event === 'workflow_call')) return undefined
  const found = workflow.permissions === 'write-all' ? ['gives every permission'] : []
  for (const [id, job] of jobs) {
    if (job.permissions === 'write-all') found.push(`the job ${id} gives every permission`)
    else if (job.permissions === undefined && workflow.permissions === undefined) found.push(`the job ${id} sets no permissions`)
  }
  return found
}

function scriptsOf(workflow: Mapping, jobs: [string, Mapping][]): string[] {
  const found: string[] = []
  // runs with the secrets of the repository, unlike pull_request
  const trusted = eventsOf(workflow.on).some((event) => event === 'pull_request_target' || event === 'workflow_run')
  for (const [id, job] of jobs) {
    for (const step of mappings(job.steps)) {
      const inputs = isObject(step.with) ? step.with : {}
      if ([step.run, inputs.script].some((one) => hasUntrusted(text(one)))) found.push(`the job ${id} puts a text of the event in a script`)
      if (!trusted || !text(step.uses).startsWith('actions/checkout@')) continue
      if (/head/.test(text(inputs.ref))) found.push(`the job ${id} checks out the code of a pull request with the secrets of the repository`)
    }
  }
  return [...new Set(found)]
}

function readWorkflow(content: string, owner: string | undefined): Pipeline | undefined {
  const workflow = documents(content).at(0)
  if (!workflow || !isObject(workflow.jobs)) return undefined
  const jobs = Object.entries(workflow.jobs).filter((entry): entry is [string, Mapping] => isObject(entry[1]))
  const tokens = tokensOf(workflow, jobs)
  const result: Pipeline = { shared: false, raw: [], references: [], images: [], includes: [], scripts: scriptsOf(workflow, jobs), ...(tokens ? { tokens } : {}) }
  for (const [id, job] of jobs) {
    const uses = usesOf(job.steps)
    const calls = typeof job.uses === 'string' ? [job.uses] : []
    const shared = calls.length > 0 || uses.some((one) => isLocal(one) || (owner !== undefined && one.toLowerCase().startsWith(`${owner}/`)))
    if (shared) result.shared = true
    else result.raw.push(id)
    const services = isObject(job.services) ? Object.values(job.services) : []
    result.references.push(...githubReferences([...calls, ...uses]))
    result.images.push(...[job.container, ...services].flatMap((one) => imageOf(one, 'image')), ...dockerImages(uses))
  }
  return result
}

// reads a composite action, which has no job but uses other actions
function readAction(content: string): Pipeline | undefined {
  const runs = documents(content)[0]?.runs
  if (!isObject(runs)) return undefined
  const uses = usesOf(runs.steps)
  return { shared: false, raw: [], references: githubReferences(uses), images: dockerImages(uses), includes: [] }
}

const isAction = (file: string): boolean => /(?:^|\/)action\.ya?ml$/i.test(file)

// ─── GitLab CI ─────────────────────────────────────────────────────────────

// lists the keys of a pipeline that are not a job
const KEYWORDS = new Set(['after_script', 'before_script', 'cache', 'default', 'image', 'include', 'services', 'spec', 'stages', 'types', 'variables', 'workflow'])

// gives the images of the proxy of GitLab the name they have on Docker Hub
const PREDEFINED: [string, string][] = ['CI_DEPENDENCY_PROXY_GROUP_IMAGE_PREFIX', 'CI_DEPENDENCY_PROXY_DIRECT_GROUP_IMAGE_PREFIX'].map((name) => [name, 'docker.io'])

const ofProject = (value: string): boolean => /\$\{?CI_PROJECT_PATH\b/.test(value)

function addInclude(entry: unknown, result: Pipeline): void {
  // reads a text alone as a file of the repository or as an address, as GitLab does
  if (typeof entry === 'string') return addInclude(/^https?:\/\//.test(entry) ? { remote: entry } : { local: entry }, result)
  if (!isObject(entry)) return
  const { local, component, project, remote } = entry
  if (typeof local === 'string') result.includes.push(local.replace(/^\//, ''))
  if (typeof component === 'string') {
    result.shared = true
    if (!ofProject(component)) result.references.push({ text: component, pinned: COMMIT.test(component.split('@')[1] ?? '') })
  }
  if (typeof project === 'string') {
    result.shared = true
    const ref = text(entry.ref)
    if (!ofProject(project)) result.references.push({ text: `${project}@${ref || 'its default branch'}`, pinned: COMMIT.test(ref) })
  }
  // pins a remote file by its hash, because an address has no commit
  if (typeof remote === 'string') result.references.push({ text: remote, pinned: typeof entry.integrity === 'string' })
}

function addIncludes(value: unknown, result: Pipeline): void {
  for (const entry of Array.isArray(value) ? value : [value]) addInclude(entry, result)
}

function addVariables(value: unknown, values: Values): Values {
  const result = new Map(values)
  for (const [name, given] of Object.entries(isObject(value) ? value : {})) {
    const plain = isObject(given) ? given.value : given
    if (typeof plain === 'string' || typeof plain === 'number') result.set(name, resolved(String(plain), result))
  }
  return result
}

// tells that a job runs commands of this file only, those of the jobs of the file that it extends included
function isRaw(job: Mapping, jobs: Map<string, Mapping>, seen: Mapping[] = []): boolean {
  if (seen.includes(job)) return false
  const parents = [job.extends].flat().filter((one) => typeof one === 'string')
  // takes a job that the file does not have as one of an include
  if (parents.some((name) => !jobs.has(name))) return false
  return job.script !== undefined || job.run !== undefined || parents.some((name) => isRaw(jobs.get(name) ?? {}, jobs, [...seen, job]))
}

function readGitlab(content: string): Pipeline | undefined {
  const found = documents(content)
  const main = found.at(-1)
  if (!main) return undefined
  // replaces the inputs of a component by their default values
  const inputs = found.length > 1 && isObject(found[0].spec) && isObject(found[0].spec.inputs) ? found[0].spec.inputs : {}
  const withInputs = (value: string): string =>
    value.replace(/\$\[\[\s*inputs\.([\w-]+)(?:[^\w\]-][^\]]*)?\]\]/g, (whole, name: string) => {
      const input = inputs[name]
      return isObject(input) && typeof input.default === 'string' ? input.default : whole
    })
  const result: Pipeline = { shared: false, raw: [], references: [], images: [], includes: [] }
  const variables = addVariables(main.variables, new Map(PREDEFINED))
  const addImages = (holder: Mapping, values: Values): void => {
    const services = Array.isArray(holder.services) ? holder.services : []
    result.images.push(...[holder.image, ...services].flatMap((one) => imageOf(one, 'name')).map((one) => resolved(withInputs(one), values)))
  }
  addIncludes(main.include, result)
  addImages(main, variables)
  if (isObject(main.default)) addImages(main.default, variables)
  const jobs = new Map(Object.entries(main).filter((entry): entry is [string, Mapping] => !KEYWORDS.has(entry[0]) && isObject(entry[1])))
  for (const [name, job] of jobs) {
    addImages(job, addVariables(job.variables, variables))
    if (isObject(job.trigger)) addIncludes(job.trigger.include, result)
    // leaves out a hidden job, which runs only through those that extend it
    if (!name.startsWith('.') && isRaw(job, jobs)) result.raw.push(withInputs(name))
  }
  return result
}

const isComponent = (file: string): boolean => /^templates\/(?:[^/]+|[^/]+\/template)\.ya?ml$/.test(file)

// recognizes a component by its header, because a Helm chart has a folder of the same name
function readComponent(content: string): Pipeline | undefined {
  return /^spec:/m.test(content.split(/^---\s*$/m).find((part) => part.trim() !== '') ?? '') ? readGitlab(content) : undefined
}

// ─── All the platforms ─────────────────────────────────────────────────────

export const PLATFORMS: Platform[] = [
  {
    name: 'GitHub Actions',
    matches: (file) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(file) || isAction(file),
    read: (content, owner) => readWorkflow(content, owner) ?? readAction(content),
  },
  { name: 'GitLab CI', matches: (file) => file === '.gitlab-ci.yml', read: readGitlab },
]

export interface PipelineFile {
  platform: string
  file: string
  // stays absent for a file that is not a pipeline that chade can read
  pipeline?: Pipeline
}

// matches * inside one folder, and ** in any, as GitLab does
function included(pattern: string, files: string[]): string[] {
  if (!pattern.includes('*')) return files.filter((file) => file === pattern)
  const source = pattern.split(/(\*+)/).map((part) => {
    if (part.startsWith('**')) return '.*'
    return part.startsWith('*') ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, String.raw`\$&`)
  })
  const expression = new RegExp(`^${source.join('')}$`)
  return files.filter((file) => expression.test(file))
}

// reads the pipelines of a repository, with the files of the repository that they include
export async function readPipelines(files: string[], read: (file: string) => Promise<string | undefined>, owner: string | undefined): Promise<PipelineFile[]> {
  const found: PipelineFile[] = []
  for (const platform of PLATFORMS) {
    const queue = files.filter(platform.matches)
    // reads each file once, because two pipelines can include each other
    for (const file of queue) {
      const content = await read(file)
      if (content === undefined) continue
      const pipeline = platform.read(content, owner)
      found.push({ platform: platform.name, file, ...(pipeline ? { pipeline } : {}) })
      const more = (pipeline?.includes ?? []).flatMap((pattern) => included(posix.normalize(pattern), files))
      queue.push(...new Set(more.filter((one) => !queue.includes(one))))
    }
  }
  for (const file of files.filter(isComponent)) {
    const pipeline = readComponent((await read(file)) ?? '')
    if (pipeline) found.push({ platform: 'GitLab CI', file, pipeline })
  }
  return found
}
