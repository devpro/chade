import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { batchSsh, createActions, fetchReport, fetchRepositories, RequestError, selectRepositories, type FetchJob, type Root, type Run } from '../src/index.js'

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Ada',
  GIT_AUTHOR_EMAIL: 'ada@example.test',
  GIT_COMMITTER_NAME: 'Ada',
  GIT_COMMITTER_EMAIL: 'ada@example.test',
}

const run: Run = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd: options.cwd, env: { ...env, ...options.env } }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
    })
  })

async function git(folder: string, ...args: string[]): Promise<string> {
  const result = await run('git', ['-C', folder, ...args])
  assert.equal(result.code, 0, `git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

const separator = process.platform === 'win32' ? '\\' : '/'

// Repositories under repos, each a clone of its own remote, with a commit pushed from another clone that they have not fetched yet.
async function machine(names: string[]): Promise<{ root: Root; work: (name: string) => string }> {
  const folder = await mkdtemp(join(tmpdir(), 'chade-fetch-'))
  const repos = join(folder, 'repos')
  await mkdir(repos)
  for (const name of names) {
    const origin = join(folder, `${name}.git`)
    const other = join(folder, `${name}-other`)
    await mkdir(origin)
    await git(origin, 'init', '--quiet', '--bare', '--initial-branch=main')
    await git(folder, 'clone', '--quiet', origin, other)
    await writeFile(join(other, 'a.txt'), 'one\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'Start')
    await git(other, 'push', '--quiet', 'origin', 'main')
    await git(repos, 'clone', '--quiet', origin, name)
    await writeFile(join(other, 'b.txt'), 'two\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'Add b')
    await git(other, 'push', '--quiet')
  }
  return { root: { system: 'linux', folder: repos, path: repos, separator, git: 'git' }, work: (name) => join(repos, name) }
}

test('the repositories selected are fetched, and a path that names none is given back', async () => {
  const { root, work } = await machine(['one', 'two'])
  const { jobs, unknown } = await selectRepositories([root], 'linux', [work('one'), join(root.path, 'none')])
  assert.deepEqual(unknown, [join(root.path, 'none')])
  const results = await fetchRepositories(jobs, run)
  assert.deepEqual(results.map(({ name, outcome }) => ({ name, outcome })), [{ name: 'one', outcome: 'fetched' }])
  assert.equal(await git(work('one'), 'rev-list', '--count', 'HEAD..origin/main'), '1')
  assert.equal(await git(work('two'), 'rev-list', '--count', 'HEAD..origin/main'), '0')
  assert.equal((await selectRepositories([root], 'windows')).jobs.length, 0)
  assert.equal((await selectRepositories([root])).jobs.length, 2)
})

test('a repository that asks for credentials stops the fetch, and the others are not started', async () => {
  const root: Root = { system: 'linux', folder: '/nowhere', path: '/repos', separator: '/', git: 'git' }
  const jobs: FetchJob[] = Array.from({ length: 10 }, (_, index) => ({ root, relative: [`r${index}`] }))
  const fetched: string[] = []
  const fake: Run = async (_command, args, options) => {
    if (args.includes('config')) return { code: 1, stdout: '', stderr: '' }
    const path = args[1]
    fetched.push(path)
    assert.equal(options?.env?.GIT_TERMINAL_PROMPT, '0')
    assert.ok(args.includes('credential.interactive=never'))
    if (path === '/repos/r0') return { code: 128, stdout: '', stderr: "fatal: could not read Username for 'https://example.test': terminal prompts disabled" }
    return { code: 0, stdout: '', stderr: '' }
  }
  const results = await fetchRepositories(jobs, fake)
  assert.equal(results[0].outcome, 'credentials')
  assert.ok(results.slice(1).some((result) => result.outcome === 'skipped'))
  assert.equal(fetched.length, results.filter((result) => result.outcome !== 'skipped').length)
  const report = fetchReport(results)
  assert.match(report, /^Fetched \d of 10 repositories, 1 failed, \d not started\n/)
  assert.match(report, /r0 asks for credentials, so the fetch stopped/)
})

test('a real remote that asks for a password fails at once, as a request for credentials', async () => {
  const { root, work } = await machine(['one', 'two'])
  const server = createServer((_request, response) => response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { port } = server.address() as AddressInfo
    await git(work('one'), 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/one.git`)
    const results = await fetchRepositories((await selectRepositories([root])).jobs, run)
    assert.equal(results[0].outcome, 'credentials', results[0].output)
  } finally {
    server.close()
  }
})

test('ssh gets BatchMode only when it is OpenSSH', () => {
  assert.equal(batchSsh('ssh'), 'ssh -o BatchMode=yes')
  assert.equal(batchSsh('"C:/Program Files/OpenSSH/ssh.exe" -i key'), '"C:/Program Files/OpenSSH/ssh.exe" -i key -o BatchMode=yes')
  assert.equal(batchSsh('/usr/bin/ssh -F config'), '/usr/bin/ssh -F config -o BatchMode=yes')
  assert.equal(batchSsh('plink -batch'), undefined)
  assert.equal(batchSsh('C:\\PuTTY\\plink.exe'), undefined)
})

test('the fetch route refuses a path that is no repository, and gives what was fetched', async () => {
  const { root, work } = await machine(['one'])
  const options = { version: '1.2.3', machine: 'TEST-PC', roots: async () => [root], store: async () => '', report: async () => ({ machine: 'TEST-PC', date: '', sections: [] }), run }
  const actions = createActions(options)
  await assert.rejects(actions.fetch({ system: 'linux', paths: [join(root.path, 'none')] }), (error: RequestError) => error.status === 404)
  await assert.rejects(actions.fetch({ paths: 'one' }), (error: RequestError) => error.status === 400)
  const { output } = (await actions.fetch({ system: 'linux', paths: [work('one')] })) as { output: string }
  assert.equal(output, 'Fetched 1 of 1 repository')
})

test('what git, Git for Windows, the Git Credential Manager and ssh say instead of a prompt is a request for credentials', async () => {
  const root: Root = { system: 'windows', folder: 'C:\\nowhere', path: 'C:\\repos', separator: '\\', git: 'git.exe' }
  const answers = [
    "fatal: could not read Username for 'https://example.test': terminal prompts disabled",
    'fatal: unable to get password from user',
    'fatal: Cannot prompt because user interactivity has been disabled.',
    'git@example.test: Permission denied (publickey).',
    'Host key verification failed.',
  ]
  for (const answer of answers) {
    const fake: Run = async (_command, args) => (args.includes('config') ? { code: 1, stdout: '', stderr: '' } : { code: 128, stdout: '', stderr: answer })
    const [result] = await fetchRepositories([{ root, relative: ['one'] }], fake)
    assert.equal(result.outcome, 'credentials', answer)
  }
  const fake: Run = async () => ({ code: 128, stdout: '', stderr: "fatal: repository 'https://example.test/one.git/' not found" })
  assert.equal((await fetchRepositories([{ root, relative: ['one'] }], fake))[0].outcome, 'failed')
})
