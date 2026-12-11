import { expect, type Locator, type Page } from '@playwright/test'
import { AppPage } from './AppPage.js'

// The changes of one file, shown in place of the history.
export class FileComparison {
  readonly path: Locator
  readonly status: Locator
  readonly added: Locator
  readonly removed: Locator
  readonly note: Locator

  constructor(readonly view: Locator) {
    this.path = view.locator('.diff-head .file-path')
    this.status = view.locator('.diff-head .status')
    this.added = view.locator('.line.add .text')
    this.removed = view.locator('.line.del .text')
    this.note = view.locator('p')
  }

  async close(): Promise<void> {
    await this.view.getByRole('button', { name: 'Close' }).click()
  }
}

// The page of one repository: its branches, its history as a graph, the files of the commit chosen, and the changes of one of them.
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
  // Bold text in the page, which a subject or a line holding markup must not make.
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

  // Opens the address chade ui gives, going on to a repository, and to one of its commits when given.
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

  // The names drawn on a commit: branches, tags and HEAD.
  refs(subject: string): Locator {
    return this.commit(subject).locator('.ref')
  }

  // The lines of the graph that leave a commit.
  lines(subject: string): Locator {
    return this.commit(subject).locator('svg path')
  }

  // The mark IstarCI gives the commit in the history.
  check(subject: string): Locator {
    return this.commit(subject).locator('.check')
  }

  // The link of the commit chosen to its page in IstarCI.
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

  // The line of a branch in the list, with its buttons.
  branchLine(name: string): Locator {
    return this.page.locator('#branches .branch-line').filter({ has: this.page.locator('.branch-name', { hasText: new RegExp(`^${name}$`) }) })
  }

  // The turning ring of a button of a branch, while its action runs.
  branchRunning(name: string): Locator {
    return this.branchLine(name).locator('.action.running')
  }

  async branchLineHeight(name: string): Promise<number> {
    return (await this.branchLine(name).boundingBox())?.height ?? 0
  }

  // The link to the updates of the repository, by its text.
  updatesLink(text: string): Locator {
    return this.page.locator('#branches').getByRole('link', { name: text })
  }

  // finds the link to the findings of the last scan in the repository, by its text
  findingsLink(text: string): Locator {
    return this.page.locator('#branches').getByRole('link', { name: text })
  }

  // A button that shows more of a list or of a file, by its text.
  more(text: string): Locator {
    return this.page.getByRole('button', { name: text })
  }

  // The heading of the tags, which opens and closes their list.
  get tagsToggle(): Locator {
    return this.page.locator('#branches .group-toggle')
  }

  // Hides the commits of a branch from the history, or shows them again.
  async toggleBranch(branch: string, action: 'Hide' | 'Show'): Promise<void> {
    await this.branch(branch).hover()
    await this.page.getByRole('button', { name: `${action} ${branch}`, exact: true }).click()
  }

  // Opens the changes of a file of the commit chosen, from the list of its files.
  async openFile(path: string): Promise<void> {
    await this.files.filter({ hasText: path }).click()
    await expect(this.comparison.path).toContainText(path)
  }

  // Fetch, Pull or Push, and the notice that it is done.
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

  // Moves a branch that is not checked out to its upstream.
  async pullBranch(branch: string): Promise<void> {
    await this.branch(branch).hover()
    await this.page.getByRole('button', { name: `Pull ${branch}`, exact: true }).click()
    await expect(this.notice).toHaveText(`Pulled ${branch}`)
  }

  // The question a deletion asks before it deletes, with what would be lost.
  get deleteQuestion(): Locator {
    return this.page.locator('#delete-text')
  }

  // The button that deletes a branch, which the branch checked out has not.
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

  // The files under a title of the uncommitted changes: Staged, Not staged or Untracked.
  part(title: string): Locator {
    // From its first letter, as Staged is also the end of Not staged.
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

  // Drags the bar between the history and the changes, to the right by the pixels given, or to the left when negative.
  async resizeHistory(by: number): Promise<void> {
    await this.drag(this.resizer, by)
  }

  // Drags the bar between the branches and the history.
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

  // Reads the repository again, without waiting for it.
  async refresh(): Promise<void> {
    await this.refreshButton.click()
  }

  // Reads the repository again, and waits until the parts of the page given are drawn again.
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
