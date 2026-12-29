# Web interface

```bash
chade ui
```

The interface opens in the browser, the one of Windows on WSL, and the command returns.
Its server runs in the background, on `http://127.0.0.1:7843`: the first `chade ui` starts it, and the next ones find it running.
`--no-open` prints the address without opening it, and `--port <number>` starts the server on another port.

The top of every page names the machine and links to the ten pages: Repositories, Compliance, Store, Report, Disk, Security, Updates, Inventory, Logs and Docs.

## Alerts

A red count shows in the header of every page when something needs an action now, and nothing shows the rest of the time.
A click opens the list.
The name of a problem opens the tab of the [Security](#security) page it is on, filtered on its CVE, and All findings opens the page as it is.
It gives each problem with its CVE, the version that fixes it, the places it lies in, those that run marked so, and the command when one is known.
`chade alerts` gives the same in a terminal.

Found in                                       | Raises an alert when the vulnerability is
-----------------------------------------------|------------------------------------------------
Node.js, or an update of Windows not installed | Critical, or used in attacks whatever its level
A package of a repository or of the user       | Critical and used in attacks
Any place                                      | A malicious package

"Used in attacks" means that the [list of CISA](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) names the CVE.
The packages of an image and of a cache raise no alert, unless one is malicious, as most of them never run.
The Security page lists every finding, whatever its level.

Check again reads the machine again, which takes about a minute, and the count leaves once every problem is gone.
Each check also reads again the packages that raise an alert, so an alert leaves once its fix is installed, without a new [scan](#security).
An update of the lock file alone ends no alert, as the installed packages are what is read.
A new problem in a package is found by the next scan.
An alert stays when a scanner that found it is missing or fails, and the Security page says why.

## Open a repository

`t` opens a search over the repositories of all the systems, from any page.
The letter stays a letter while a text field has the focus.

Key      | Effect
---------|--------------------------------------------------------------------------------------------
Letters  | Keep the repositories whose name or path holds every word, the best match of the name first
`↓` `↑`  | Select a repository
`Enter`  | Opens the page of the repository selected, as a click does
`Escape` | Closes the search, as a click outside of it does

## Server

Command               | Effect
----------------------|-------------------------------------------------------------------------------------------
`chade daemon start`  | Starts the server when it is not running, `--port <number>` chooses the port
`chade daemon stop`   | Stops the server
`chade daemon status` | Tells whether the server runs, on what address and since when
`chade daemon run`    | Runs the server in the terminal until Ctrl+C, which is what `start` runs in the background

The server stops with the session of the user or the machine, and the next `chade ui` starts it again.
A `chade ui` of another version of chade replaces the server an earlier version started.
The folder of the configuration holds its state, `daemon.json`, and its output, `daemon.log`.
The configuration is read at each read of the repositories, so a folder that `chade config add linux.repos <folder>` adds shows without a restart.

## Repositories

The page the interface opens on.
Each system of the machine is a tab, with the number of its repositories and of those with something to do.
A tab lists the git repositories found under `repos`, and the git of Windows reads each Windows repository, on WSL as well.

Column       | Content
-------------|---------------------------------------------------------------------------------------------------------------------
Repository   | Name and path
Remote       | Mark of the host of the remote: GitHub, GitLab, Azure DevOps, or git for any other host and a folder
Branch       | Checked out branch, or the commit of a detached HEAD
Upstream     | Commits ahead (↑) and behind (↓) the upstream branch, `no upstream`, or `upstream gone`, and the Pull or Push button
Working tree | Files changed, untracked and in conflict
Last commit  | Subject and age
Fetched      | Age of the last fetch or pull, which the ahead and behind counts are as old as

The mark at the start of a row is blue with commits to push, amber with something to commit or pull, and red with a conflict or a repository git cannot read.
The remote shown is the one the branch tracks, or origin, or the only one.
A link next to the path opens the remote on the web, at the branch checked out once pushed, on GitHub, GitLab and Bitbucket.
Pull shows beside a branch behind its upstream, and Push beside a branch ahead and not behind, or never pushed while the repository has a remote.
They run the Pull and Push of the page of the repository, one at a time, the button turning and a notice in the corner saying what git answered.
The filter keeps the repositories whose name, path or branch holds every word typed, and the checkbox keeps those with something to commit, push, pull or fix.

The technologies come from the names of the files that git tracks, `package.json` for Node.js for instance.
A chip for each technology keeps the repositories that have it, and several chips keep those that have all of them.
The address holds the technologies chosen, so a reload or a copied address shows the same list.

The list reads again every 30 seconds while it is looked at, when its tab comes back to the front, and at Refresh.
It fetches nothing by itself, so a count behind is the one of the last fetch.

## Fetch the repositories listed

Fetch, beside the filter, fetches the repositories the list shows, with the tab, the filter, the checkbox and the technologies chosen, then reads the list again.
`chade fetch <path>...` does the same in a terminal, with the paths the list shows, and `chade fetch` fetches all the repositories, or those of one system with `--system <id>`.

- Each repository runs `git fetch --all --prune`, as Fetch on its page does.
- The repositories are fetched one at a time until one is fetched, then four at a time.
- git runs as for Fetch on the page of a repository: ssh uses its agent, and a window of ssh or of the Git Credential Manager asks for what the agent does not give.
- A prompt of git in a terminal fails at once, because prompts that run at the same time mix in a terminal.
- A repository that asks for credentials before the first one is fetched stops the fetch, and no other one starts.
- After a first repository is fetched, the credentials work, so a repository that asks for credentials then fails alone and the others go on.
- A `git fetch` in a terminal, in that repository, gives the credentials, and the next Fetch goes on with the others.
- While the fetch runs, the button is Cancel, and `Ctrl+C` does the same for `chade fetch`: the fetches running stop, and no other one starts.
- Cancel is for a window that nobody answers, which would otherwise wait until the timeout, two minutes.
- The notice in the corner, and the terminal, give the count fetched, cancelled and not started, then each repository that failed and what git answered.
- A repository where another action runs is not fetched, and is counted as failed.

To make a prompt in a terminal fail, git runs with `GIT_TERMINAL_PROMPT=0`.
chade does not change the ssh command or the credential helper.
[Linux, Windows and WSL](platforms.md#fetch-and-credentials) gives what changes from one platform to another.

## A repository

The name of a repository opens its page, which goes from a branch to a commit, to its files, to the changes of one file.

Part     | Content
---------|--------------------------------------------------------------------------------------------------------------------------------------------
Branches | Local and remote branches, the one checked out marked, each with what it is ahead and behind its upstream by, then the tags from the newest
History  | Commits of every branch and tag from the newest, drawn as a graph, each with the branches and tags pointing at it
Changes  | Message, author and date of the commit chosen, and the list of the files it changed

- Under the tags come the technologies of the repository, and the link to its [updates](#updates), amber when one fixes a known vulnerability.
- Then comes the link to the findings of the last [scan](#security) in what the repository installed, red for a malicious package or a critical finding, amber for a high one.
  The Security page then shows the places of this repository alone, until its chip is clicked.
- A branch or a tag chooses the commit it points at, and scrolls the history to it, reading older commits when it is not among those listed.
- The tags start closed under their heading, which gives their count, and once opened show the 20 newest, then all of them on demand.
- `⊘` beside a branch hides it: the history leaves out the commits no other branch, tag or HEAD reaches, the branch stays listed and marked hidden, and `◉` shows it again.
- The branches hidden are kept by the browser, for each repository, and the branch checked out is never hidden.
- A file of the list opens its changes in place of the history, and Close, Escape or another commit brings the history back.
- An SVG, JPG or PNG file shows its image, before and after when the image changed, and an SVG file shows its lines under it.
  An image larger than 20 MB is not shown.
- A merge shows what it brought to its first parent, the branch it was merged into.
- A file of the working tree that is staged or unstaged keeps its changes open in its new part, and closes them when it has no change left.
- With changes in the working tree, a first line, Uncommitted changes, lists what is staged, not staged and not tracked.
- The history lists 300 commits, and a button at its end shows 300 older ones.
- Every file of a commit is listed, whatever the size of its changes, and the changes of a file are read when it opens.
- What is long is shown in steps, the rest on demand: 500 files of a list, 10,000 lines of a file, 2,000 characters of a line.
- The bar between the history and the changes is dragged to share the room, and a double click resets it.
- The bar between the branches and the history is dragged to widen the branches, and a double click resets it.
- The address names the repository, the commit and the file, so the back button of the browser works.

## Git actions

The page of a repository changes it through these actions, and no other, the list of the repositories through its Pull, its Push and its Fetch.

Action      | Where                                      | What git runs                                                                      | Icon
------------|--------------------------------------------|------------------------------------------------------------------------------------|-----
Fetch       | Top of the page                            | `git fetch --all --prune`                                                          | -
Pull        | Top of the page                            | `git pull --no-rebase --ff --no-edit`, and `git merge --abort` on a conflict       | -
Push        | Top of the page                            | `git push`, or `git push --set-upstream origin <branch>` for a branch never pushed | -
New branch  | Top of the page, then a name               | `git switch --create <name>`, from the commit checked out                          | -
Check out   | Beside a branch, when it is pointed at     | `git switch <branch>`, or `git switch --track <remote>/<branch>` for a remote one  | `⇄`
Pull        | Beside a local branch that tracks another  | `git fetch <remote> <branch>:<branch>`, a fast forward of a branch not checked out | `↓`
Delete      | Beside a local branch, then a confirmation | `git branch --delete --force <branch>`, of a branch not checked out                | `✕`
Stage       | Beside a file of the uncommitted changes   | `git add --all -- <file>`                                                          | `+`
Unstage     | Beside a staged file                       | `git reset -- <file>`                                                              | `−`
Stage all   | Beside Not staged, or Untracked            | `git add --all -- <files>`                                                         | -
Unstage all | Beside Staged                              | `git reset`                                                                        | -
Commit      | Under the message, above the files         | `git commit --message <message>`, of what is staged                                | -
Amend       | Under the message, Amend checked           | `git commit --amend --message <message>`, of a commit no remote holds              | -

A pull fast forwards when it can, and otherwise merges with a merge commit, whatever `pull.rebase` and `pull.ff` say.
The pull of a branch that is not checked out touches neither the index nor the working tree, and is refused when the branch has commits its upstream does not.
Before a branch is deleted, a line asks to confirm, and says how many of its commits are in no other branch, remote branch or tag, and are lost with it.
A branch that was squash merged on the remote has such commits, as the squash made one commit of them, and its remote branch is gone.
A renamed file is unstaged with both its paths, and staged with both until its rename is staged, as git then holds only the new one.
Checking Amend fills an empty message with the one of the commit checked out, and with nothing staged only the message changes.
A notice in a corner of the page says what runs, then what was done or what git answered, and a refusal stays until dismissed.
One action runs at a time in a repository, and the page reads the repository again after each.

git runs as the user, with the SSH agent and the credential helper already set up.
chade holds no credential, and a command that would ask for a password fails instead.

Left to the terminal, on purpose:

- A pull that meets a conflict is aborted, and the branch stays as it was.
- No force push, no reset of the working tree, and no deletion of a remote branch.
- A pushed commit is never rewritten, so Amend is off once the last commit is pushed.
- A conflict is resolved in an editor.

## IstarCI

When [IstarCI](https://github.com/devpro/istarci) runs on the machine, the interface shows what it said of the repositories it watches.

- The list has a column IstarCI, with the mark of the last run of each repository, linked to that run.
  The mark is grey when the run is of another commit than the one checked out.
- The history marks each commit IstarCI ran, and the changes of the commit link to its run.

Meaning                              | Mark
-------------------------------------|-----
Passed                               | ✓
Failed                               | ✕
Running                              | ●
Waiting to run                       | ○
Stopped                              | ⊘
Skipped, or not run, with the reason | ◌

chade reads the port and the token of IstarCI from `~/.istarci/config.yml` at each read, and keeps neither.
A browser never signed in to IstarCI asks for its token there, which `istarci ui` gives.
A run of a workflow started by hand is not the run of its commit, and shows no mark.
When IstarCI does not run, does not answer within a second, or does not watch the repository, no mark shows and nothing else changes.
A repository is the same whether named from WSL or from Windows: `/mnt/c/Users/<user>/projects/<name>` matches `C:\Users\<user>\projects\<name>`.
IstarCI runs on Linux and WSL alone, so chade on Windows without WSL shows none of it.

## Compliance

Compliance shows what `chade compliance` compares: the systems and the repositories of the machine with the [rules](compliance.md).

The [scores](compliance.md#score) at the top are those of the whole workstation, of each system, and of all the repositories together.
They stay the same whatever is chosen under them.

View         | Content
-------------|-----------------------------------------------------------------------------------------
Rules        | Each rule, the least followed first, with the systems or the repositories that follow it
Repositories | Each repository, the lowest score first, with the rules it does not follow

Opened, a row lists what is to fix, then what is unknown, each with its files and what is wrong in them, then what is compliant.
A name opens the repository, or the page that gives the detail, such as Security.
**All systems** or one system limits both views, and the address keeps the choice.
The page compares when it first opens and at Refresh, from the last scan and the last inventory.

## Store

Store shows what the last snapshot of a machine holds, a tile for each kind of thing, and a view of each in place of the tiles.

Part  | Content
------|-----------------------------------------------------------------------------------------------------------------------------
Head  | The machine, the choice of its system, the age of its last snapshot, What changed, History, and the search
Tiles | One value and one sentence for each kind of thing the system holds, with what the last snapshot changed of it
View  | The entries of the tile chosen, a tab for each of its lists, what the last snapshot changed, what the search finds, or one file

- The page opens on the machine the server runs on, and on the system chosen last on another page.
  A store with more than one machine shows a tab for each.
- Without a store in the configuration, the page names `chade config set store <path>`, which sets one.
- The tiles are read from the snapshot:

  Tile                | Read from
  --------------------|----------------------------------------------------------------------------------------------
  Packages            | `apt-manual`, `snap`, `winget`, `npm-global`, `dotnet-tools`
  VS Code extensions  | `vscode-extensions`
  Configuration files | `files` of the configuration, each named by its path on its system, under its folder
  Services and jobs   | `systemd-services`, `systemd-user-services`, `crontab`, `scheduled-tasks`
  Git                 | `git-config`, its user named on the tile, and the folders of `repos`, each repository under its folder
  WSL distributions   | `wsl-distros`
  Puppet              | the data of [provisioning](provisioning.md), and the report of its last run
  Another inventory   | its lines, under its name

- An entry reads as people name it: a WinGet package or an extension by its name with its publisher under it, a repository under its folder with the forge and the owner of its remote.
  Settings read as keys and their whole values.
- What the last snapshot changed is said by entry: a package added, removed or updated from one version to another, a file added, removed or changed.
  The first snapshot of a machine adds everything it holds.
- A list with no entry takes no tile, and is named under the tiles.
- The search finds the entries and the files whose name or value holds its text, on every tile.
- A configuration file, a changed file, and View the file of a list open the file as the snapshot holds it.
  Escape and the link above the title go back one step, to the list, then to the tiles.
- When the repository of the store is under `repos`, History opens the last snapshot on its page, where the history of the snapshots is.
- What changed is greyed out when the last snapshot changed nothing on the system.

The page changes nothing: a snapshot is taken in a terminal, with `chade snapshot`.

## Report

Report shows what `chade report` measures, a card for each section, a size drawn as a bar against the largest of its card.
A tab shows each system measured, Windows and the distribution on WSL, with the number of its cards and of those with something to clean.
The tab chosen is the same on Report and Repositories.
A card with something to clean gives the command or the setting, and a link to its step of the [system clean-up](cleanup.md).
The page opens on the last report saved, by `chade report` or the [daily run](#daily-runs), and measures one when none is saved.
Each command has a button that copies it.
Measure measures again behind the page, which can take a minute, and Refresh reads the report that a terminal or the daily run saved since.
The page cleans nothing: the commands run in a terminal.

## Disk

Disk shows what `chade disk` measures: what takes the disk of each system, folder by folder, the largest first, with its size and its share of the folder.
A tab shows each system measured, Windows and the distribution on WSL, and the tab chosen is the same on Disk, Report and Repositories.
Above the folders, the page says what the measure could not count, the same in every folder: the folders that only root or an administrator reads,
and on Windows, that the sizes are those of the files.
A folder that lists entries opens on them, and the path at the top, a chip for each folder from the root, goes up again, as Back does.
The address holds the system and the folder shown, so a reload shows the same folder.
What is smaller than the smallest size listed counts on one line, and a folder that only root or an administrator reads is listed without a size.
The page opens on the last measure saved, by `chade disk` or the [daily run](#daily-runs), and measures one when none is saved.
Measure measures again behind the page, which takes from seconds to a few minutes,
and Refresh reads the measure that a terminal or the daily run saved since.
The page removes nothing.

## Security

Security shows the last scan `chade scan` saved, which [packages and images](scan.md) describes, with a tab for each kind of place.

Tab          | Content
-------------|-----------------------------------------------------------------------------
System       | The security updates the systems have not installed, Windows Update and apt
Runtimes     | Each Node.js of the machine, as [packages and images](scan.md#runtimes) says
Repositories | The folders installed in a repository, `node_modules`, `.terraform`, `.venv`, and `obj/project.assets.json` of a restored .NET project
Installed    | What is installed for the user, global packages, each Node.js of nvm, tools, and the .NET runtimes
Caches       | The npx, NuGet and Terraform caches
Images       | The container images
Accepted     | What the [organization](organization.md#exceptions) accepts until a day, with its reason, shown when there is any
Scanners     | The scanners of each system with their versions, and the parts skipped, why

A malicious package shows above the tabs, whatever the tab, with the place it lies in.
A place shows its notes, such as a system past its end of life, and the count of its findings at each level, the most severe places first.
Opened, it lists each version of a package once, with the version that fixes all its advisories, and each advisory with a link to OSV.
A scanner is named beside an advisory only when another one that read the place missed it.

A place nothing uses is marked unused, with its size.
Opened, it says why and gives the command that removes it, with a button that copies it, which ends every finding in it at once.

Filter      | Effect
------------|-----------------------------------------------------------------------------------------------------------------
System      | The places of one system, shown when the machine has several
Level       | The first level chosen shows it alone, the next ones add to it, and the last one taken away shows them all again
Unused      | Only the places nothing uses, a critical package nothing uses showing with the command that removes it
Text filter | The places whose name, package or advisory holds the text, and in them only the packages it names

The [report](#report) gives the largest places nothing uses, vulnerable or not.

Scan runs a new scan behind the page, which takes minutes and first waits while the [machine is busy](scan.md#busy-machine), and Refresh reads the one a terminal saved since.
The page removes nothing: the commands run in a terminal.

## Updates

Updates shows what has a newer version in the last [inventory](inventory.md), for one system at a time.

Tab      | Content
---------|-------------------------------------------------------------------------------------
Packages | The packages of npm and NuGet, and the providers of Terraform
Images   | The container images with a newer tag, or with a new image under the same tag
Tools    | The tools of the machine, and the number of packages that apt can upgrade
Unknown  | The packages and images whose newest version is unknown and why, when there are some

An update that fixes a known vulnerability comes first, then patch, minor and major versions.
A chip keeps one size of change, or the updates that fix a vulnerability.
Opened, an update lists each file that uses it, with the version in use and the command or the text that updates it.
Tools shows the tools with a newer version, and Also up to date adds the others.
Above them, it warns of each [package on hold](inventory.md#packages-on-hold) with the command that removes the hold,
and lists the tools that have [several copies](inventory.md#copies) with the command that removes each copy, as `chade inventory` does.
With [Puppet](provisioning.md), Tools also shows the last run, and a button that writes the newer versions of the tools of Puppet into the data of the store, as `chade provision` does, then the lines that update them,
and the line that installs a newer release of the module.
The address holds the tab, the system and the chip chosen.
Check asks the registries again behind the page, and Refresh reads the inventory that a terminal saved since.
The page updates no tool and no package.

## Inventory

Inventory lists the technologies of the repositories, in alphabetical order, with the number of repositories that have each one.
A link opens the list of the repositories, with only those that have the technology.

## Logs

Logs shows what the scan, the inventory, the report and the measure of the disk do, from a terminal and from the server, the newest line first.
A scan gives each image with its position, its size and the time of each scanner, so a long scan shows where it is.
A chip keeps one job, and the page reads the new lines every 3 seconds while it is looked at.
The log is `activity.log`, beside the configuration, which keeps about the last 2,000 lines once it reaches 1 MB.

## Daily runs

While the server runs, it scans the disk, makes the inventory, measures the report and the disk once a day, so the pages open on what the day found.
It looks every hour, the first time a minute after it starts, and runs each one whose last run is a day old,
and catches up a day the server was stopped at its next start.
The check of the [alerts](#alerts) runs every hour, and reads the updates of the systems every 6 hours, as the advisories of Microsoft are large.
The daily scan waits while the [machine is busy](scan.md#busy-machine), an hour at most, and the inventory, the report and the disk come after it.
A run asked from a page while the daily one goes is that same run.
The steps of each run show on [Logs](#logs), and its start and its end go to `daemon.log`, beside the configuration.
`chade config set daily false` stops them, from the next start of the server, as [configuration](configuration.md) says.

## Docs

Docs shows the [user guide](../README.md), the [installation](installation.md), this page, the [configuration](configuration.md), the [system clean-up](cleanup.md), the [inventory](inventory.md),
the [compliance](compliance.md)
and the [contributor guide](../CONTRIBUTING.md).
The pages are bundled with the interface, so they match the version installed and read without a network.
Each block of code has a button that copies it.
An image is not shown, as the interface loads nothing from another site.

## Access

- The server listens on `127.0.0.1` only, so no other machine reaches it.
- Every start of the server makes a new token, and the data is served to that token alone.
- The token is kept in `daemon.json`, a file of the user alone, for the next `chade ui` to sign in.
- `chade ui` prints the address that signs in, with the token after the `#`, a part a browser sends to no server.
  The page keeps the token for the tab, and takes it out of the address bar and of the history.
- A request named after another host, or sent by another site, is refused, so another web page can neither read the interface nor act through it.
- An action is a JSON request with the token, which a form of another site cannot send.
- A read of changes names a file among those git lists for the commit or the working tree.
- An action names a repository among those under `repos`, a branch among those git lists, and a file among the changes git lists, so it reaches nothing else of the machine.
- A read of the store names a machine among its folders, a snapshot among its commits, and a file among those of that snapshot, so it reaches nothing else.
- IstarCI is asked on `127.0.0.1` alone, and its token stays in the server, never sent to the page.
- A page opened without the token, or after a restart of the server, says so, and the next `chade ui` signs in again.
