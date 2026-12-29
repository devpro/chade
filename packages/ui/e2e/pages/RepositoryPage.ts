import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// wraps the file diff viewer displayed in place of commit history
export class FileComparison {
  readonly path: Locator
  readonly status: Locator
  readonly added: Locator
  readonly removed: Locator
  readonly note: Locator
  readonly pictures: Locator
  readonly pictureNames: Locator

  constructor(readonly view: Locator) {
    this.path = view.locator('.diff-head .file-path')
    this.status = view.locator('.diff-head .status')
    this.added = view.locator('.line.add .text')
    this.removed = view.locator('.line.del .text')
    this.note = view.locator('p')
    this.pictures = view.locator('.pictures img')
    this.pictureNames = view.locator('.pictures figcaption')
  }

  // gives the width of each image as the browser decoded it, and as the page draws it
  async pictureWidths(): Promise<{ natural: number; drawn: number }[]> {
    return this.pictures.evaluateAll((images) => (images as HTMLImageElement[]).map((image) => ({ natural: image.naturalWidth, drawn: image.clientWidth })))
  }

  async close(): Promise<void> {
    await this.view.getByRole('button', { name: 'Close' }).click()
  }
}

// wraps a single repository page: branches, commit graph, changed files and diff viewer
export class RepositoryPage extends AppPage {
  readonly name: Locator
  readonly path: Locator
  readonly web: Locator
  readonly state: Locator
  readonly commits: Locator
  readonly subjects: Locator
  readonly workingTree: Locator
  readonly branches: Locator
  readonly tags: Locator
  readonly changes: Locator
  readonly heading: Locator
  readonly body: Locator
  readonly hash: Locator
  readonly files: Locator
  readonly comparison: FileComparison
  readonly history: Locator
  readonly resizer: Locator
  readonly sideResizer: Locator
  readonly notice: Locator
  readonly noticeText: Locator
  readonly commitMessage: Locator
  readonly commitButton: Locator
  readonly amend: Locator
  readonly amendButton: Locator
  readonly parts: Locator
  readonly selectedFile: Locator
  readonly changeErrors: Locator
  readonly historyError: Locator
  readonly graphDots: Locator
  readonly workingTreeDots: Locator
  readonly workingTreeLines: Locator
  readonly technologies: Locator
  readonly stageAll: Locator
  readonly newBranchName: Locator
  readonly cancel: Locator
  readonly dismiss: Locator
  // locates any rendered bold markup to verify untrusted git text never injects HTML
  readonly boldMarkup: Locator

  constructor(page: Page) {
    super(page)
    this.name = page.locator('#repository-name')
    this.path = page.locator('#repository-path')
    this.web = page.locator('#repository-web')
    this.state = page.locator('#repository-state')
    this.commits = page.locator('#history .commit-row:not(.working-tree)')
    this.subjects = this.commits.locator('.subject')
    this.workingTree = page.locator('#history .working-tree')
    this.branches = page.locator('#branches .branch-item')
    this.tags = page.locator('#branches .tag-item')
    this.changes = page.locator('#detail')
    this.heading = this.changes.locator('h2')
    this.body = this.changes.locator('.body')
    this.hash = this.changes.locator('.facts .hash')
    this.files = this.changes.locator('.index .file-link')
    this.comparison = new FileComparison(page.locator('#diff'))
    this.history = page.locator('#history')
    this.resizer = page.getByRole('separator', { name: 'Width of the history' })
    this.sideResizer = page.getByRole('separator', { name: 'Width of the branches' })
    this.notice = page.locator('#notice-title')
    this.noticeText = page.locator('#notice-text')
    this.commitMessage = page.getByRole('textbox', { name: 'Commit message' })
    this.commitButton = page.getByRole('button', { name: 'Commit', exact: true })
    this.amend = page.getByRole('checkbox', { name: 'Amend the last commit' })
    this.amendButton = page.getByRole('button', { name: 'Amend', exact: true })
    this.parts = this.changes.locator('h3')
    this.selectedFile = this.changes.locator('.file-link.selected')
    this.changeErrors = this.changes.locator('.error')
    this.historyError = this.history.locator('.error')
    this.graphDots = this.commits.locator('svg circle')
    this.workingTreeDots = this.workingTree.locator('svg circle')
    this.workingTreeLines = this.workingTree.locator('svg path')
    this.technologies = page.locator('#branches .technology')
    this.stageAll = page.getByRole('button', { name: 'Stage all new files' })
    this.newBranchName = page.getByRole('textbox', { name: 'Name of the new branch' })
    this.cancel = page.getByRole('button', { name: 'Cancel' })
    this.dismiss = page.getByRole('button', { name: 'Dismiss' })
    this.boldMarkup = page.locator('#repository b')
  }

  // signs in directly to a repository page and optional commit hash
  async signIn(url: string, system: string, path: string, commit?: string): Promise<void> {
    const params = new URLSearchParams({ system, path, ...(commit ? { commit } : {}) })
    await this.page.goto(`${url}&${params}`)
  }

  async expectOpen(name: string): Promise<void> {
    await expect(this.name).toHaveText(name)
    await expect(this.commits.first()).toBeVisible()
  }

  commit(subject: string): Locator {
    return this.commits.filter({ hasText: subject })
  }

  // locates branch, tag and HEAD labels drawn on a commit row
  refs(subject: string): Locator {
    return this.commit(subject).locator('.ref')
  }

  // locates outgoing graph edge lines for a commit row
  lines(subject: string): Locator {
    return this.commit(subject).locator('svg path')
  }

  // locates the IstarCI status mark on a commit row
  check(subject: string): Locator {
    return this.commit(subject).locator('.check')
  }

  // locates the IstarCI run link in the selected commit details
  get checkLink(): Locator {
    return this.changes.locator('.check-link')
  }

  async choose(subject: string): Promise<void> {
    await this.commit(subject).click()
    await expect(this.commit(subject)).toHaveClass(/selected/)
  }

  branch(name: string): Locator {
    return this.branches.filter({ has: this.page.locator('.branch-name', { hasText: new RegExp(`^${name}$`) }) })
  }

  // locates a branch row along with its inline action buttons
  branchLine(name: string): Locator {
    return this.page.locator('#branches .branch-line').filter({ has: this.page.locator('.branch-name', { hasText: new RegExp(`^${name}$`) }) })
  }

  // locates the active spinner beside a branch button while its action runs
  branchRunning(name: string): Locator {
    return this.branchLine(name).locator('.action.running')
  }

  async branchLineHeight(name: string): Promise<number> {
    return (await this.branchLine(name).boundingBox())?.height ?? 0
  }

  // locates the sidebar link to repository updates by text
  updatesLink(text: string): Locator {
    return this.page.locator('#branches').getByRole('link', { name: text })
  }

  // finds the link to the findings of the last scan in the repository, by its text
  findingsLink(text: string): Locator {
    return this.page.locator('#branches').getByRole('link', { name: text })
  }

  // locates an expand button for truncated lists or diffs by text
  more(text: string): Locator {
    return this.page.getByRole('button', { name: text })
  }

  // locates the collapsible tags section header
  get tagsToggle(): Locator {
    return this.page.locator('#branches .group-toggle')
  }

  // hides or restores a branch's exclusive commits in the history graph
  async toggleBranch(branch: string, action: 'Hide' | 'Show'): Promise<void> {
    await this.branch(branch).hover()
    await this.page.getByRole('button', { name: `${action} ${branch}`, exact: true }).click()
  }

  // opens a changed file's diff from the current commit or working tree list
  async openFile(path: string): Promise<void> {
    await this.files.filter({ hasText: path }).click()
    await expect(this.comparison.path).toContainText(path)
  }

  // locates a top-level Fetch, Pull or Push action button
  action(name: 'Fetch' | 'Pull' | 'Push'): Locator {
    return this.page.getByRole('button', { name, exact: true })
  }

  async run(action: 'Fetch' | 'Pull' | 'Push', done: string): Promise<void> {
    await this.action(action).click()
    await expect(this.notice).toHaveText(done)
  }

  async checkOut(branch: string): Promise<void> {
    await this.branch(branch).hover()
    await this.page.getByRole('button', { name: `Check out ${branch}`, exact: true }).click()
    await expect(this.notice).toHaveText(`Checked out ${branch}`)
  }

  // fast-forwards a non-HEAD branch to its upstream via its inline button
  async pullBranch(branch: string): Promise<void> {
    await this.branch(branch).hover()
    await this.page.getByRole('button', { name: `Pull ${branch}`, exact: true }).click()
    await expect(this.notice).toHaveText(`Pulled ${branch}`)
  }

  // locates the inline branch deletion confirmation prompt
  get deleteQuestion(): Locator {
    return this.page.locator('#delete-text')
  }

  // locates the delete button for a branch, absent on the checked-out branch
  deleteButton(branch: string): Locator {
    return this.page.getByRole('button', { name: `Delete ${branch}`, exact: true })
  }

  async askDelete(branch: string): Promise<void> {
    await this.branch(branch).hover()
    await this.deleteButton(branch).click()
    await expect(this.deleteQuestion).toBeVisible()
  }

  async confirmDelete(branch: string): Promise<void> {
    await this.page.getByRole('button', { name: 'Delete branch', exact: true }).click()
    await expect(this.notice).toHaveText(`Deleted ${branch}`)
    await expect(this.deleteQuestion).toBeHidden()
  }

  async createBranch(name: string): Promise<void> {
    await this.page.getByRole('button', { name: 'New branch' }).click()
    await this.newBranchName.fill(name)
    await this.page.getByRole('button', { name: 'Create branch' }).click()
  }

  // locates file paths under a working-tree section (Staged, Not staged or Untracked)
  part(title: string): Locator {
    // anchors the heading match at start of string so Staged does not match Not staged
    return this.changes.locator('h3', { hasText: new RegExp(`^${title}`) }).locator('+ ul .file-path')
  }

  async stage(path: string): Promise<void> {
    await this.page.getByRole('button', { name: `Stage ${path}`, exact: true }).click()
    await expect(this.notice).toHaveText(`Staged ${path}`)
  }

  async unstage(path: string): Promise<void> {
    await this.page.getByRole('button', { name: `Unstage ${path}`, exact: true }).click()
    await expect(this.notice).toHaveText(`Unstaged ${path}`)
  }

  async commitWith(message: string): Promise<void> {
    await this.commitMessage.fill(message)
    await this.commitButton.click()
    await expect(this.notice).toHaveText('Committed')
  }

  // drags the history/changes splitter horizontally by the given pixel offset
  async resizeHistory(by: number): Promise<void> {
    await this.drag(this.resizer, by)
  }

  // drags the branches/history splitter horizontally by the given pixel offset
  async resizeBranches(by: number): Promise<void> {
    await this.drag(this.sideResizer, by)
  }

  async branchesWidth(): Promise<number> {
    return (await this.page.locator('#branches').boundingBox())?.width ?? 0
  }

  private async drag(bar: Locator, by: number): Promise<void> {
    const box = await bar.boundingBox()
    if (!box) throw new Error('the bar is not shown')
    await this.page.mouse.move(box.x + box.width / 2, box.y + 100)
    await this.page.mouse.down()
    await this.page.mouse.move(box.x + box.width / 2 + by, box.y + 100, { steps: 5 })
    await this.page.mouse.up()
  }

  // clicks Refresh without awaiting redraw completion
  async refresh(): Promise<void> {
    await this.refreshButton.click()
  }

  // clicks Refresh and waits until every listed container replaces its DOM children
  async refreshRedrawn(views: Locator[]): Promise<void> {
    // marks what the page shows before, so that a part is drawn again when no mark is left in it
    for (const view of views) await view.evaluate((shown) => shown.firstElementChild?.setAttribute('data-old', ''))
    await this.refresh()
    for (const view of views) await expect(view.locator('[data-old]')).toHaveCount(0)
  }

  async historyWidth(): Promise<number> {
    return (await this.history.boundingBox())?.width ?? 0
  }

  async back(): Promise<void> {
    await this.page.getByRole('link', { name: '← Repositories' }).click()
  }
}
