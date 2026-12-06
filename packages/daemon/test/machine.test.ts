import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareLists, readList, shownPath, type StoredList } from '../src/index.js'

const entries = (path: string, content: string) => readList(path, content)?.entries

test('a list of names gives one entry for each line, without the empty ones', () => {
  assert.deepEqual(entries('inventories/apt-manual.txt', 'curl\n\ngit\n'), [{ name: 'curl' }, { name: 'git' }])
  assert.deepEqual(entries('inventories/wsl-distros.txt', 'Ubuntu\n'), [{ name: 'Ubuntu' }])
  assert.deepEqual(entries('inventories/systemd-services.txt', 'ssh.service\napt-daily.timer\n'), [{ name: 'ssh.service' }, { name: 'apt-daily.timer' }])
})

test('each inventory chade collects has its title and its group, and one it does not know is a list of its own', () => {
  const titles = (path: string) => {
    const list = readList(path, 'a\n')
    return list && [list.id, list.title, list.group]
  }
  assert.deepEqual(titles('inventories/apt-manual.txt'), ['apt-manual', 'APT, installed by hand', 'packages'])
  assert.deepEqual(titles('inventories/vscode-extensions.txt'), ['vscode-extensions', 'VS Code extensions', 'editor'])
  assert.deepEqual(titles('inventories/scheduled-tasks.txt'), ['scheduled-tasks', 'Scheduled tasks', 'services'])
  assert.deepEqual(titles('inventories/git-repos.txt'), ['git-repos', 'Git repositories', 'git'])
  assert.deepEqual(titles('inventories/docker-contexts.txt'), ['docker-contexts', 'docker-contexts', 'other'])
  // The data chade keeps for Puppet and the files of the system are no inventory.
  assert.equal(readList('inventories/puppet-facts.json', '{}'), undefined)
  assert.equal(readList('files/etc/hosts', 'a\n'), undefined)
})

test('packages and extensions give their versions apart from their names', () => {
  const snap = 'Name      Version   Rev    Tracking       Publisher   Notes\ncore22    20260101  1748   latest/stable  canonical** base\nchromium  156.0     3569   latest/stable  canonical** -\n'
  assert.deepEqual(entries('inventories/snap.txt', snap), [
    { name: 'core22', detail: '20260101' },
    { name: 'chromium', detail: '156.0' },
  ])
  // A list written without its header keeps every line.
  assert.deepEqual(entries('inventories/snap.txt', 'core22 20260101\n'), [{ name: 'core22', detail: '20260101' }])
  assert.deepEqual(entries('inventories/npm-global.txt', '@devprofr/chade@0.1.15\nnpm@11.19.1\n'), [
    { name: '@devprofr/chade', detail: '0.1.15' },
    { name: 'npm', detail: '11.19.1' },
  ])
  assert.deepEqual(entries('inventories/vscode-extensions.txt', 'editorconfig.editorconfig@0.18.2\n'), [{ name: 'editorconfig.editorconfig', detail: '0.18.2' }])
  const dotnet = 'Package Id      Version      Commands\n-------------------------------------\ndotnet-ef       9.0.1        dotnet-ef\n'
  assert.deepEqual(entries('inventories/dotnet-tools.txt', dotnet), [{ name: 'dotnet-ef', detail: '9.0.1' }])
})

test('the export of WinGet gives the packages of every source, and a file that is not JSON gives none', () => {
  const winget = JSON.stringify({ Sources: [{ Packages: [{ PackageIdentifier: 'Git.Git' }, { PackageIdentifier: 'Microsoft.VisualStudioCode', Version: '1.96.0' }] }] })
  assert.deepEqual(entries('inventories/winget.json', winget), [{ name: 'Git.Git' }, { name: 'Microsoft.VisualStudioCode', detail: '1.96.0' }])
  assert.deepEqual(entries('inventories/winget.json', 'not json'), [])
})

test('settings, repositories, crontab and scheduled tasks read as what they are', () => {
  assert.deepEqual(entries('inventories/git-config.txt', 'user.name=Ada Lovelace\ncore.editor=code --wait\n'), [
    { name: 'user.name', detail: 'Ada Lovelace' },
    { name: 'core.editor', detail: 'code --wait' },
  ])
  const repos = '~/repos/chade\torigin\tgit@github.com:devpro/chade.git\n~/repos/keeptrack\tgitlab\tgit@gitlab.com:k.git\n~/repos/keeptrack\torigin\tgit@github.com:k.git\n~/repos/scratch\t-\n'
  assert.deepEqual(entries('inventories/git-repos.txt', repos), [
    { name: '~/repos/chade', detail: 'git@github.com:devpro/chade.git' },
    { name: '~/repos/keeptrack', detail: 'git@github.com:k.git, gitlab git@gitlab.com:k.git' },
    { name: '~/repos/scratch', detail: 'no remote' },
  ])
  assert.deepEqual(entries('inventories/crontab.txt', '# backup\nMAILTO=""\n0 3 * * * /usr/bin/backup --all\n@reboot /usr/bin/start\n'), [
    { name: '/usr/bin/backup --all', detail: '0 3 * * *' },
    { name: '/usr/bin/start', detail: '@reboot' },
  ])
  assert.deepEqual(entries('inventories/scheduled-tasks.txt', String.raw`\Git for Windows Updater` + '\n'), [{ name: 'Git for Windows Updater' }])
})

test('the data of Puppet gives its profiles and its versions, and its last run', () => {
  const data = '---\nworkstation::profiles: [ base, security ]\nworkstation::versions:\n  trivy: "0.76.2"\n  task: 3.54.0\nother::key: 1\n'
  assert.deepEqual(entries('provisioning/puppet.yaml', data), [
    { name: 'Profiles', detail: 'base, security' },
    { name: 'trivy', detail: '0.76.2' },
    { name: 'task', detail: '3.54.0' },
  ])
  assert.deepEqual(entries('provisioning/puppet.yaml', '---\nworkstation::profiles:\n  - base\n  - cloud\n'), [{ name: 'Profiles', detail: 'base, cloud' }])
  const run = JSON.stringify({ date: '2026-11-11T08:00:00.000Z', status: 'changed', noop: false, total: 120, changed: 3, failed: 0, engineVersion: '8.10.0' })
  assert.deepEqual(entries('inventories/puppet-last-run.json', run), [
    { name: 'Last run', detail: 'changed, 3 of 120 resources changed, 0 failed, 2026-11-11T08:00:00.000Z' },
    { name: 'Puppet', detail: '8.10.0' },
  ])
  assert.equal(readList('provisioning/hiera.yaml', '---\n'), undefined)
})

test('a file of the system is named by the path it has on the system', () => {
  assert.equal(shownPath('files/etc/wsl.conf'), '/etc/wsl.conf')
  assert.equal(shownPath('files/home/ada/.bashrc'), '~/.bashrc')
  assert.equal(shownPath('files/root/.bashrc'), '/root/.bashrc')
  assert.equal(shownPath('files/C/Users/ada/.wslconfig'), String.raw`%USERPROFILE%\.wslconfig`)
  assert.equal(shownPath('files/D/tools/settings.json'), String.raw`D:\tools\settings.json`)
})

test('two versions of a list give what was added, removed and updated, by name', () => {
  const list = (content: string): StoredList => readList('inventories/npm-global.txt', content) as StoredList
  assert.deepEqual(compareLists(list('npm@10.0.0\ntypescript@5.0.0\n'), list('npm@11.0.0\ntsx@4.0.0\n')), [
    { kind: 'added', where: 'npm, global', name: 'tsx', to: '4.0.0' },
    { kind: 'updated', where: 'npm, global', name: 'npm', from: '10.0.0', to: '11.0.0' },
    { kind: 'removed', where: 'npm, global', name: 'typescript', from: '5.0.0' },
  ])
  // A list that appears adds every entry, and one that goes away removes them.
  assert.deepEqual(compareLists(undefined, list('npm@11.0.0\n')), [{ kind: 'added', where: 'npm, global', name: 'npm', to: '11.0.0' }])
  assert.deepEqual(compareLists(list('npm@11.0.0\n'), undefined), [{ kind: 'removed', where: 'npm, global', name: 'npm', from: '11.0.0' }])
})
