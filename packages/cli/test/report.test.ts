import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Config } from '../src/config.js'
import { NOT_FOUND, run, type Run } from '../src/exec.js'
import {
  allocationFailures,
  contiguousFree,
  disabledSnaps,
  dockerHints,
  formatBytes,
  memoryReserve,
  parseDockerDf,
  parseDockerDisk,
  parseIni,
  parseLxss,
  parseMeminfo,
  parsePs,
  parseRobocopy,
  parseSize,
  parseTasklist,
  renderReport,
  report,
  reserveHints,
  scheduledTimers,
  sharedCache,
  topProcesses,
} from '../src/report.js'
import type { Host } from '../src/system.js'
import { Windows } from '../src/windows.js'

test('sizes read in the units of Docker and of journalctl', () => {
  assert.equal(parseSize('22.24GB'), 22_240_000_000)
  assert.equal(parseSize('163.8kB'), 163_800)
  assert.equal(parseSize('0B'), 0)
  assert.equal(parseSize('676.6M', 1024), Math.round(676.6 * 1024 ** 2))
  assert.equal(parseSize('n/a'), undefined)
  assert.equal(formatBytes(262_038_499_328), '262.0 GB')
  assert.equal(formatBytes(512), '512 B')
})

test('docker system df gives the size and what is reclaimable of each type', () => {
  const output = [
    '{"Active":"3","Reclaimable":"22.24GB (78%)","Size":"28.5GB","TotalCount":"68","Type":"Images"}',
    '{"Active":"0","Reclaimable":"9.926GB","Size":"22.08GB","TotalCount":"379","Type":"Build Cache"}',
  ].join('\n')
  assert.deepEqual(parseDockerDf(output), [
    { type: 'Images', size: 28_500_000_000, reclaimable: 22_240_000_000, total: 68, active: 3 },
    { type: 'Build Cache', size: 22_080_000_000, reclaimable: 9_926_000_000, total: 379, active: 0 },
  ])
})

// trims real Docker 29.1 system df and container inspect outputs into compact test fixtures
const NOW = Date.parse('2026-12-06T20:00:00Z')
const DF_VERBOSE = JSON.stringify({
  Images: [
    { Containers: '0', CreatedAt: '2026-12-06 19:02:14 +0100 CET', ID: 'sha256:bc82', Repository: 'sidelab-app', Tag: 'latest', Size: '1.96GB', UniqueSize: '1.728GB' },
    { Containers: '0', CreatedAt: '2026-12-06 18:01:00 +0100 CET', ID: 'sha256:3cdb', Repository: '<none>', Tag: '<none>', Size: '1.96GB', UniqueSize: '3.5GB' },
    { Containers: '0', CreatedAt: '2026-12-05 10:00:00 +0100 CET', ID: 'sha256:7b86', Repository: '<none>', Tag: '<none>', Size: '1.96GB', UniqueSize: '2.5GB' },
    { Containers: '0', CreatedAt: '2026-11-04 10:00:00 +0100 CET', ID: 'sha256:6ec2', Repository: 'sonarqube', Tag: '26.11.0.134175-community', Size: '1.41GB', UniqueSize: '6.005GB' },
    { Containers: '4', CreatedAt: '2026-11-14 20:43:57 +0100 CET', ID: 'sha256:0e0e', Repository: '<none>', Tag: '<none>', Size: '1.99GB', UniqueSize: '4.995GB' },
    { Containers: '1', CreatedAt: '2026-10-17 02:32:45 +0200 CEST', ID: 'sha256:fe6d', Repository: '<none>', Tag: '<none>', Size: '1.11GB', UniqueSize: '1.109GB' },
    { Containers: '4', CreatedAt: '2023-10-01 10:00:00 +0200 CEST', ID: 'sha256:26b2', Repository: 'registry', Tag: '2', Size: '25.4MB', UniqueSize: '25.44MB' },
  ],
  Containers: [
    { ID: 'c184', Names: 'k3d-fallstar-cache-k8s', State: 'running', Size: '0B' },
    { ID: 'c0f3', Names: 'upbeat_goodall', State: 'exited', Size: '327kB' },
    { ID: 'c495', Names: 'practical_morse', State: 'exited', Size: '1.58kB' },
    { ID: 'c83f', Names: 'mongodb', State: 'exited', Size: '0B' },
  ],
  Volumes: [
    { Name: '738d40258eef', Labels: 'com.docker.volume.anonymous=', Links: '0', Size: '5.5GB' },
    { Name: '3d7e3f8a51e7', Labels: 'com.docker.volume.anonymous=', Links: '1', Size: '1.586kB' },
    { Name: 'sonar-samples_postgres_data', Labels: 'com.docker.compose.project=sonar-samples', Links: '0', Size: '3.2GB' },
    { Name: 'sonar-samples_sonarqube_data', Labels: 'com.docker.compose.project=sonar-samples', Links: '0', Size: '3.1GB' },
    { Name: 'fallstar-cache-docker', Labels: '', Links: '1', Size: '9.087GB' },
  ],
  BuildCache: [
    { ID: 'ueia', InUse: 'false', Shared: 'true', Size: '8.5GB', CreatedAt: '2026-10-28 10:02:05.033783018 +0000 UTC', LastUsedAt: '2026-10-28 13:09:44.673461371 +0000 UTC' },
    { ID: 'n72d', InUse: 'false', Shared: 'false', Size: '6.1GB', CreatedAt: '2026-11-20 13:09:41.467361374 +0000 UTC', LastUsedAt: '2026-11-21 13:09:42.655406827 +0000 UTC' },
    { ID: 'ab12', InUse: 'false', Shared: 'false', Size: '4.8GB', CreatedAt: '2026-12-05 13:09:41.467361374 +0000 UTC', LastUsedAt: '' },
    { ID: 'cd34', InUse: 'true', Shared: 'false', Size: '7GB', CreatedAt: '2026-12-06 19:00:00.1 +0000 UTC', LastUsedAt: '2026-12-06 19:00:00.2 +0000 UTC' },
  ],
})
const INSPECT = [
  '/k3d-fallstar-cache-k8s\tsha256:26b2\trunning',
  '/upbeat_goodall\tsha256:0e0e\texited',
  '/practical_morse\tsha256:0e0e\texited',
  '/mongodb\tsha256:fe6d\texited',
].join('\n')

test('docker system df -v gives each image, container, volume and build cache entry', () => {
  const disk = parseDockerDisk(DF_VERBOSE, INSPECT)
  assert.deepEqual(disk.images[1], { id: 'sha256:3cdb', name: '<none>', unique: 3_500_000_000, containers: 0, created: Date.parse('2026-12-06T18:01:00+01:00') })
  assert.deepEqual(disk.containers[1], { name: 'upbeat_goodall', image: 'sha256:0e0e', running: false })
  assert.deepEqual(disk.volumes[0], { name: '738d40258eef', anonymous: true, links: 0, size: 5_500_000_000 })
  assert.deepEqual(disk.cache[1], { size: 6_100_000_000, shared: false, inUse: false, lastUsed: Date.parse('2026-11-21T13:09:42Z') })
  // falls back to creation time when a build cache entry was never reused
  assert.equal(disk.cache[2].lastUsed, Date.parse('2026-12-05T13:09:41Z'))
})

test('the Docker hints name what each prune removes, at any age for untagged images', () => {
  const hints = dockerHints(parseDockerDisk(DF_VERBOSE, INSPECT), NOW)
  assert.deepEqual(hints, [
    '6.0 GB of untagged images, left by rebuilds, are unused, and removed with:',
    '  docker image prune -f',
    '6.0 GB of tagged images are unused and older than a week, and removed with:',
    '  docker image prune -a --filter until=168h -f',
    '6.1 GB of build cache is unused for a week, and removed with:',
    '  docker builder prune -a -f --filter until=168h',
    '6.1 GB of images are kept only by stopped containers, which are removed, their volumes kept, with:',
    '  docker container rm mongodb practical_morse upbeat_goodall',
    '5.5 GB of anonymous volumes are unused, and removed with:',
    '  docker volume prune -f',
    '6.3 GB of named volumes are unused, and removed, with their data, with:',
    '  docker volume rm sonar-samples_postgres_data sonar-samples_sonarqube_data',
  ])
})

test('Docker build cache shared with images counts once on disk', () => {
  assert.deepEqual(sharedCache(parseDockerDisk(DF_VERBOSE, INSPECT)), 8_500_000_000)
})

test('the WSL registry gives the name and folder of each distribution', () => {
  const output = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{187ed7b1}',
    '    DistributionName    REG_SZ    Ubuntu',
    '    BasePath    REG_SZ    C:\\Users\\me\\AppData\\Local\\Packages\\Ubuntu\\LocalState',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{29aa}',
    '    BasePath    REG_SZ    \\\\?\\D:\\wsl\\debian',
    '    DistributionName    REG_SZ    Debian',
  ].join('\r\n')
  assert.deepEqual(parseLxss(output), [
    { name: 'Ubuntu', basePath: 'C:\\Users\\me\\AppData\\Local\\Packages\\Ubuntu\\LocalState' },
    { name: 'Debian', basePath: 'D:\\wsl\\debian' },
  ])
})

test('.wslconfig reads as section.key, comments left out', () => {
  assert.deepEqual(parseIni('[wsl2]\nmemory=42GB # half\n\n[experimental]\nautoMemoryReclaim = gradual\n'), {
    'wsl2.memory': '42GB',
    'experimental.automemoryreclaim': 'gradual',
  })
})

test('meminfo values are in bytes', () => {
  assert.deepEqual(parseMeminfo('MemTotal:       43135108 kB\nSwapFree:              0 kB\n'), { MemTotal: 43135108 * 1024, SwapFree: 0 })
})

test('the free memory in blocks of 64 kB is the one of the normal zones, as the kernel keeps the others in reserve', () => {
  const normal = 'Node 0, zone   Normal  30116   9670   4714    118      2      0      1      0      0      0      0'
  const low = 'Node 0, zone    DMA32   5416   2577   1981   1388    213     95     48      4      1      1      0'
  assert.equal(contiguousFree(`${low}\n${normal}\n`, 4096), (2 * 16 + 64) * 4096)
  // reads the low zone of a small machine, which has no normal one
  assert.equal(contiguousFree('Node 0, zone    DMA32   10   0   0   0   3   0\n', 4096), 3 * 16 * 4096)
  assert.equal(contiguousFree('', 4096), undefined)
})

test('allocations the kernel refused are counted, with the last one and its program', () => {
  const output = [
    '2026-12-23T18:09:53+01:00 PC kernel: git: page allocation failure: order:4, mode:0x40c40(GFP_NOFS|__GFP_COMP), nodemask=(null)',
    '2026-12-23T18:50:31+01:00 PC kernel: kworker/0:3: page allocation failure: order:7, mode:0xdc0(GFP_KERNEL|__GFP_ZERO), nodemask=(null)',
    '',
  ].join('\n')
  assert.deepEqual(allocationFailures(output), { count: 2, last: '2026-12-23 18:50', program: 'kworker/0:3' })
  assert.equal(allocationFailures('Archived and active journals take up 1.5G in the file system.\n'), undefined)
})

test('the kernel reserve advised is 1/32 of the memory, and 1 GiB at most', () => {
  assert.equal(memoryReserve(42 * 1024 ** 3), 1024 ** 3)
  assert.equal(memoryReserve(8 * 1024 ** 3), 256 * 1024 ** 2)
})

test('a low reserve is hinted on WSL before any failure, and elsewhere after one', () => {
  const low = { total: 42 * 1024 ** 3, reserve: 45_056 * 1024 }
  const failures = { count: 1, last: '2026-12-24 03:46', program: 'git' }
  const setting = /vm\.min_free_kbytes=1048576/
  assert.match(reserveHints({ ...low, wsl: true }).join('\n'), setting)
  assert.match(reserveHints({ ...low, wsl: false, failures }).join('\n'), setting)
  assert.deepEqual(reserveHints({ ...low, wsl: false }), [])
  // leaves out the advice once followed, as the failures stay in the journal until the next start
  assert.deepEqual(reserveHints({ ...low, reserve: 1024 ** 3, wsl: true, failures }), [])
})

test('a timer is scheduled when it has a next run', () => {
  const output = [
    'Wed 2026-10-28 16:00:00 CET 25min Wed 2026-10-28 15:00:00 CET 34min ago anacron.timer anacron.service',
    '-                                - -                                   - fstrim.timer                 fstrim.service',
  ].join('\n')
  assert.deepEqual(scheduledTimers(output), ['anacron.timer'])
})

test('processes of the same name add up', () => {
  assert.deepEqual(topProcesses(parsePs(' 1000 java\n 500 java\n 800 claude\n 10 bash\n'), 2), [
    { label: 'java', bytes: 1500 * 1024 },
    { label: 'claude', bytes: 800 * 1024 },
  ])
})

test('a disabled snap revision is the name and the revision', () => {
  const output = [
    'Name  Version  Rev   Tracking       Publisher  Notes',
    'cups  2.4.11   1266  latest/stable  openprinting✓  disabled',
    'cups  2.4.12   1272  latest/stable  openprinting✓  -',
    'core  16-2.61  2988  latest/stable  canonical✓     core,disabled',
  ].join('\n')
  assert.deepEqual(disabledSnaps(output), [
    { name: 'cups', revision: '1266' },
    { name: 'core', revision: '2988' },
  ])
})

// skips Linux-host tests on Windows where Linux system tools and paths are absent
const linuxOnly = process.platform === 'win32' && 'a Linux host on Windows'

test('a report of a Linux machine measures every source, and hints where it is worth it', { skip: linuxOnly }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'chade-report-'))
  await mkdir(join(home, '.npm'), { recursive: true })
  await writeFile(join(home, '.npm', 'blob'), 'x'.repeat(1000))
  const fakeRun: Run = async (command, args, options) => {
    if (command === 'docker' && args.includes('-v')) return { code: 0, stdout: DF_VERBOSE, stderr: '' }
    if (command === 'docker' && args[0] === 'container') return { code: 0, stdout: INSPECT, stderr: '' }
    if (command === 'docker') return { code: 0, stdout: '{"Active":"1","Reclaimable":"8GB (80%)","Size":"10GB","TotalCount":"9","Type":"Images"}\n{"Active":"1","Reclaimable":"6.1GB","Size":"26.4GB","TotalCount":"4","Type":"Build Cache"}\n', stderr: '' }
    if (command === 'journalctl') return { code: 0, stdout: 'Archived and active journals take up 1.5G in the file system.\n', stderr: '' }
    if (command === 'snap') return { code: NOT_FOUND, stdout: '', stderr: '' }
    if (command === 'ps') return { code: 0, stdout: ' 2000 java\n 400000 kubelite\n', stderr: '' }
    return run(command, args, options)
  }
  const host: Host = { machine: 'TEST-PC', home, run: fakeRun, systems: [{ kind: 'linux', id: 'linux' }] }
  const result = await report(undefined, host)
  const titles = result.sections.map((section) => section.title)
  assert.deepEqual(titles, ['Memory', 'Linux disk', 'Docker', 'Journal', 'Caches', 'Security'])
  const text = renderReport(result)
  assert.match(text, /docker image prune -a --filter until=168h -f/)
  assert.match(text, /docker container rm mongodb practical_morse upbeat_goodall/)
  // counts build cache shared with images once under images rather than twice
  assert.match(text, /Build Cache\s+26\.4 GB, 6\.1 GB reclaimable, 8\.5 GB shared with images, 1 of 4 in use/)
  assert.match(text, /on disk\s+27\.9 GB/)
  assert.match(text, /journalctl --vacuum-size=500M/)
  assert.match(text, /sudo microk8s stop/)
  assert.match(text, /~\/\.npm\s+1\.0 kB/)
  assert.match(text, /^ {4}How to: chade ui, Docs, System clean-up, #journal$/m)
  // reports caches below the cleanup threshold without emitting a hint
  assert.doesNotMatch(text, /npm cache clean/)
})

test('tasklist gives the memory of each process in kB, whatever the digit grouping of the locale', () => {
  const output = ['"System Idle Process","0","Services","0","8 K"', '"Code.exe","4120","Console","1","1 234 567 Ko"', '"Code.exe","4200","Console","1","1.000 K"', '"svchost.exe","900","Services","0","N/A"'].join('\r\n')
  assert.deepEqual(parseTasklist(output), [
    { name: 'System Idle Process', bytes: 8 * 1024 },
    { name: 'Code.exe', bytes: 1_234_567 * 1024 },
    { name: 'Code.exe', bytes: 1000 * 1024 },
  ])
})

const robocopySummary = (bytes: number): string =>
  ['', '              Total    Copi\u00e9   Ignor\u00e9 Discordance \u00c9CHEC  Extras', '   R\u00e9p. :  54  54  0  0  0  0', 'Fichiers :  155  155  0  0  0  0', `  Octets :  ${bytes}  ${bytes}  0  0  0  0`, '  Heures :   0:00:00   0:00:00   0:00:00   0:00:00', ''].join('\r\n')

test('robocopy gives the bytes of a folder, whatever the language of Windows', () => {
  assert.equal(parseRobocopy(robocopySummary(138_530_576)), 138_530_576)
  assert.equal(parseRobocopy('ERROR 2 (0x00000002) Accessing Source Directory'), undefined)
})

// mocks Windows reporting tools over a temporary drive folder returning fixed byte sizes
function windowsTools(drive: string, bytes: number): Run {
  const variables: Record<string, string> = { '%USERPROFILE%': String.raw`C:\Users\me`, '%LOCALAPPDATA%': String.raw`C:\Users\me\AppData\Local` }
  return (command, args) => {
    const answer = (stdout: string, code = 0) => Promise.resolve({ code, stdout, stderr: '' })
    if (command === 'cmd.exe') return args[2] === 'echo' ? answer(variables[args[3]] ?? args[3]) : answer('', NOT_FOUND)
    if (command === 'wslpath') return answer(join(drive, args[1].slice(3).replaceAll('\\', '/')))
    if (command === 'tasklist.exe') return answer('"Code.exe","4120","Console","1","2 000 K"\r\n')
    if (command === 'powershell.exe') return answer('66540240\r\n15509544\r\n')
    // returns robocopy exit code 1 for a normal listing that found files
    if (command === 'robocopy.exe') return answer(robocopySummary(bytes), 1)
    return answer('', NOT_FOUND)
  }
}

test('a report from WSL measures Windows and the distribution, each in its own sections', { skip: linuxOnly }, async () => {
  const drive = await mkdtemp(join(tmpdir(), 'chade-report-'))
  const home = await mkdtemp(join(tmpdir(), 'chade-report-'))
  const profile = join(drive, 'Users', 'me')
  await mkdir(join(profile, '.nuget', 'packages'), { recursive: true })
  await mkdir(join(profile, '.claude', 'projects', 'one'), { recursive: true })
  await writeFile(join(profile, '.claude', 'projects', 'one', 'session.jsonl'), '{}')
  await mkdir(join(profile, 'projects', 'portal', '.git'), { recursive: true })
  const fakeRun = windowsTools(drive, 17_000_000_000)
  const host: Host = {
    machine: 'TEST-PC',
    home,
    run: fakeRun,
    windows: new Windows(fakeRun),
    systems: [
      { kind: 'windows', id: 'windows' },
      { kind: 'linux', id: 'wsl-test' },
    ],
  }
  const config = { store: '', redact: [], windows: { files: [], inventories: [], repos: [String.raw`%NOWHERE%\projects`, String.raw`%USERPROFILE%\projects`] } } as unknown as Config
  const result = await report(config, host)
  const titles = (system: string) => result.sections.filter((section) => section.system === system && !section.title.endsWith('disk')).map((section) => section.title)
  assert.deepEqual(titles('windows'), ['Memory', 'Caches', 'Agent sessions', 'Repositories', 'Security'])
  assert.deepEqual(titles('wsl-test').filter((title) => title !== 'Memory'), ['Security'])
  const text = renderReport(result)
  assert.match(text, /=== windows ===[\s\S]+=== wsl-test ===/)
  assert.match(text, /RAM\s+52\.3 GB used of 68\.1 GB/)
  assert.match(text, /%USERPROFILE%\\\.nuget\\packages holds 17\.0 GB, cleared from a Windows prompt with:/)
  assert.match(text, /%USERPROFILE%\\\.claude\\projects\s+17\.0 GB, 1 session\(s\), 0 older/)
  assert.match(text, /%USERPROFILE%\\projects\\portal\s+17\.0 GB/)
})

test('a report from Windows measures with Windows tools, and leaves the Linux sections out', async () => {
  const home = await mkdtemp(join(tmpdir(), 'chade-report-'))
  const fakeRun: Run = async (command) => {
    if (command === 'tasklist.exe') return { code: 0, stdout: '"Code.exe","4120","Console","1","2 000 K"\r\n', stderr: '' }
    if (command === 'cmd.exe' || command === 'docker') return { code: NOT_FOUND, stdout: '', stderr: '' }
    throw new Error(`${command} is not a Windows tool`)
  }
  const host: Host = { machine: 'TEST-PC', home, run: fakeRun, windows: new Windows(fakeRun, true), systems: [{ kind: 'windows', id: 'windows' }] }
  const result = await report(undefined, host)
  // accounts for a real C: drive present when running tests natively on Windows
  assert.deepEqual(
    result.sections.map((section) => section.title).filter((title) => title !== 'Windows disk'),
    ['Memory', 'Security'],
  )
  // omits WSL settings hints when the registry lists no WSL distributions
  assert.ok(!result.sections.some((section) => section.title === 'WSL settings'))
  const text = renderReport(result)
  assert.match(text, /RAM\s+.+ used of /)
  assert.match(text, /process Code\.exe\s+2\.0 MB/)
  // omits system section dividers when a report covers only one system
  assert.doesNotMatch(text, /===/)
})
