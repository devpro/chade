import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { addFile, diskTree, measureFolder, parseDu, parseFound, parseRobocopyLine, parseUnreadable, renderDisk, thresholdOf } from '../src/disk.js'
import { run } from '../src/exec.js'
import type { Host } from '../src/system.js'

const MB = 1_000_000

test('du and find give their sizes and paths, one record a NUL ends', () => {
  assert.deepEqual(parseDu('8192\t/home/a b\x00105926742016\t/\x00'), new Map([['/home/a b', 8192], ['/', 105_926_742_016]]))
  // converts 512-byte blocks reported by find into bytes
  assert.deepEqual(parseFound('2048\t/home/e2e/disk.iso\x00'), [['/home/e2e/disk.iso', 1_048_576]])
})

test('the folders du cannot read are the ones it names in its errors', () => {
  const stderr = [
    "du: cannot read directory '/var/lib/docker': Permission denied",
    "du: cannot read directory '/root': Permission denied",
    "du: cannot access '/proc/1/fd/3': No such file or directory",
  ].join('\n')
  assert.deepEqual(parseUnreadable(stderr), ['/var/lib/docker', '/root'])
})

test('robocopy gives a file with its size, and a folder it cannot read in an error whose text depends on the language of Windows', () => {
  // tests real robocopy 10.0.26100 /FP /BYTES /NDL /NC output lines including header and NUL destination errors
  assert.deepEqual(parseRobocopyLine('\t  \t\t    3967\tC:\\Users\\e2e\\.bash_history'), { file: ['C:\\Users\\e2e\\.bash_history', 3967] })
  assert.deepEqual(parseRobocopyLine('\t  \t\t408627000000\tC:\\Users\\e2e\\ext4 disk.vhdx'), { file: ['C:\\Users\\e2e\\ext4 disk.vhdx', 408_627_000_000] })
  assert.deepEqual(parseRobocopyLine('2026/12/10 23:22:47 ERROR 5 (0x00000005) Accès au répertoire source C:\\System Volume Information\\'), { unreadable: 'C:\\System Volume Information' })
  assert.equal(parseRobocopyLine('2026/12/10 23:22:46 ERROR 53 (0x00000035) Accessing Destination Directory \\\\.\\NUL\\'), undefined)
  assert.equal(parseRobocopyLine('The network path was not found.'), undefined)
})

test('a file counts in each folder above it, up to the folder measured', () => {
  const folders = new Map<string, number>()
  addFile(folders, 'C:\\', '\\', 'C:\\Users\\e2e\\a.bin', 10)
  addFile(folders, 'C:\\', '\\', 'C:\\pagefile.sys', 5)
  assert.deepEqual(folders, new Map([['C:\\', 15], ['C:\\Users', 10], ['C:\\Users\\e2e', 10]]))
  const below = new Map<string, number>()
  addFile(below, 'C:\\Users', '\\', 'C:\\Users\\e2e\\a.bin', 10)
  assert.deepEqual(below, new Map([['C:\\Users', 10], ['C:\\Users\\e2e', 10]]))
})

test('the smallest size listed is a 2000th of the total, and 1 MiB at least', () => {
  assert.equal(thresholdOf(100_000 * MB), 50 * MB)
  assert.equal(thresholdOf(10 * MB), 1_048_576)
})

test('the tree lists what is large enough, largest first, and stops at the folders below the smallest size', () => {
  const folders = new Map([
    ['/', 1000 * MB],
    ['/home', 900 * MB],
    ['/home/e2e', 899 * MB],
    ['/home/e2e/repos', 600 * MB],
    ['/home/e2e/repos/small', 1 * MB],
    ['/home/e2e/.cache', 100 * MB],
    ['/usr', 90 * MB],
    ['/tmp', 1 * MB],
    ['/root', 4096],
    ['/var', 2 * MB],
    ['/var/lib/docker', 4096],
  ])
  const tree = diskTree('/', '/', folders, [['/home/e2e/disk.iso', 150 * MB], ['/home/e2e/repos/small/a.bin', 1 * MB]], ['/root', '/var/lib/docker'], 10 * MB)
  assert.deepEqual(tree, {
    name: '/',
    kind: 'folder',
    bytes: 1000 * MB,
    entries: [
      {
        name: 'home',
        kind: 'folder',
        bytes: 900 * MB,
        entries: [
          {
            name: 'e2e',
            kind: 'folder',
            bytes: 899 * MB,
            entries: [
              { name: 'repos', kind: 'folder', bytes: 600 * MB },
              { name: 'disk.iso', kind: 'file', bytes: 150 * MB },
              { name: '.cache', kind: 'folder', bytes: 100 * MB },
            ],
          },
        ],
      },
      { name: 'usr', kind: 'folder', bytes: 90 * MB },
      // keeps root-only folders listed regardless of size because their real content is unknown
      { name: 'root', kind: 'folder', bytes: 4096, unreadable: true },
    ],
  })
})

test('the tree of a drive of Windows joins its names with a backslash', () => {
  const folders = new Map([
    ['C:\\', 100 * MB],
    ['C:\\Users', 90 * MB],
    ['C:\\Users\\e2e', 90 * MB],
  ])
  const tree = diskTree('C:\\', '\\', folders, [['C:\\Users\\e2e\\ext4.vhdx', 80 * MB]], ['C:\\System Volume Information'], 10 * MB)
  assert.deepEqual(tree, {
    name: 'C:\\',
    kind: 'folder',
    bytes: 100 * MB,
    entries: [
      {
        name: 'Users',
        kind: 'folder',
        bytes: 90 * MB,
        entries: [{ name: 'e2e', kind: 'folder', bytes: 90 * MB, entries: [{ name: 'ext4.vhdx', kind: 'file', bytes: 80 * MB }] }],
      },
      // records zero bytes for unreadable Windows folders because robocopy reports no folder sizes
      { name: 'System Volume Information', kind: 'folder', bytes: 0, unreadable: true },
    ],
  })
})

test('a folder lists its 50 largest entries, and counts the others in what is smaller', () => {
  const folders = new Map([['/data', 100 * 60 * MB]])
  for (let index = 0; index < 60; index++) folders.set(`/data/${index}`, 100 * MB)
  const tree = diskTree('/data', '/', folders, [], [], MB)
  assert.equal(tree.entries?.length, 50)
})

test('the text gives each system, what was not measured, and the tree down to the depth asked', () => {
  const text = renderDisk(
    {
      machine: 'E2E-PC',
      date: '2026-12-10T22:57:00.000Z',
      measures: [
        {
          system: 'windows',
          separator: '\\',
          usage: { size: 1000 * MB * 1000, used: 600 * MB * 1000, available: 400 * MB * 1000 },
          threshold: 10 * MB,
          tree: { name: 'C:\\', kind: 'folder', bytes: 650 * MB * 1000, entries: [{ name: 'Users', kind: 'folder', bytes: 600 * MB * 1000 }] },
          unreadable: [],
          fileSizes: true,
        },
        {
          system: 'wsl-ubuntu',
          separator: '/',
          usage: { size: 1000 * MB * 1000, used: 300 * MB * 1000, available: 700 * MB * 1000 },
          threshold: 10 * MB,
          tree: {
            name: '/',
            kind: 'folder',
            bytes: 100 * MB * 1000,
            entries: [
              { name: 'home', kind: 'folder', bytes: 90 * MB * 1000, entries: [{ name: 'e2e', kind: 'folder', bytes: 90 * MB * 1000 }] },
              { name: 'root', kind: 'folder', bytes: 4096, unreadable: true },
            ],
          },
          unreadable: ['/root', '/var/lib/docker'],
        },
      ],
      failures: [{ system: 'sandbox', error: 'du is not installed' }],
    },
    1,
  )
  assert.equal(
    text,
    [
      'E2E-PC, 2026-12-10 22:57 UTC',
      '',
      '=== windows ===',
      '600.0 GB used of 1.0 TB, 400.0 GB free',
      'The sizes are those of the files, so a sparse file, such as the disk image of WSL, and the hard links of Windows count in full.',
      '',
      '650.0 GB  100%  C:\\',
      '600.0 GB   92%    Users\\',
      '',
      '=== wsl-ubuntu ===',
      '300.0 GB used of 1.0 TB, 700.0 GB free',
      '200.0 GB of the 300.0 GB used are not measured, in 2 folders that only root reads.',
      'Docker keeps its data in /var/lib/docker, which the report measures with Docker itself.',
      '',
      '100.0 GB  100%  /',
      ' 90.0 GB   90%    home/',
      '                  root/, not readable',
      '',
      '=== sandbox ===',
      'Not measured: du is not installed',
    ].join('\n'),
  )
})

test('a measure of a folder lists its large folders and files, and skips the small ones', async (t) => {
  if (process.platform === 'win32') return t.skip('du is a tool of Linux')
  const folder = await mkdtemp(join(tmpdir(), 'chade-disk-'))
  await mkdir(join(folder, 'big'))
  await mkdir(join(folder, 'small'))
  await writeFile(join(folder, 'big', 'data.bin'), Buffer.alloc(3 * 1_048_576, 1))
  await writeFile(join(folder, 'large.bin'), Buffer.alloc(2 * 1_048_576, 1))
  await writeFile(join(folder, 'small', 'note.txt'), 'small')
  const host: Host = { machine: 'TEST-PC', home: folder, run, systems: [{ kind: 'linux', id: 'linux' }] }
  const measured = await measureFolder(host, folder)
  assert.equal(measured.system, 'linux')
  assert.equal(measured.separator, '/')
  assert.equal(measured.threshold, 1_048_576)
  assert.deepEqual(measured.unreadable, [])
  assert.equal(measured.tree.name, folder)
  assert.deepEqual(
    measured.tree.entries?.map((entry) => [entry.name, entry.kind]),
    [
      ['big', 'folder'],
      ['large.bin', 'file'],
    ],
  )
  // verifies a file making up the entire folder stays listed inside it
  assert.deepEqual(measured.tree.entries?.[0].entries?.map((entry) => entry.name), ['data.bin'])
})
