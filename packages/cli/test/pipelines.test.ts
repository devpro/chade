import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readPipelines, type Pipeline } from '../src/pipelines.js'

const HASH = 'a'.repeat(40)

async function readAll(files: Record<string, string>, owner?: string) {
  return readPipelines(Object.keys(files), async (file) => files[file], owner)
}

async function readOne(file: string, text: string, owner?: string): Promise<Pipeline | undefined> {
  return (await readAll({ [file]: text }, owner))[0].pipeline
}

const github = (text: string, owner?: string) => readOne('.github/workflows/ci.yml', text, owner)
const gitlab = (text: string) => readOne('.gitlab-ci.yml', text)

test('a GitHub workflow gives what it shares, its jobs of its own, its references and its images', async () => {
  const read = await github(
    `
on: push
permissions: {}
jobs:
  lint:
    uses: other/parts/.github/workflows/lint.yml@main
  own:
    steps: [{ uses: Owner/parts/x@${HASH} }, { uses: ./actions/y }, { uses: $/actions/z }]
  test:
    container: node:24
    services:
      db: { image: 'mongo:8' }
    steps:
      - uses: actions/checkout@v7
      - uses: docker://alpine:3.25
`,
    'owner',
  )
  assert.equal(read?.shared, true)
  assert.deepEqual(read?.raw, ['test'])
  assert.deepEqual(read?.references, [
    { text: 'other/parts/.github/workflows/lint.yml@main', pinned: false },
    { text: `Owner/parts/x@${HASH}`, pinned: true },
    { text: 'actions/checkout@v7', pinned: false },
  ])
  assert.deepEqual(read?.images, ['node:24', 'mongo:8', 'alpine:3.25'])
  assert.equal(await github('jobs: ['), undefined)
  assert.equal(await github('name: x'), undefined)
  assert.deepEqual((await readOne('actions/x/action.yml', 'runs:\n  steps:\n    - uses: a/b@v1\n'))?.references, [{ text: 'a/b@v1', pinned: false }])
})

test('the token of a GitHub workflow is limited by the workflow or by each job', async () => {
  const jobs = 'jobs:\n  a:\n    steps: []\n  b:\n    permissions: { contents: read }\n    steps: []\n'
  assert.deepEqual((await github(`on: push\n${jobs}`))?.tokens, ['the job a sets no permissions'])
  assert.deepEqual((await github(`on: [push]\npermissions: write-all\n${jobs}`))?.tokens, ['gives every permission'])
  assert.deepEqual((await github(`on: push\npermissions: read-all\n${jobs}`))?.tokens, [])
  // gets the permissions of its caller
  assert.equal((await github(`on:\n  workflow_call:\n${jobs}`))?.tokens, undefined)
})

test('a GitHub workflow runs no text nor code that anyone can send', async () => {
  const scripts = async (on: string, step: string) => (await github(`on: ${on}\njobs:\n  a:\n    steps:\n      - ${step}\n`))?.scripts
  const text = ['the job a puts a text of the event in a script']
  assert.deepEqual(await scripts('issues', 'run: echo "${{ github.event.issue.title }}"'), text)
  assert.deepEqual(await scripts('push', "run: echo '${{ github.event.head_commit.message }}'"), text)
  assert.deepEqual(await scripts('issues', '{ uses: actions/github-script@v8, with: { script: "f(`${{ github.event.comment.body }}`)" } }'), text)
  assert.deepEqual(await scripts('issues', '{ run: echo "$TITLE", env: { TITLE: "${{ github.event.issue.title }}" } }'), [])
  assert.deepEqual(await scripts('push', 'run: echo ${{ github.event.issue.number }} ${{ github.sha }}'), [])
  const checkout = '{ uses: actions/checkout@v7, with: { ref: "${{ github.event.pull_request.head.sha }}" } }'
  assert.deepEqual(await scripts('pull_request_target', checkout), ['the job a checks out the code of a pull request with the secrets of the repository'])
  assert.deepEqual(await scripts('pull_request', checkout), [])
})

test('a GitLab pipeline gives its includes, and each by whether it is pinned', async () => {
  const read = await gitlab(`
include:
  - component: $CI_SERVER_FQDN/$CI_PROJECT_PATH/own@$CI_COMMIT_SHA
  - component: gitlab.com/group/parts/lint@${HASH}
  - component: gitlab.com/group/parts/lint@1.0
  - { project: group/ci, ref: ${HASH}, file: /a.yml }
  - { project: group/ci, file: /a.yml }
  - https://example.test/a.yml
  - { remote: https://example.test/b.yml, integrity: sha256-abc }
  - template: Security/SAST.gitlab-ci.yml
`)
  assert.equal(read?.shared, true)
  assert.deepEqual(read?.references.map((one) => [one.text, one.pinned]), [
    [`gitlab.com/group/parts/lint@${HASH}`, true],
    ['gitlab.com/group/parts/lint@1.0', false],
    [`group/ci@${HASH}`, true],
    ['group/ci@its default branch', false],
    ['https://example.test/a.yml', false],
    ['https://example.test/b.yml', true],
  ])
  assert.equal((await gitlab('include: { template: Security/SAST.gitlab-ci.yml }'))?.shared, false)
  assert.equal(await gitlab('include: ['), undefined)
})

test('a job of GitLab is raw when it runs commands of the repository only', async () => {
  const read = await gitlab(`
stages: [test]
default:
  image: node:24
variables:
  TAG: { value: '3.25', description: x }
.base:
  script: [ls]
.shared: &shared
  image: { name: 'alpine:$TAG' }
raw:
  <<: *shared
  script: [!reference [.base, script]]
extended:
  extends: .base
  variables: { TAG: '1' }
  services: ['mongo:$TAG', { name: '\${CI_DEPENDENCY_PROXY_GROUP_IMAGE_PREFIX}/redis:8' }, '$UNKNOWN']
of-an-include:
  extends: [.from-elsewhere]
  script: [ls]
changed:
  rules: [{ when: never }]
child:
  trigger: { include: [{ component: gitlab.com/a/b/c@1 }] }
`)
  assert.deepEqual(read?.raw, ['raw', 'extended'])
  assert.deepEqual(read?.images, ['node:24', 'alpine:3.25', 'alpine:3.25', 'mongo:1', 'docker.io/redis:8', '$UNKNOWN'])
  assert.equal(read?.shared, true)
})

test('the files that a GitLab pipeline includes are read once, and the components by their header', async () => {
  const files = {
    '.gitlab-ci.yml': 'include: [/ci/a.yml, { local: "jobs/*.yml" }]',
    'ci/a.yml': 'include: .gitlab-ci.yml\na:\n  script: [ls]\n',
    'jobs/b.yml': 'b:\n  script: [ls]\n',
    'jobs/deep/c.yml': 'c:\n  script: [ls]\n',
    'templates/lint.yml': 'spec:\n  inputs:\n    as: { default: lint }\n    image: { default: "node:24" }\n---\n"$[[ inputs.as ]]":\n  image: $[[ inputs.image | expand_vars ]]\n  script: [ls]\n',
    'templates/deployment.yaml': 'kind: Deployment\nmetadata: { name: x }\n',
  }
  const read = await readAll(files)
  assert.deepEqual(read.map((one) => [one.file, one.pipeline?.raw]), [['.gitlab-ci.yml', []], ['ci/a.yml', ['a']], ['jobs/b.yml', ['b']], ['templates/lint.yml', ['lint']]])
  assert.deepEqual(read.at(-1)?.pipeline?.images, ['node:24'])
})
