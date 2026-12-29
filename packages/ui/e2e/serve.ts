// starts the real chade ui server over the built UI and temporary git repositories covering every interface state
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { createActions, createApi, startServer, type Compliance, type DataChange, type Disk, type Inventory, type Report, type Root, type Run, type Scan } from '@chade/daemon'

const here = fileURLToPath(new URL('.', import.meta.url))
const stateFile = process.env.E2E_STATE
if (!stateFile) throw new Error('E2E_STATE names the file the tests read the address from')

const root = mkdtempSync(join(tmpdir(), 'chade-e2e-'))
process.on('exit', () => {
  rmSync(root, { recursive: true, force: true })
  rmSync(stateFile, { force: true })
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0))

// isolates git configuration from the host environment so fixture repositories behave identically everywhere
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'e2e',
  GIT_AUTHOR_EMAIL: 'e2e@example.test',
  GIT_COMMITTER_NAME: 'e2e',
  GIT_COMMITTER_EMAIL: 'e2e@example.test',
}

function git(folder: string, ...args: string[]): string {
  return execFileSync('git', ['-C', folder, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function commit(folder: string, file: string, content: string, subject: string): void {
  writeFileSync(join(folder, file), content)
  git(folder, 'add', '--all')
  git(folder, 'commit', '--quiet', '--message', subject)
}

// creates a fixture repository with one commit on main, pushed to a bare remote unless disabled
function repository(system: string, name: string, options: { push?: boolean } = {}): string {
  const folder = join(root, system, name)
  mkdirSync(folder, { recursive: true })
  git(folder, 'init', '--quiet', '--initial-branch=main')
  commit(folder, 'README.md', `# ${name}\n`, `Start ${name}`)
  if (options.push !== false) {
    const remote = join(root, 'remotes', `${system}-${name.replaceAll('/', '-')}.git`)
    mkdirSync(remote, { recursive: true })
    git(remote, 'init', '--quiet', '--bare', '--initial-branch=main')
    git(folder, 'remote', 'add', 'origin', remote)
    git(folder, 'push', '--quiet', '--set-upstream', 'origin', 'main')
  }
  return folder
}

// rewrites a forge remote URL via insteadOf so git still fetches from the local test remote
function knownAs(folder: string, remote: string, url: string): void {
  git(folder, 'config', `url.${join(root, 'remotes', `${remote}.git`)}.insteadOf`, url)
  git(folder, 'remote', 'set-url', 'origin', url)
}

// creates more tags than the initial collapsed view displays
const clean = repository('wsl-ubuntu', 'clean')
writeFileSync(join(clean, 'package.json'), '{}\n')
writeFileSync(join(clean, 'Dockerfile'), 'FROM node:24-alpine\n')
commit(clean, 'main.tf', '', 'Start clean')
git(clean, 'push', '--quiet')
for (let index = 1; index <= 25; index++) git(clean, 'tag', `v0.${index}`)

const ahead = repository('wsl-ubuntu', 'ahead')
knownAs(ahead, 'wsl-ubuntu-ahead', 'git@gitlab.com:chade-e2e/ahead.git')
commit(ahead, 'a.txt', 'one\n', 'Add a file that is not pushed yet')
commit(ahead, 'a.txt', 'two\n', 'Change the file, which <b>is not</b> markup')

// creates a repository behind its remote by one fetched commit from another clone
const behind = repository('wsl-ubuntu', 'behind')
const other = join(root, 'other-clone')
git(root, 'clone', '--quiet', join(root, 'remotes', 'wsl-ubuntu-behind.git'), other)
commit(other, 'b.txt', 'pushed from elsewhere\n', 'Add a file from another machine')
git(other, 'push', '--quiet')
git(behind, 'fetch', '--quiet')

const dirty = repository('wsl-ubuntu', 'dirty')
knownAs(dirty, 'wsl-ubuntu-dirty', 'https://chade-e2e@dev.azure.com/chade-e2e/system/_git/dirty')
writeFileSync(join(dirty, 'README.md'), '# dirty, edited\n')
writeFileSync(join(dirty, 'notes.txt'), 'not tracked\n')
writeFileSync(join(dirty, 'todo.txt'), 'not tracked either\n')

const feature = repository('wsl-ubuntu', 'group/feature')
git(feature, 'switch', '--quiet', '--create', 'feature/never-pushed')

const detached = repository('wsl-ubuntu', 'detached')
git(detached, 'checkout', '--quiet', '--detach')

const conflict = repository('wsl-ubuntu', 'conflict')
git(conflict, 'switch', '--quiet', '--create', 'theirs')
commit(conflict, 'README.md', '# theirs\n', 'Rename to theirs')
git(conflict, 'switch', '--quiet', 'main')
commit(conflict, 'README.md', '# ours\n', 'Rename to ours')
try {
  git(conflict, 'merge', '--quiet', 'theirs')
} catch {
  // ignores merge failure because the conflict state is the intended fixture setup
}

// builds a rich fixture repository with a merge, tag, rename, staged change, unstaged change and untracked file
const history = repository('wsl-ubuntu', 'history')
commit(history, 'guide.md', 'Install\nConfigure\nRun\n', 'Add the guide')
git(history, 'switch', '--quiet', '--create', 'feature/graph')
commit(history, 'graph.txt', 'lanes\n', 'Draw the graph')
git(history, 'switch', '--quiet', 'main')
commit(history, 'guide.md', 'Install\nSet up\nRun\nStop\n', 'Change the guide\n\nThe second step has a shorter name, and the last one was missing.')
git(history, 'merge', '--quiet', '--no-ff', '--message', 'Merge feature/graph', 'feature/graph')
git(history, 'tag', 'v1.0')
git(history, 'push', '--quiet')
knownAs(history, 'wsl-ubuntu-history', 'https://github.com/chade-e2e/history.git')
git(history, 'mv', 'guide.md', 'manual.md')
git(history, 'commit', '--quiet', '--message', 'Rename the guide')
writeFileSync(join(history, 'staged.txt'), 'ready\n')
git(history, 'add', 'staged.txt')
writeFileSync(join(history, 'README.md'), '# history\n\nEdited, not staged.\n')
writeFileSync(join(history, 'notes.txt'), 'not tracked\n')

// simulates an interrupted clone leaving an empty .git directory
mkdirSync(join(root, 'wsl-ubuntu', 'interrupted', '.git'), { recursive: true })

// isolates mutable test repositories under a separate sandbox system so counts in other specs stay stable.
// Seeds work's remote with one unfetched commit and an unfetched branch.
const work = repository('sandbox', 'work')
const elsewhere = join(root, 'elsewhere')
git(root, 'clone', '--quiet', join(root, 'remotes', 'sandbox-work.git'), elsewhere)
commit(elsewhere, 'remote.txt', 'pushed from elsewhere\n', 'Add a file from another machine')
git(elsewhere, 'push', '--quiet')
git(elsewhere, 'switch', '--quiet', '--create', 'review')
commit(elsewhere, 'review.txt', 'to review\n', 'Start the review')
git(elsewhere, 'push', '--quiet', '--set-upstream', 'origin', 'review')
writeFileSync(join(work, 'README.md'), '# work\n\nEdited.\n')
writeFileSync(join(work, 'draft.txt'), 'a new file\n')

// generates more commits than the initial history page size, with a branch and tag on the oldest commit
const long = repository('sandbox', 'long')
git(long, 'branch', 'old')
git(long, 'tag', 'v0.0')
// uses fast-import in one git process because 320 separate commits would add seconds to startup
const steps = Array.from({ length: 320 }, (_, index) => {
  const message = `Step ${index + 1}\n`
  return `commit refs/heads/main\ncommitter e2e <e2e@example.test> ${1_700_000_000 + index} +0000\ndata ${message.length}\n${message}${index === 0 ? 'from refs/heads/main^0\n' : ''}\n`
})
execFileSync('git', ['-C', long, 'fast-import', '--quiet'], { env, input: steps.join('') })
git(long, 'reset', '--quiet', '--hard')
// adds oversized diffs (510 files, long file and >2 MB line) to test lazy expansion limits
for (let index = 1; index <= 510; index++) writeFileSync(join(long, `file-${String(index).padStart(3, '0')}.txt`), 'one\n')
writeFileSync(join(long, 'lines.txt'), 'line\n'.repeat(25_000))
writeFileSync(join(long, 'app.min.js'), `${'x'.repeat(2_500_000)}\n`)
git(long, 'switch', '--quiet', '--create', 'large')
git(long, 'add', '--all')
git(long, 'commit', '--quiet', '--message', `Add many files\n\nSession: https://example.test/${'a'.repeat(200)}`)
git(long, 'switch', '--quiet', 'main')
git(long, 'push', '--quiet')

// encodes a plain PNG image with a transparent border, so that the page has a real image to decode
function png(width: number, height: number, color: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const created = Buffer.alloc(body.length + 8)
    created.writeUInt32BE(data.length, 0)
    body.copy(created, 4)
    created.writeUInt32BE(crc32(body), body.length + 4)
    return created
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  // sets 8 bits for each channel, and the RGBA color type
  header.set([8, 6], 8)
  const pixels = Buffer.alloc(height * (width * 4 + 1))
  for (let y = 20; y < height - 20; y++) {
    for (let x = 20; x < width - 20; x++) pixels.set([...color, 255], y * (width * 4 + 1) + 1 + x * 4)
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

// adds images on their own branch, with an SVG that gives no size and a file that is no image under the name of one
git(long, 'switch', '--quiet', '--create', 'images')
writeFileSync(join(long, 'logo.png'), png(320, 200, [36, 86, 201]))
git(long, 'add', '--all')
git(long, 'commit', '--quiet', '--message', 'Add the logo')
writeFileSync(join(long, 'logo.png'), png(400, 200, [240, 185, 90]))
writeFileSync(join(long, 'broken.jpg'), Buffer.from([0xff, 0xd8, 0x00, 0x01]))
writeFileSync(join(long, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">\n  <circle cx="16" cy="16" r="14" fill="#1a7f37" />\n</svg>\n')
git(long, 'add', '--all')
git(long, 'commit', '--quiet', '--message', 'Change the logo')
git(long, 'switch', '--quiet', 'main')

const portal = repository('windows', 'portal')
repository('windows', 'local-only', { push: false })

// builds a fixture store inside a repository subfolder holding two machines and three snapshots
const notes = join(root, 'store')
const store = join(notes, 'systems')
function stored(path: string, content: string | Buffer | undefined): void {
  const file = join(store, path)
  if (content === undefined) return rmSync(file)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content)
}
function snapshot(subject: string): void {
  git(notes, 'add', '--all')
  git(notes, 'commit', '--quiet', '--message', subject)
}
mkdirSync(store, { recursive: true })
git(notes, 'init', '--quiet', '--initial-branch=main')
// seeds more apt packages than a single collapsed view lists
const APT = ['ansible', 'apt-transport-https', 'azure-cli', 'build-essential', 'ca-certificates', 'containerd.io', 'curl', 'docker-ce', 'git', 'gnupg', 'htop', 'make', 'nodejs', 'unzip', 'vim']
stored('E2E-PC/wsl-ubuntu/files/etc/wsl.conf', '[boot]\nsystemd=true\n')
stored('E2E-PC/wsl-ubuntu/files/etc/docker/daemon.json', '{\n  "log-driver": "local"\n}\n')
stored('E2E-PC/wsl-ubuntu/files/home/e2e/.bashrc', 'export EDITOR=vim\n')
stored('E2E-PC/wsl-ubuntu/inventories/apt-manual.txt', `${APT.join('\n')}\n`)
stored('E2E-PC/wsl-ubuntu/inventories/npm-global.txt', 'npm@10.9.0\ntypescript@5.6.3\n')
stored('E2E-PC/wsl-ubuntu/inventories/vscode-extensions.txt', 'editorconfig.editorconfig@0.18.2\nms-vscode-remote.remote-wsl@0.99.0\n')
stored('E2E-PC/wsl-ubuntu/inventories/systemd-services.txt', 'containerd.service\ndocker.service\nssh.service\n')
stored('E2E-PC/wsl-ubuntu/inventories/git-config.txt', 'user.name=E2E Tester\nuser.email=e2e@example.test\ninit.defaultbranch=main\n')
stored('E2E-PC/wsl-ubuntu/inventories/git-repos.txt', '~/repos/clean\torigin\tgit@github.com:e2e/clean.git\n~/repos/scratch\t-\n')
stored('E2E-PC/wsl-ubuntu/inventories/crontab.txt', '')
stored('E2E-PC/windows/files/C/Users/e2e/.wslconfig', '[wsl2]\nmemory=8GB\n')
stored('E2E-PC/windows/inventories/winget.json', `${JSON.stringify({ Sources: [{ Packages: [{ PackageIdentifier: 'Git.Git' }, { PackageIdentifier: 'Microsoft.VisualStudioCode' }] }] }, null, 2)}\n`)
stored('E2E-PC/windows/inventories/wsl-distros.txt', 'Ubuntu\n')
snapshot('E2E-PC: snapshot of windows, wsl-ubuntu, 2026-11-09 08:30')
stored('OLD-LAPTOP/linux/files/etc/hostname', 'old-laptop\n')
stored('OLD-LAPTOP/linux/files/icon.bin', Buffer.from([0x89, 0x50, 0x00, 0x01]))
snapshot('OLD-LAPTOP: snapshot of linux, 2026-11-09 19:00')
stored('E2E-PC/wsl-ubuntu/inventories/apt-manual.txt', `${[...APT, 'jq'].sort().join('\n')}\n`)
stored('E2E-PC/windows/files/C/Users/e2e/.wslconfig', '[wsl2]\nmemory=12GB\nswap=0\n')
snapshot('E2E-PC: snapshot of windows, wsl-ubuntu, 2026-11-10 18:12')
stored('E2E-PC/wsl-ubuntu/files/etc/docker/daemon.json', undefined)
stored('E2E-PC/wsl-ubuntu/files/etc/wsl.conf', '[boot]\nsystemd=true\n\n[interop]\nappendWindowsPath=false\n')
stored('E2E-PC/wsl-ubuntu/inventories/snap.txt', 'Name    Version   Rev   Tracking       Publisher   Notes\ncore22  20260101  1748  latest/stable  canonical** base\n')
stored('E2E-PC/wsl-ubuntu/inventories/npm-global.txt', 'npm@11.0.0\ntsx@4.20.0\n')
snapshot('E2E-PC: snapshot of windows, wsl-ubuntu, 2026-11-11 09:00')

const roots: Root[] = ['windows', 'wsl-ubuntu', 'sandbox', 'missing'].map((system) => ({
  system: system === 'missing' ? 'wsl-ubuntu' : system,
  folder: join(root, system),
  path: join(root, system),
  separator: process.platform === 'win32' ? '\\' : '/',
  git: 'git',
}))

const run: Run = async (command, args, options = {}) => {
  try {
    return { code: 0, stdout: execFileSync(command, args, { cwd: options.cwd, env, maxBuffer: 256 * 1024 * 1024, encoding: options.encoding ?? 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' }
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string }
    return { code: failure.status ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }
  }
}

// builds a fixture disk measure covering Windows and Linux, nested folders, small-only folders, large files and unreadable roots,
// growing home/ on each call so tests detect fresh measurements
const GB = 1_000_000_000
let sized = 0
const disk = async (): Promise<Disk> => {
  sized++
  await new Promise((resolve) => setTimeout(resolve, 300))
  const home = 88 * GB + sized * 100_000_000
  return {
    machine: 'E2E-PC',
    date: new Date().toISOString(),
    measures: [
      {
        system: 'windows',
        separator: '\\',
        usage: { size: 1022 * GB, used: 689.2 * GB, available: 332.9 * GB },
        threshold: 395_000_000,
        unreadable: ['C:\\System Volume Information'],
        fileSizes: true,
        tree: {
          name: 'C:\\',
          kind: 'folder',
          bytes: 790 * GB,
          entries: [
            {
              name: 'Users',
              kind: 'folder',
              bytes: 582.4 * GB,
              entries: [{ name: 'e2e', kind: 'folder', bytes: 582.4 * GB, entries: [{ name: 'AppData', kind: 'folder', bytes: 520.3 * GB }] }],
            },
            { name: 'ProgramData', kind: 'folder', bytes: 72.9 * GB, entries: [{ name: 'docker', kind: 'folder', bytes: 63 * GB }] },
            { name: 'Windows', kind: 'folder', bytes: 55 * GB, entries: [{ name: 'WinSxS', kind: 'folder', bytes: 25.9 * GB }] },
            { name: 'hiberfil.sys', kind: 'file', bytes: 27.3 * GB },
            { name: 'System Volume Information', kind: 'folder', bytes: 0, unreadable: true },
          ],
        },
      },
      {
        system: 'wsl-ubuntu',
        separator: '/',
        usage: { size: 1081 * GB, used: 281.5 * GB, available: 744.6 * GB },
        threshold: 52_000_000,
        unreadable: ['/root', '/var/lib/containerd', '/var/lib/docker'],
        tree: {
          name: '/',
          kind: 'folder',
          bytes: home + 15.4 * GB,
          entries: [
            {
              name: 'home',
              kind: 'folder',
              bytes: home,
              entries: [
                {
                  name: 'e2e',
                  kind: 'folder',
                  bytes: home,
                  entries: [
                    { name: '.cache', kind: 'folder', bytes: 18.9 * GB, entries: [{ name: 'ms-playwright', kind: 'folder', bytes: 12.1 * GB }, { name: 'JetBrains', kind: 'folder', bytes: 6.2 * GB }] },
                    { name: '.npm', kind: 'folder', bytes: 17.3 * GB, entries: [{ name: '_cacache', kind: 'folder', bytes: 17.2 * GB }] },
                    { name: 'repos', kind: 'folder', bytes: 14.8 * GB, entries: [{ name: 'chade', kind: 'folder', bytes: 9.4 * GB }, { name: 'istarci', kind: 'folder', bytes: 5.1 * GB }] },
                    { name: 'ubuntu-24.04.iso', kind: 'file', bytes: 6.1 * GB },
                    { name: '.nuget', kind: 'folder', bytes: 3.9 * GB, entries: [{ name: 'packages', kind: 'folder', bytes: 3.9 * GB }] },
                    { name: '.vscode-server', kind: 'folder', bytes: 1.9 * GB, entries: [{ name: 'bin', kind: 'folder', bytes: 1.2 * GB }, { name: 'extensions', kind: 'folder', bytes: 0.7 * GB }] },
                    { name: '.config', kind: 'folder', bytes: 213_600_000 },
                  ],
                },
              ],
            },
            { name: 'usr', kind: 'folder', bytes: 7 * GB, entries: [{ name: 'lib', kind: 'folder', bytes: 3.5 * GB }, { name: 'share', kind: 'folder', bytes: 1.4 * GB }, { name: 'bin', kind: 'folder', bytes: 984_100_000 }] },
            {
              name: 'var',
              kind: 'folder',
              bytes: 6.4 * GB,
              entries: [
                {
                  name: 'lib',
                  kind: 'folder',
                  bytes: 4 * GB,
                  entries: [
                    { name: 'snapd', kind: 'folder', bytes: 3.7 * GB },
                    { name: 'containerd', kind: 'folder', bytes: 4096, unreadable: true },
                    { name: 'docker', kind: 'folder', bytes: 4096, unreadable: true },
                  ],
                },
                { name: 'log', kind: 'folder', bytes: 1.3 * GB, entries: [{ name: 'journal', kind: 'folder', bytes: 674_700_000 }] },
              ],
            },
            { name: 'root', kind: 'folder', bytes: 4096, unreadable: true },
          ],
        },
      },
    ],
  }
}

// builds a fixture report covering sizes, details, commands and clean sections, counting calls to detect re-measures
let measured = 0
const report = async (): Promise<Report> => {
  measured++
  await new Promise((resolve) => setTimeout(resolve, 300))
  return {
    machine: 'E2E-PC',
    date: new Date().toISOString(),
    sections: [
      {
        system: 'windows',
        title: 'Windows disk',
        measures: [
          { label: 'C:', detail: '615.8 GB used of 1.0 TB, 406.3 GB free' },
          { label: 'Ubuntu disk image', bytes: 352_500_000_000, detail: 'C:\\Users\\e2e\\AppData\\Local\\Packages\\Ubuntu\\LocalState\\ext4.vhdx' },
        ],
        hints: ['Ubuntu uses 275.9 GB of an image of 352.5 GB on C:, so 76.6 GB come back once trimmed and compacted:', '  sudo fstrim -av', 'Then, from an administrator prompt on Windows:', '  wsl --shutdown', '  diskpart', '  select vdisk file="C:\\Users\\e2e\\AppData\\Local\\Packages\\CanonicalGroupLimited.Ubuntu\\LocalState\\ext4.vhdx"', '  attach vdisk readonly', '  compact vdisk', '  detach vdisk', '  exit'],
        guide: 'disk-image-compaction',
      },
      {
        system: 'windows',
        title: 'Memory',
        measures: [
          { label: 'RAM', detail: '50.1 GB used of 68.1 GB' },
          { label: 'process Code.exe', bytes: 3_100_000_000 },
        ],
        hints: [],
      },
      {
        system: 'windows',
        title: 'Caches',
        measures: [
          { label: String.raw`%LOCALAPPDATA%\npm-cache`, bytes: 1_700_000_000 },
          { label: String.raw`%USERPROFILE%\.nuget\packages`, bytes: 17_000_000_000 },
        ],
        hints: [String.raw`%USERPROFILE%\.nuget\packages holds 17.0 GB, cleared from a Windows prompt with:`, '  dotnet nuget locals all --clear'],
        guide: 'caches',
      },
      {
        system: 'wsl-ubuntu',
        title: 'Memory',
        measures: [
          { label: 'RAM', detail: `5.9 GB used of 44.2 GB, measured ${measured} time${measured === 1 ? '' : 's'}` },
          { label: 'Swap', detail: '0 B used of 12.9 GB' },
          { label: 'free in blocks of 64 kB', detail: '1.2 GB' },
          { label: 'kernel reserve', detail: '1.1 GB' },
          { label: 'process java', bytes: 2_255_000_000 },
          { label: 'process node', bytes: 410_000_000 },
        ],
        hints: [],
      },
      {
        system: 'wsl-ubuntu',
        title: 'Docker',
        measures: [
          { label: 'Images', bytes: 48_200_000_000, detail: '31.0 GB unused' },
          { label: 'Build cache', bytes: 9_100_000_000, detail: '9.1 GB unused, 6.5 GB shared with images' },
          { label: 'Volumes', bytes: 1_200_000_000 },
          { label: 'on disk', bytes: 52_000_000_000 },
        ],
        hints: [
          '22.5 GB of untagged images, left by rebuilds, are unused, and removed with:',
          '  docker image prune -f',
          '8.5 GB of tagged images are unused and older than a week, and removed with:',
          '  docker image prune -a --filter until=168h -f',
        ],
        guide: 'docker-data',
      },
      { system: 'wsl-ubuntu', title: 'Journal', measures: [{ label: 'systemd journal', bytes: 839_500_000 }], hints: [] },
      {
        system: 'wsl-ubuntu',
        title: 'Repositories',
        measures: [
          { label: '3 repositories', bytes: 5_400_000_000 },
          { label: '~/repos/chade', bytes: 3_100_000_000 },
          { label: '~/repos/istarci', bytes: 2_000_000_000 },
          { label: '~/repos/notes', bytes: 300_000_000 },
        ],
        hints: [],
      },
    ],
  }
}

// mocks IstarCI watching history with every commit check status while leaving other repositories unwatched
const hashOf = (subject: string): string => git(history, 'log', '--all', '--format=%H', '--fixed-strings', `--grep=${subject}`).trim().split('\n')[0]
const istarciRuns = [
  { id: 'run-rename', commitSha: hashOf('Rename the guide'), status: 'running', workflow: null },
  { id: 'run-merge', commitSha: hashOf('Merge feature/graph'), status: 'success', durationMs: 112_000, workflow: null },
  { id: 'run-change', commitSha: hashOf('Change the guide'), status: 'failure', durationMs: 5_000, workflow: null },
  { id: 'run-draw-by-hand', commitSha: hashOf('Draw the graph'), status: 'failure', workflow: 'release.yml' },
  { id: 'run-start', commitSha: hashOf('Start history'), status: 'cancelled', workflow: null },
]
// registers a Windows fixture repository under the path chade reads it through
const portalRuns = [{ id: 'run-portal', commitSha: git(portal, 'rev-parse', 'HEAD').trim(), status: 'success', durationMs: 40_000, workflow: null }]
const istarciEvents = [{ id: 1, commitSha: hashOf('Draw the graph'), reason: 'A newer commit replaced it in the queue' }]
// maps watched fixture repositories to their latest IstarCI status, including an older-commit check for ahead
const istarciRepos = [
  { path: history, latestRun: istarciRuns[0], latestEvent: null },
  { path: portal, latestRun: portalRuns[0], latestEvent: null },
  { path: detached, latestRun: null, latestEvent: null },
  { path: ahead, latestRun: { id: 'run-ahead', commitSha: git(ahead, 'rev-parse', 'HEAD~2').trim(), status: 'failure', branch: 'main', workflow: null }, latestEvent: null },
]
const istarci = createServer((request, response) => {
  const url = new URL(request.url ?? '', 'http://localhost')
  if (request.headers.authorization !== 'Bearer e2e-istarci') return response.writeHead(401).end('{}')
  // stalls requests for detached to verify the one-second IstarCI timeout drops it silently
  if (url.searchParams.get('repoPath') === detached) return
  const watched = url.searchParams.get('repoPath') === history
  if (url.pathname === '/api/v1/repos') return response.end(JSON.stringify(istarciRepos))
  if (url.pathname === '/api/v1/runs' && url.searchParams.get('repoPath') === portal) return response.end(JSON.stringify(portalRuns))
  if (url.pathname === '/api/v1/runs') return response.end(JSON.stringify(watched ? istarciRuns : []))
  if (url.pathname === '/api/v1/events') return response.end(JSON.stringify(watched ? istarciEvents : []))
  response.writeHead(404).end('{}')
})
await new Promise<void>((resolve) => istarci.listen(0, '127.0.0.1', resolve))
const istarciUrl = `http://127.0.0.1:${(istarci.address() as AddressInfo).port}`

// builds a fixture scan exercising malicious packages, every severity level, notes, unused places and skipped parts
const ALL = ['osv-scanner', 'trivy', 'grype']
const finding = (ecosystem: string, name: string, version: string, id: string, severity: Scan['places'][number]['findings'][number]['severity'], summary: string, fixed?: string, tools = ALL) => ({
  ecosystem,
  package: name,
  version,
  ids: [id],
  summary,
  severity,
  ...(fixed ? { fixed } : {}),
  malicious: id.startsWith('MAL-'),
  tools,
})
const windowsFix = (title: string, kb: string) => ({ ecosystem: 'Windows Update', package: title, version: '', fixed: `KB${kb}`, malicious: false, tools: ['Windows Update'] })
const scanned: Scan = {
  machine: 'E2E-PC',
  date: new Date(Date.now() - 2 * 3600_000).toISOString(),
  places: [
    {
      system: 'wsl-ubuntu',
      kind: 'repository',
      label: '~/repos/portal/node_modules',
      path: '/home/e2e/repos/portal/node_modules',
      // names a repository of the run, so that its page links to these findings
      repository: join(root, 'wsl-ubuntu', 'clean'),
      packages: 371,
      notes: [],
      tools: ALL,
      findings: [
        finding('npm', 'lodash', '4.17.15', 'GHSA-29mw-wpgm-hmr9', 'medium', 'Regular Expression Denial of Service (ReDoS) in lodash', '4.17.21'),
        finding('npm', '@zalastax/nolb-_extri', '1.0.0', 'MAL-2025-10000', 'unknown', 'Malicious code in @zalastax/nolb-_extri (npm)', undefined, ['osv-scanner']),
        finding('npm', 'next', '15.3.2', 'GHSA-9qr9-h5gf-34mp', 'critical', 'Next.js is vulnerable to RCE in React flight protocol', '15.3.6'),
        finding('npm', 'lodash', '4.17.15', 'GHSA-35jh-r3h4-6jhm', 'high', 'Command Injection in lodash', '4.17.21'),
      ],
    },
    {
      system: 'wsl-ubuntu',
      kind: 'repository',
      label: '~/repos/infra/.terraform',
      path: '/home/e2e/repos/infra/.terraform',
      bytes: 412_000_000,
      packages: 232,
      notes: [],
      tools: ALL,
      findings: [
        finding('Go', 'golang.org/x/crypto', '0.43.0', 'GO-2026-5005', 'critical', 'Invoking key constraints not enforced in golang.org/x/crypto/ssh/agent', '0.52.0'),
        finding('Go', 'stdlib', '1.26.10', 'GO-2026-6859', 'unknown', 'HTTP/1 server crash due to MaxBytesReader header race in net/http', '1.26.11', ['osv-scanner']),
        {
          ...finding('Terraform', 'registry.terraform.io/hashicorp/aws', '6.75.1', 'HCSEC-2026-64', 'high', 'Built or installed on 2026-12-06, during an incident of its publisher since 2026-12-04', undefined, []),
          incident: { reference: 'https://discuss.hashicorp.com/t/78844' },
        },
      ],
      unused: { reason: 'no commit, no change and no install for 94 days', command: 'rm -rf /home/e2e/repos/infra/.terraform' },
    },
    {
      system: 'wsl-ubuntu',
      kind: 'image',
      label: 'registry:2',
      path: 'sha256:26b2eb03618e749084668eaff68cff8f81dda12d06ac641be7a6398b82a6f25b',
      bytes: 25_400_000,
      packages: 0,
      tools: ALL,
      notes: ['alpine 3.18.12 is past its end of life, so its packages get no more fixes'],
      accepted: [{ ...finding('gobinary', 'github.com/moby/go-archive', '0.1.0', 'CVE-2026-17106', 'high', 'moby/go-archive: path traversal'), until: '2027-01-31', reason: 'No release of the tool has the fix yet' }],
      findings: [finding('gobinary', 'golang.org/x/net', '0.33.0', 'CVE-2025-22872', 'medium', 'golang.org/x/net/html: Incorrect Neutralization of Input During Web Page Generation', '0.38.0', ['trivy', 'grype'])],
      unused: { reason: 'no container uses it', command: 'docker image rm registry:2' },
    },
    {
      system: 'wsl-ubuntu',
      kind: 'cache',
      label: '~/.nuget/packages',
      path: '/home/e2e/.nuget/packages',
      bytes: 9_100_000_000,
      packages: 1140,
      notes: [],
      tools: ALL,
      findings: [finding('NuGet', 'newtonsoft.json', '12.0.1', 'GHSA-5crp-9r3c-p9vr', 'high', 'Improper Handling of Exceptional Conditions in Newtonsoft.Json', '13.0.1')],
      unused: { reason: 'the cache of NuGet, which a restore fills again', command: 'dotnet nuget locals global-packages --clear' },
    },
    {
      system: 'windows',
      kind: 'machine',
      label: String.raw`%USERPROFILE%\AppData\Roaming\npm\node_modules`,
      path: String.raw`C:\Users\e2e\AppData\Roaming\npm\node_modules`,
      packages: 748,
      notes: [],
      tools: ['osv-scanner', 'trivy'],
      findings: [finding('npm', 'tar', '7.5.10', 'GHSA-23hp-3jrh-7fpw', 'critical', 'node-tar: Decompression/parse DoS via unlimited input', '7.5.19')],
    },
    {
      system: 'windows',
      kind: 'runtime',
      label: String.raw`C:\Program Files\nodejs\node.exe`,
      path: String.raw`C:\Program Files\nodejs\node.exe`,
      packages: 0,
      version: 'Node.js 26.14.0',
      running: ['process 4120'],
      command: 'winget upgrade --id OpenJS.NodeJS.LTS --exact',
      notes: [],
      tools: [],
      findings: [finding('Node.js', 'Node.js', '26.14.0', 'CVE-2026-143945', 'critical', "Node.js: V8's JSON parser has a use-after-free", '26.15.1', ['osv.dev'])],
    },
    // gives the security updates of Windows Update and apt, each CVE of an update a finding fixed by installing it
    {
      system: 'windows',
      kind: 'system',
      label: 'Windows Update',
      path: 'Windows Update',
      packages: 0,
      notes: [],
      tools: ['Windows Update'],
      findings: [
        { ...windowsFix('2026-12 .NET Framework Security Update', '5137299'), ids: ['CVE-2026-142748', 'KB5137299'], summary: '.NET Framework Remote Code Execution Vulnerability', severity: 'critical' as const },
        { ...windowsFix('2026-12 Security Update (26300.10248)', '5135566'), ids: ['CVE-2026-103566', 'KB5135566'], summary: 'Windows Hyper-V Elevation of Privilege Vulnerability', severity: 'high' as const },
        { ...windowsFix('2026-12 Security Update (26300.10248)', '5135566'), ids: ['CVE-2026-105576', 'KB5135566'], summary: 'Windows CNG Key Isolation Service Information Disclosure Vulnerability', severity: 'medium' as const },
      ],
    },
    {
      system: 'wsl-ubuntu',
      kind: 'system',
      label: 'apt',
      path: 'apt',
      packages: 0,
      notes: ['the package lists are 10 days old, so a newer update is not known: sudo apt update reads them again'],
      tools: ['apt'],
      findings: [{ ecosystem: 'Ubuntu', package: 'libssl3t64', version: '3.0.13-0ubuntu3.6', ids: [], summary: 'A security update of noble-security', severity: 'unknown', fixed: '3.0.13-0ubuntu3.7', malicious: false, tools: ['apt'] }],
    },
  ],
  tools: [
    ...ALL.map((tool, index) => ({ system: 'wsl-ubuntu', part: 'packages' as const, tool, version: ['2.7.1', '0.76.2', '0.122.1'][index] })),
    ...ALL.map((tool, index) => ({ system: 'wsl-ubuntu', part: 'images' as const, tool, version: ['2.7.1', '0.76.2', '0.122.1'][index] })),
    { system: 'windows', part: 'packages', tool: 'osv-scanner', version: '2.7.0' },
    { system: 'windows', part: 'packages', tool: 'trivy', version: '0.76.2' },
    { system: 'windows', part: 'packages', tool: 'grype', problem: 'not installed' },
    { system: 'wsl-ubuntu', part: 'updates', tool: 'apt' },
    { system: 'windows', part: 'updates', tool: 'Windows Update' },
    { system: 'windows', part: 'updates', tool: 'MSRC' },
    { system: 'wsl-ubuntu', part: 'organization', tool: 'chade.example.org' },
  ],
  skipped: [{ system: 'windows', part: 'images', reason: 'none of osv-scanner, trivy, grype is installed on Windows', guide: 'installing-the-scanners' }],
}
const use = (repository: string, kind: 'npm' | 'image', name: string, current: string, latest: string | undefined, more = {}) => ({
  system: 'wsl-ubuntu',
  repository: join(root, 'wsl-ubuntu', repository),
  repositoryName: repository,
  file: kind === 'npm' ? 'package.json' : 'Dockerfile',
  kind,
  name,
  current,
  ...(latest ? { latest } : {}),
  ...more,
})
// builds a fixture inventory exercising vulnerability fixes, version bumps, rebuilt images and multiple tool sources
const listed: Inventory = {
  machine: 'E2E-PC',
  date: new Date(Date.now() - 3600_000).toISOString(),
  tools: [
    { system: 'wsl-ubuntu', name: 'flux', version: '2.9.2', latest: '2.10.1', source: 'direct', path: '/usr/local/bin/flux', url: 'https://github.com/fluxcd/flux2/releases/tag/v2.10.1' },
    { system: 'wsl-ubuntu', name: 'terraform', version: '1.17.2-1', latest: '1.17.2-1', source: 'apt', package: 'terraform', path: '/usr/bin/terraform' },
    { system: 'wsl-ubuntu', name: 'trivy', version: '0.75.0', latest: '0.76.2', source: 'apt', package: 'trivy', command: 'sudo apt update && sudo apt install --only-upgrade trivy', path: '/usr/bin/trivy', shadowed: true, remove: 'sudo apt remove trivy' },
    { system: 'wsl-ubuntu', name: 'trivy', version: '0.76.1', latest: '0.76.2', source: 'direct', path: '/home/e2e/.local/bin/trivy', url: 'https://github.com/aquasecurity/trivy/releases/tag/v0.76.2', managed: { engine: 'puppet', desired: '0.76.1' }, kept: 'Puppet installs it' },
    { system: 'windows', name: 'Git', version: '2.51.0', latest: '2.52.0', source: 'winget', package: 'Git.Git', command: 'winget upgrade --id Git.Git --exact' },
  ],
  dependencies: [
    use('clean', 'npm', 'typescript', '6.0.3', '7.0.2', { command: 'npm install typescript@7.0.2' }),
    use('clean', 'npm', 'lodash', '4.17.15', '4.17.21', { fixes: 2, command: 'npm install lodash@4.17.21', url: 'https://www.npmjs.com/package/lodash' }),
    use('history', 'npm', 'lodash', '4.17.20', '4.17.21', { command: 'npm install lodash@4.17.21' }),
    use('clean', 'npm', 'tsx', '4.23.15', '4.23.15'),
    use('clean', 'image', 'node', '24-alpine', '24-alpine', { rebuilt: true, command: 'docker pull node:24-alpine' }),
  ],
  apt: [{ system: 'wsl-ubuntu', upgradable: 8, date: new Date().toISOString() }],
  held: [
    { system: 'wsl-ubuntu', manager: 'apt', name: 'terraform', version: '1.17.2-1', latest: '1.17.3-1', command: 'sudo apt-mark unhold terraform' },
    { system: 'windows', manager: 'winget', name: 'Node.js', version: '24.22.1', command: 'winget pin remove --id OpenJS.NodeJS.LTS --exact' },
  ],
  problems: [{ system: 'wsl-ubuntu', subject: 'private/app:1.0 in history', reason: 'docker.io answered 401' }],
  provisioning: [
    {
      system: 'wsl-ubuntu',
      engine: 'puppet',
      module: '0.1.0',
      install: { command: 'puppet', path: '/home/e2e/.local/share/gem/ruby/3.2.0/bin/puppet', version: '8.34.0', module: '/home/e2e/.puppetlabs/etc/code/modules', report: '/home/e2e/.puppetlabs/opt/puppet/cache/state/last_run_report.yaml' },
      data: '/home/e2e/store/E2E-PC/wsl-ubuntu/provisioning/puppet.yaml',
      bin: '/home/e2e/.local/bin',
      commands: ['noop', ''].map((mode) => `puppet apply${mode ? ' --noop' : ''} --hiera_config /home/e2e/store/E2E-PC/wsl-ubuntu/provisioning/hiera.yaml -e 'include workstation'`),
      desired: { trivy: '0.76.1', cosign: '3.1.6' },
      profiles: ['base'],
      wanted: ['base', 'security'],
      istarci: { config: '/home/e2e/.istarci/config.yml', notes: [{ level: 'tip', text: 'Puppet does not manage /usr/local/bin/gitleaks, which IstarCI runs, and Puppet checks /home/e2e/.local/bin/gitleaks on each run' }] },
      run: { date: new Date(Date.now() - 2 * 3600_000).toISOString(), status: 'unchanged', noop: false, total: 20, changed: 0, failed: 0, engineVersion: '8.34.0' },
      release: { version: '0.1.2', command: 'curl -fsSL https://raw.githubusercontent.com/devpro/puppet-workstation/v0.1.2/scripts/install.sh | bash' },
    },
    // models hand-written Puppet data lacking hiera.yaml and a Puppet binary absent from a fresh Command Prompt PATH
    {
      system: 'windows',
      engine: 'puppet',
      module: '0.1.0',
      install: { command: 'C:\\Ruby32-x64\\bin\\puppet.bat', path: 'C:\\Ruby32-x64\\bin\\puppet.bat', version: '8.34.0', module: 'C:/Users/e2e/.puppetlabs/etc/code/modules', report: 'C:/Users/e2e/.puppetlabs/opt/puppet/cache/state/last_run_report.yaml' },
      data: '/home/e2e/store/E2E-PC/windows/provisioning/puppet.yaml',
      bin: 'C:\\Users\\e2e\\.local\\bin',
      commands: ['noop', ''].map((mode) => `C:\\Ruby32-x64\\bin\\puppet.bat apply${mode ? ' --noop' : ''} --hiera_config \\\\wsl.localhost\\Ubuntu\\home\\e2e\\store\\E2E-PC\\windows\\provisioning\\hiera.yaml -e "include workstation"`),
      desired: { trivy: '0.76.2' },
      profiles: [],
      unread: true,
    },
  ],
}
const at = (name: string) => ({ system: 'wsl-ubuntu', repository: { path: join(root, 'wsl-ubuntu', name), name } })
// gives each state of a rule, one that applies to one repository only, and a system with another set of rules
const compared: Compliance = {
  machine: 'E2E-PC',
  date: new Date().toISOString(),
  checks: [
    { rule: 'system-updates', system: 'windows', state: 'unknown', notes: [{ text: 'the last scan did not read the updates of the system' }] },
    { rule: 'system-updates', system: 'wsl-ubuntu', state: 'fail', notes: [{ file: 'apt', text: '1 finding' }] },
    { rule: 'tool-copies', system: 'wsl-ubuntu', state: 'pass', notes: [] },
    { rule: 'firewall', system: 'windows', state: 'pass', notes: [] },
    { rule: 'shared-pipelines', ...at('clean'), state: 'pass', notes: [{ file: '.github/workflows/ci.yml', text: 'the job test has steps of its own only' }] },
    { rule: 'shared-pipelines', ...at('history'), state: 'fail', notes: [{ file: '.github/workflows/ci.yml', text: 'the job build has steps of its own only' }] },
    { rule: 'shared-pipelines', ...at('ahead'), state: 'pass', notes: [] },
    { rule: 'non-root-images', ...at('clean'), state: 'fail', notes: [{ file: 'Dockerfile', text: 'sets no user' }, { file: 'tools/Dockerfile', text: 'runs as root' }] },
    { rule: 'non-root-images', ...at('history'), state: 'unknown', notes: [{ file: 'Dockerfile', text: 'the user ${RUNNER} depends on a variable without a default value' }] },
    { rule: 'non-root-images', ...at('ahead'), state: 'pass', notes: [] },
    { rule: 'repository-packages', ...at('clean'), state: 'fail', notes: [{ text: '1 malicious' }, { text: '1 critical' }] },
  ],
  problems: [{ system: 'wsl-ubuntu', subject: join(root, 'wsl-ubuntu', 'interrupted'), reason: 'git cannot list the files' }],
}
const options = {
  version: '0.0.0',
  machine: 'E2E-PC',
  roots: async () => roots,
  store: async () => store,
  report,
  disk,
  // returns the fixture scan with a fresh timestamp after a brief delay simulating a real scan
  scan: {
    read: async () => scanned,
    run: async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return { ...scanned, date: new Date().toISOString() }
    },
  },
  // returns empty alerts by default so the header badge appears only in tests that stub alerts
  alerts: { read: async () => [], run: async () => [] },
  // writes into the inventory of the page, as the CLI writes into the saved inventory
  provision: async (change: DataChange) => {
    const provisioning = listed.provisioning?.find((one) => one.system === change.provisioning.system)
    for (const { tool, version } of change.versions) {
      if (provisioning) provisioning.desired[tool] = version
      for (const one of listed.tools) if (one.managed && one.name === tool && one.system === change.provisioning.system) one.managed.desired = version
    }
    if (provisioning && change.profiles) provisioning.profiles = change.profiles
    if (provisioning) delete provisioning.unread
    if (change.versions.length === 0 && !change.profiles) return `hiera.yaml written, so that Puppet reads ${change.provisioning.data}`
    const written = [...change.versions.map(({ tool, version }) => `${tool} ${version}`), ...(change.profiles ? [`the profiles ${change.profiles.join(", ")}`] : [])]
    return `${written.join(", ")} written to ${change.provisioning.data}`
  },
  inventory: {
    read: async () => listed,
    run: async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return { ...listed, date: new Date().toISOString() }
    },
  },
  compliance: async () => compared,
  logs: async () => [
    { date: '2026-11-24T15:00:00.000Z', job: 'inventory', text: 'started' },
    { date: '2026-11-24T15:01:00.000Z', job: 'inventory', text: 'failed after 1 min 0 s: no registry answered' },
    { date: '2026-11-24T15:17:49.000Z', job: 'scan', text: 'started' },
    { date: '2026-11-24T15:26:00.000Z', job: 'scan', text: 'image 1 of 58: node:24, 1.1 GB' },
  ],
  istarci: async () => ({ url: istarciUrl, token: 'e2e-istarci' }),
  run,
}
const server = await startServer({
  port: Number(process.env.E2E_PORT ?? 7899),
  uiDir: join(here, '..', 'dist'),
  api: createApi(options),
  actions: createActions(options),
})
writeFileSync(stateFile, JSON.stringify({ url: server.url, root, store, istarci: istarciUrl }))
console.log(`chade e2e server on ${server.address}, repositories in ${root}`)
