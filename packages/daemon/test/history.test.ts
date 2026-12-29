import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'
import { createApi, parseBranches, parseChangedFiles, parseChanges, parseCommits, parseTags, RequestError, webAddress, type Detail, type Diff, type FilePatch, type Root, type Run } from '../src/index.js'

const env = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

const run: Run = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd: options.cwd, env, encoding: options.encoding ?? 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })
    })
  })

async function git(folder: string, ...args: string[]): Promise<string> {
  const identity = ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.test', '-c', 'commit.gpgsign=false']
  const result = await run('git', ['-C', folder, ...identity, ...args])
  assert.equal(result.code, 0, `git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

test('branches read with their upstream and what they are ahead and behind by, the HEAD of a remote left out', () => {
  const text = [
    'refs/heads/main\0aaa\0origin/main\0ahead 2, behind 1\0*',
    'refs/heads/old\0bbb\0origin/old\0gone\0 ',
    'refs/heads/local\0ccc\0\0\0 ',
    'refs/remotes/origin/HEAD\0aaa\0\0\0 ',
    'refs/remotes/origin/main\0ddd\0\0\0 ',
    '',
  ].join('\n')
  assert.deepEqual(parseBranches(text), [
    { name: 'main', remote: false, head: true, commit: 'aaa', upstream: 'origin/main', ahead: 2, behind: 1 },
    { name: 'old', remote: false, head: false, commit: 'bbb', upstream: 'origin/old', gone: true },
    { name: 'local', remote: false, head: false, commit: 'ccc' },
    { name: 'origin/main', remote: true, head: false, commit: 'ddd' },
  ])
})

test('commits read with their parents and the names pointing at them', () => {
  const text = ['c3\0c2 b1\0Ada\x002026-11-10T10:00:00+01:00\0HEAD -> main, tag: v1.0, origin/main\0Merge the feature', 'c1\0\0Ada\x002026-11-09T10:00:00+01:00\0\0Start', ''].join('\n')
  assert.deepEqual(parseCommits(text), [
    { hash: 'c3', parents: ['c2', 'b1'], author: 'Ada', date: '2026-11-10T10:00:00+01:00', refs: ['HEAD -> main', 'tag: v1.0', 'origin/main'], subject: 'Merge the feature' },
    { hash: 'c1', parents: [], author: 'Ada', date: '2026-11-09T10:00:00+01:00', refs: [], subject: 'Start' },
  ])
})

test('tags read with the commit they point at, through the tag object of an annotated one', () => {
  assert.deepEqual(parseTags(['refs/tags/v2.0\0tag2\0c2', 'refs/tags/release/v1.0\0c1\0', ''].join('\n')), [
    { name: 'v2.0', commit: 'c2' },
    { name: 'release/v1.0', commit: 'c1' },
  ])
})

test('changed files read with what is staged and what is not, a renamed one with its earlier path', () => {
  assert.deepEqual(parseChanges('M  staged.txt\0 M edited.txt\0MM both.txt\0R  new name.txt\0old name.txt\0?? notes.txt\0UU conflict.txt\0'), [
    { path: 'staged.txt', staged: 'M', unstaged: ' ' },
    { path: 'edited.txt', staged: ' ', unstaged: 'M' },
    { path: 'both.txt', staged: 'M', unstaged: 'M' },
    { path: 'new name.txt', staged: 'R', unstaged: ' ', from: 'old name.txt' },
    { path: 'notes.txt', staged: ' ', unstaged: '?' },
    { path: 'conflict.txt', staged: 'U', unstaged: 'U' },
  ])
})

test('the page of a remote on the web, at a branch on the forges whose page of a branch is known', () => {
  assert.equal(webAddress('git@github.com:ada/work.git', 'main'), 'https://github.com/ada/work/tree/main')
  assert.equal(webAddress('https://github.com/ada/work', 'feature/graph #2'), 'https://github.com/ada/work/tree/feature/graph%20%232')
  assert.equal(webAddress('ssh://git@gitlab.com:22/group/sub/work.git', 'main'), 'https://gitlab.com/group/sub/work/-/tree/main')
  assert.equal(webAddress('https://ada:secret@bitbucket.org/ada/work.git/', 'main'), 'https://bitbucket.org/ada/work/src/main')
  assert.equal(webAddress('https://git.example.test:8443/ada/work.git', 'main'), 'https://git.example.test:8443/ada/work')
  assert.equal(webAddress('git@github.com:ada/work.git'), 'https://github.com/ada/work')
  // returns no web page for folder remotes, local network hosts or bare hosts
  for (const remote of ['/srv/git/work.git', 'C:\\repos\\work.git', 'file:///srv/git/work.git', 'nas:work.git', 'https://github.com/']) {
    assert.equal(webAddress(remote, 'main'), undefined, remote)
  }
})

let root: Root
let work: string
let api: ReturnType<typeof createApi>

const query = (values: Record<string, string>) => new URLSearchParams(values)

before(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'chade-history-'))
  work = join(folder, 'repos', 'work')
  await mkdir(work, { recursive: true })
  await git(work, 'init', '--quiet', '--initial-branch=main')
  await writeFile(join(work, 'a.txt'), 'one\ntwo\n')
  await writeFile(join(work, 'gone.txt'), 'bye\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'Start')
  await git(work, 'switch', '--quiet', '--create', 'feature')
  await writeFile(join(work, 'b.txt'), 'feature\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'Add b')
  await git(work, 'switch', '--quiet', 'main')
  await writeFile(join(work, 'a.txt'), 'one\n2\n')
  await rm(join(work, 'gone.txt'))
  await git(work, 'commit', '--quiet', '-am', 'Change a, and remove a file\n\nWith a body.')
  await git(work, 'merge', '--quiet', '--no-ff', '-m', 'Merge feature', 'feature')
  await git(work, 'tag', 'v1.0')
  // prepares one staged, one unstaged and one untracked change
  await rename(join(work, 'b.txt'), join(work, 'c.txt'))
  await git(work, 'add', '--all')
  await writeFile(join(work, 'a.txt'), 'one\n2\nthree\n')
  await writeFile(join(work, 'new.txt'), 'new\n')
  root = { system: 'linux', folder: join(folder, 'repos'), path: join(folder, 'repos'), separator: process.platform === 'win32' ? '\\' : '/', git: 'git' }
  api = createApi({ version: '1.2.3', machine: 'TEST-PC', roots: async () => [root], store: async () => '', report: async () => ({ machine: 'TEST-PC', date: '', sections: [] }), run })
})

test('a repository gives its branches, its history from the newest commit, and the files changed', async () => {
  const detail = (await api.repository(query({ system: 'linux', path: work }))) as Detail
  assert.equal(detail.repository.name, 'work')
  assert.equal(detail.repository.branch, 'main')
  assert.deepEqual(
    detail.branches.map((branch) => [branch.name, branch.head]),
    [
      ['feature', false],
      ['main', true],
    ],
  )
  assert.deepEqual(detail.commits.map((commit) => commit.subject).sort(), ['Add b', 'Change a, and remove a file', 'Merge feature', 'Start'])
  const [merge] = detail.commits
  assert.equal(merge.subject, 'Merge feature')
  assert.equal(merge.parents.length, 2)
  assert.deepEqual(merge.refs, ['HEAD -> main', 'tag: v1.0'])
  assert.deepEqual(detail.tags, [{ name: 'v1.0', commit: merge.hash }])
  assert.equal(merge.author, 'Ada')
  assert.equal(detail.commits.at(-1)?.subject, 'Start')
  assert.equal(detail.more, false)
  // marks the commit amendable because no remote holds it yet
  assert.deepEqual(detail.last, { message: 'Merge feature', pushed: false })
  assert.deepEqual(detail.changes, [
    { path: 'a.txt', staged: ' ', unstaged: 'M' },
    { path: 'c.txt', staged: 'R', unstaged: ' ', from: 'b.txt' },
    { path: 'new.txt', staged: ' ', unstaged: '?' },
  ])
})

test('a repository gives the page of its remote, at the branch checked out once it is pushed', async () => {
  const forge = join(root.folder, 'forge')
  await mkdir(forge)
  await git(forge, 'init', '--quiet', '--initial-branch=main')
  await git(forge, 'commit', '--quiet', '--allow-empty', '-m', 'Start')
  const web = async () => ((await api.repository(query({ system: 'linux', path: forge }))) as Detail).web
  assert.equal(await web(), undefined)
  await git(forge, 'remote', 'add', 'origin', 'git@github.com:ada/forge.git')
  // links to the repository root when the branch has never been pushed
  assert.equal(await web(), 'https://github.com/ada/forge')
  await git(forge, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await git(forge, 'branch', '--quiet', '--set-upstream-to=origin/main')
  assert.equal(await web(), 'https://github.com/ada/forge/tree/main')
})

test('a hidden branch leaves out the commits no other branch, tag or HEAD reaches, and a name git does not list hides nothing', async () => {
  const side = join(root.folder, 'side')
  await mkdir(side)
  await git(side, 'init', '--quiet', '--initial-branch=main')
  await git(side, 'commit', '--quiet', '--allow-empty', '-m', 'Start')
  await git(side, 'switch', '--quiet', '--create', 'aside')
  await git(side, 'commit', '--quiet', '--allow-empty', '-m', 'Aside')
  await git(side, 'switch', '--quiet', 'main')
  await git(side, 'tag', '--annotate', '--message', 'First', 'v0.1')
  const subjects = async (...hide: string[]) => {
    const params = query({ system: 'linux', path: side })
    for (const name of hide) params.append('hide', name)
    return ((await api.repository(params)) as Detail).commits.map((commit) => commit.subject)
  }
  assert.deepEqual(await subjects(), ['Aside', 'Start'])
  assert.deepEqual(await subjects('aside'), ['Start'])
  // keeps HEAD visible and rejects unknown names or wildcard patterns when hiding branches
  assert.deepEqual(await subjects('main', '*', '--all'), ['Aside', 'Start'])
  const detail = (await api.repository(query({ system: 'linux', path: side }))) as Detail
  assert.deepEqual(detail.tags, [{ name: 'v0.1', commit: detail.commits[1].hash }])
})

test('a history longer than asked says there is more', async () => {
  const detail = (await api.repository(query({ system: 'linux', path: work, limit: '2' }))) as Detail
  assert.equal(detail.commits.length, 2)
  assert.equal(detail.more, true)
})

const filePatch = async (path: string, target: string, file: string): Promise<FilePatch> => (await api.diff(query({ system: 'linux', path, target, file }))) as FilePatch

test('changed files read with their counts, a renamed one with its earlier path, one in conflict left out', () => {
  const text =
    ':100644 100644 aaa bbb M\0a.txt\0:100644 100644 aaa bbb R086\0old.txt\0new.txt\0:000000 100644 000 bbb A\0logo.png\0:000000 100644 000 000 U\0c.txt\0:100644 100644 aaa 000 M\0c.txt\0' +
    '3\t2\ta.txt\x001\t0\t\0old.txt\0new.txt\0-\t-\tlogo.png\x000\t0\tc.txt\x004\t0\tc.txt\0'
  assert.deepEqual(parseChangedFiles(text), [
    { path: 'a.txt', status: 'M', binary: false, additions: 3, deletions: 2 },
    { path: 'new.txt', from: 'old.txt', status: 'R', binary: false, additions: 1, deletions: 0 },
    { path: 'logo.png', status: 'A', binary: true },
  ])
  assert.deepEqual(parseChangedFiles(''), [])
})

test('the diff of a commit gives its message and its files, a merge against its first parent', async () => {
  const detail = (await api.repository(query({ system: 'linux', path: work }))) as Detail
  const change = detail.commits.find((commit) => commit.subject.startsWith('Change a'))?.hash ?? ''
  const diff = (await api.diff(query({ system: 'linux', path: work, target: change }))) as Diff
  assert.equal(diff.commit?.message, 'Change a, and remove a file\n\nWith a body.')
  assert.equal(diff.commit?.email, 'ada@example.test')
  assert.deepEqual(diff.files, [
    { path: 'a.txt', status: 'M', binary: false, additions: 1, deletions: 1 },
    { path: 'gone.txt', status: 'D', binary: false, additions: 0, deletions: 1 },
  ])
  const changed = await filePatch(work, change, 'a.txt')
  assert.deepEqual(changed.file, diff.files[0])
  assert.match(changed.patch, /^-two$/m)
  assert.match(changed.patch, /^\+2$/m)
  assert.doesNotMatch(changed.patch, /gone/)
  assert.match((await filePatch(work, change, 'gone.txt')).patch, /^deleted file mode/m)
  const merge = (await api.diff(query({ system: 'linux', path: work, target: detail.commits[0].hash }))) as Diff
  assert.deepEqual(
    merge.files.map((file) => file.path),
    ['b.txt'],
  )
  assert.match((await filePatch(work, detail.commits[0].hash, 'b.txt')).patch, /^\+feature$/m)
})

test('the diff of the working tree is what is staged, or what is changed and not staged', async () => {
  const files = async (target: string) => ((await api.diff(query({ system: 'linux', path: work, target }))) as Diff).files
  assert.deepEqual(await files('staged'), [{ path: 'c.txt', from: 'b.txt', status: 'R', binary: false, additions: 0, deletions: 0 }])
  assert.match((await filePatch(work, 'staged', 'c.txt')).patch, /^rename from b\.txt$/m)
  assert.deepEqual(await files('unstaged'), [{ path: 'a.txt', status: 'M', binary: false, additions: 1, deletions: 0 }])
  assert.match((await filePatch(work, 'unstaged', 'a.txt')).patch, /^\+three$/m)
  // reports an untracked file as added with all lines counted
  assert.deepEqual(await files('untracked'), [{ path: 'new.txt', status: 'A', binary: false, additions: 1, deletions: 0 }])
  const untracked = await filePatch(work, 'untracked', 'new.txt')
  assert.match(untracked.patch, /^new file mode/m)
  assert.match(untracked.patch, /^\+new$/m)
})

test('a large commit lists its every file, and gives the changes of each one whole', async () => {
  const large = join(root.folder, 'large')
  await mkdir(large)
  await git(large, 'init', '--quiet', '--initial-branch=main')
  const content = `${'x'.repeat(3 * 1024 * 1024)}\n`
  await writeFile(join(large, 'a.min.js'), content)
  await writeFile(join(large, 'b.txt'), 'after the large one\n')
  // tests a path containing glob characters to ensure it matches literally
  await writeFile(join(large, '[b].txt'), 'brackets\n')
  await git(large, 'add', '.')
  await git(large, 'commit', '--quiet', '-m', 'Large')
  const target = await git(large, 'rev-parse', 'HEAD')
  const { files } = (await api.diff(query({ system: 'linux', path: large, target }))) as Diff
  assert.deepEqual(files.map((file) => file.path).sort(), ['[b].txt', 'a.min.js', 'b.txt'])
  assert.ok((await filePatch(large, target, 'a.min.js')).patch.includes(`+${content}`))
  const brackets = await filePatch(large, target, '[b].txt')
  assert.match(brackets.patch, /^\+brackets$/m)
  assert.doesNotMatch(brackets.patch, /after/)
})

test('an image comes with what it was before and what it is after, in a commit and in the working tree', async () => {
  const folder = join(root.folder, 'pictures')
  await mkdir(folder)
  await git(folder, 'init', '--quiet', '--initial-branch=main')
  // holds bytes that are not valid UTF-8, which a read as text would damage
  const bytes = (last: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, last])
  const url = (last: number, type = 'image/png') => `data:${type};base64,${bytes(last).toString('base64')}`
  const save = async (subject: string): Promise<string> => {
    await git(folder, 'add', '--all')
    await git(folder, 'commit', '--quiet', '-m', subject)
    return git(folder, 'rev-parse', 'HEAD')
  }
  await writeFile(join(folder, 'logo.png'), bytes(1))
  await writeFile(join(folder, 'photo.JPG'), bytes(1))
  await writeFile(join(folder, 'data.bin'), bytes(1))
  const first = await save('Add')
  assert.deepEqual((await filePatch(folder, first, 'logo.png')).pictures, [{ side: 'after', url: url(1) }])
  assert.deepEqual((await filePatch(folder, first, 'photo.JPG')).pictures, [{ side: 'after', url: url(1, 'image/jpeg') }])
  assert.equal((await filePatch(folder, first, 'data.bin')).pictures, undefined)

  await writeFile(join(folder, 'logo.png'), bytes(2))
  await rm(join(folder, 'photo.JPG'))
  const second = await save('Change')
  assert.deepEqual((await filePatch(folder, second, 'logo.png')).pictures, [
    { side: 'before', url: url(1) },
    { side: 'after', url: url(2) },
  ])
  assert.deepEqual((await filePatch(folder, second, 'photo.JPG')).pictures, [{ side: 'before', url: url(1, 'image/jpeg') }])

  // shows the image once when only its name changed
  await git(folder, 'mv', 'logo.png', 'mark.png')
  assert.deepEqual((await filePatch(folder, 'staged', 'mark.png')).pictures, [{ side: 'after', url: url(2) }])
  await save('Rename')

  await writeFile(join(folder, 'mark.png'), bytes(3))
  await git(folder, 'add', '--all')
  await writeFile(join(folder, 'mark.png'), bytes(4))
  await writeFile(join(folder, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
  assert.deepEqual((await filePatch(folder, 'staged', 'mark.png')).pictures, [
    { side: 'before', url: url(2) },
    { side: 'after', url: url(3) },
  ])
  assert.deepEqual((await filePatch(folder, 'unstaged', 'mark.png')).pictures, [
    { side: 'before', url: url(3) },
    { side: 'after', url: url(4) },
  ])
  // keeps the lines of an SVG file beside its image
  const icon = await filePatch(folder, 'untracked', 'icon.svg')
  assert.match(icon.pictures?.[0].url ?? '', /^data:image\/svg\+xml;base64,/)
  assert.match(icon.patch, /^\+<svg/m)
})

test('an image that is too large, or a link to a file elsewhere, is said and not read', async () => {
  const folder = join(root.folder, 'unread')
  await mkdir(folder)
  await git(folder, 'init', '--quiet', '--initial-branch=main')
  await writeFile(join(folder, 'large.png'), Buffer.alloc(20 * 1024 * 1024 + 1))
  assert.deepEqual((await filePatch(folder, 'untracked', 'large.png')).pictures, [{ side: 'after', error: 'The image is larger than 20 MB.' }])
  await git(folder, 'add', '--all')
  assert.deepEqual((await filePatch(folder, 'staged', 'large.png')).pictures, [{ side: 'after', error: 'The image is larger than 20 MB.' }])
  // needs a right that a user of Windows does not have by default
  if (process.platform === 'win32') return
  await symlink('/etc/hostname', join(folder, 'link.png'))
  assert.deepEqual((await filePatch(folder, 'untracked', 'link.png')).pictures, [{ side: 'after', error: 'The image is not a regular file.' }])
})

test('every untracked file is listed, a repository inside of the repository with no line', async () => {
  const many = join(root.folder, 'many')
  await mkdir(join(many, 'nested'), { recursive: true })
  await git(many, 'init', '--quiet', '--initial-branch=main')
  await git(join(many, 'nested'), 'init', '--quiet', '--initial-branch=main')
  await git(join(many, 'nested'), 'commit', '--quiet', '--allow-empty', '-m', 'Start')
  for (let index = 100; index < 305; index++) await writeFile(join(many, `f${index}.txt`), 'line\n')
  const { files } = (await api.diff(query({ system: 'linux', path: many, target: 'untracked' }))) as Diff
  assert.equal(files.length, 206)
  assert.equal(files[0].additions, 1)
  // omits line counts past the untracked cap while keeping the file listed and readable
  assert.equal(files[204].additions, undefined)
  assert.match((await filePatch(many, 'untracked', 'f304.txt')).patch, /^\+line$/m)
  assert.equal((await filePatch(many, 'untracked', 'nested/')).patch, '')
})

test('a request reaches only a repository under the repos folders, and only a commit by its full hash', async () => {
  const status = async (call: Promise<unknown>) => {
    try {
      await call
      return 200
    } catch (error) {
      return error instanceof RequestError ? error.status : 500
    }
  }
  assert.equal(await status(api.repository(query({ system: 'linux' }))), 400)
  assert.equal(await status(api.repository(query({ system: 'linux', path: join(work, '..', '..') }))), 404)
  assert.equal(await status(api.repository(query({ system: 'linux', path: '/' }))), 404)
  assert.equal(await status(api.repository(query({ system: 'windows', path: work }))), 404)
  assert.equal(await status(api.diff(query({ system: 'linux', path: '/etc', target: 'staged' }))), 404)
  for (const target of ['', 'HEAD', 'main', '--output=/tmp/x', 'abc123', '-p']) {
    assert.equal(await status(api.diff(query({ system: 'linux', path: work, target }))), 400, target)
  }
  for (const [target, file] of [
    ['staged', 'a.txt'],
    ['unstaged', '*'],
    ['untracked', '../../etc/passwd'],
    ['untracked', 'a.txt'],
  ]) {
    assert.equal(await status(api.diff(query({ system: 'linux', path: work, target, file }))), 404, file)
  }
  // returns 500 from git rather than 400 for a valid hash that names no commit
  assert.equal(await status(api.diff(query({ system: 'linux', path: work, target: '0'.repeat(40) }))), 500)
})
