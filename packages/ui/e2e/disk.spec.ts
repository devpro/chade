import { expect, test } from './fixtures.js'
import { DiskPage } from './pages/DiskPage.js'
import { RepositoriesPage } from './pages/RepositoriesPage.js'

test('the top of the page opens the disk, which says it measures, then shows the whole disk of the first system', async ({ repositories }) => {
  await repositories.menu('Disk').click()
  const disk = repositories.as(DiskPage)
  await disk.expectAddress(/#disk$/)
  await expect(disk.state).toHaveText('Measuring the disk, which can take a few minutes…')
  await expect(disk.age).toHaveText('Measuring…')
  await disk.expectMeasured()
  await expect(disk.age).toHaveText('Read just now')
  await expect(disk.tabs).toHaveText(['windows', 'wsl-ubuntu'])
  await expect(disk.tab('windows')).toHaveAttribute('aria-selected', 'true')
})

test('Windows lists what its drive holds, with the sizes of the files and the folders an administrator reads @layout', async ({ disk }, testInfo) => {
  await expect(disk.summary).toHaveText('689.2 GB used of 1.0 TB, 332.9 GB free')
  await expect(disk.crumbs).toHaveText(['C:\\'])
  await expect(disk.names).toHaveText(['Users\\', 'ProgramData\\', 'Windows\\', 'hiberfil.sys', 'Smaller than 395.0 MB', 'System Volume Information\\'])
  await expect(disk.notes).toHaveText([
    '1 folder that only an administrator reads is not measured.',
    'The sizes are those of the files, so a sparse file, such as the disk image of WSL, and the hard links of Windows count in full.',
  ])
  await disk.shot(testInfo, 'disk-windows')
  await disk.open('Users')
  await expect(disk.crumbs).toHaveText(['C:\\', 'Users'])
  await disk.expectAddress(/#disk\?system=windows&at=C%3A%5CUsers$/)
})

test('Linux lists what its file system holds, largest first, and what is not measured @layout', async ({ disk }, testInfo) => {
  await disk.showSystem('wsl-ubuntu')
  await expect(disk.summary).toHaveText('281.5 GB used of 1.1 TB, 744.6 GB free')
  await expect(disk.crumbs).toHaveText(['/ (root)'])
  // What is smaller than the threshold comes after what is listed, and a folder only root reads comes last, without a size.
  await expect(disk.names).toHaveText(['home/', 'usr/', 'var/', 'Smaller than 52.0 MB', 'root/'])
  await expect(disk.row('usr/')).toContainText('7.0 GB')
  await expect(disk.row('Smaller than 52.0 MB')).toContainText('2.0 GB')
  await expect(disk.row('root/')).toContainText('not readable')
  await expect(disk.size('root/')).toHaveCount(0)
  await expect(disk.notes).toHaveText([
    /^[\d.]+ GB of the 281\.5 GB used are not measured, in 3 folders that only root reads\.$/,
    'Docker keeps its data in /var/lib/docker, which the report measures with Docker itself.',
  ])
  await disk.shot(testInfo, 'disk')
})

test('a folder opens on what it holds, under the same notes, and the path at the top and Back go up again @layout', async ({ disk }, testInfo) => {
  await disk.showSystem('wsl-ubuntu')
  const notes = await disk.notes.allTextContents()
  await disk.open('home')
  await disk.open('e2e')
  await disk.expectAddress(/#disk\?system=wsl-ubuntu&at=%2Fhome%2Fe2e$/)
  await expect(disk.crumbs).toHaveText(['/ (root)', 'home', 'e2e'])
  await expect(disk.names).toHaveText(['.cache/', '.npm/', 'repos/', 'ubuntu-24.04.iso', '.nuget/', '.vscode-server/', '.config/', 'Smaller than 52.0 MB'])
  await expect(disk.row('.cache/')).toContainText('18.9 GB')
  await expect(disk.row('.cache/')).toContainText('21%')
  // A file, and a folder of small things only, have nothing to open.
  await expect(disk.link('ubuntu-24.04.iso')).toHaveCount(0)
  await expect(disk.link('.config/')).toHaveCount(0)
  await expect(disk.row('.config/')).toHaveAttribute('title', 'Everything in it is smaller than 52.0 MB')
  // The notes are about the whole measure, so the page keeps them from one folder to the next.
  await expect(disk.notes).toHaveText(notes)
  await disk.shot(testInfo, 'disk-folder')
  await disk.goBack()
  await expect(disk.crumbs).toHaveText(['/ (root)', 'home'])
  await disk.up('/ (root)')
  await expect(disk.names.first()).toHaveText('home/')
})

test('the folders only root reads are listed in their folder, without a size', async ({ disk }) => {
  await disk.showSystem('wsl-ubuntu')
  await disk.open('var')
  await disk.open('lib')
  await expect(disk.names).toHaveText(['snapd/', 'Smaller than 52.0 MB', 'containerd/', 'docker/'])
  await expect(disk.row('docker/')).toContainText('not readable')
  await expect(disk.row('docker/')).toHaveAttribute('title', 'Only root reads this folder, so what it holds is not measured')
})

test('an address of a folder that the measure does not list shows the nearest folder it lists', async ({ disk, server }) => {
  await disk.visit(server.url.replace('#', '#disk?system=wsl-ubuntu&at=%2Fhome%2Fe2e%2Fgone%2Ffolder&'))
  await disk.expectMeasured()
  await expect(disk.tab('wsl-ubuntu')).toHaveAttribute('aria-selected', 'true')
  await expect(disk.crumbs).toHaveText(['/ (root)', 'home', 'e2e'])
})

test('the disk and the repositories open on the system chosen last on either page', async ({ disk }) => {
  const repositories = disk.as(RepositoriesPage)
  await disk.showSystem('wsl-ubuntu')
  await disk.menu('Repositories').click()
  await expect(repositories.tab('wsl-ubuntu')).toHaveAttribute('aria-selected', 'true')
  await repositories.showSystem('windows')
  await repositories.menu('Disk').click()
  await expect(disk.tab('windows')).toHaveAttribute('aria-selected', 'true')
})

test('Measure measures again, and Refresh reads the saved measure without measuring', async ({ disk }) => {
  await disk.showSystem('wsl-ubuntu')
  const home = disk.row('home/')
  const reads = disk.reads()
  await disk.comeBack()
  await disk.refresh()
  await expect.poll(() => reads).toEqual(['saved'])
  await expect(disk.state).toHaveText(/^Measured /)
  const before = await home.textContent()
  await disk.measure.click()
  await expect(disk.state).toHaveText('Measuring the disk, which can take a few minutes…')
  await expect(disk.measure).toBeDisabled()
  await expect(disk.state).toHaveText(/^Measured /)
  await expect(disk.measure).toBeEnabled()
  await expect(home).not.toHaveText(before ?? '')
  expect(reads).toEqual(['saved', 'measured'])
})
