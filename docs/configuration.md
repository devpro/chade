# Configuration

`~/.chade/config.yml`, or the file `CHADE_CONFIG` or `--config` names.

## Create it

```bash
chade init --store ~/system-snapshots
```

`chade init` writes the configuration, with every inventory of each system of the machine.
It lists the configuration files and the folders of git repositories that it finds, and asks to add them.

Option           | Effect
-----------------|-----------------------------------------------------------------------------------------------------------
`--store <path>` | Creates the [store](#store) in this folder, a new git repository or a folder in one that exists, optional
`--yes`          | Adds what it finds without asking, for a script
`--force`        | Writes a new configuration over the one that exists

Without a terminal and without `--yes`, it adds nothing, and `chade discover --add` adds what it finds later.

## Change it

`chade config` changes the configuration, as `git config` does, so the file is never edited by hand:

Command                                | Effect
---------------------------------------|-------------------------------------------------------------------------------
`chade config show`                    | Prints the path and the content of the configuration
`chade config get <key>`               | Prints the value of a key, one line for each value of a list
`chade config set <key> <value>`       | Gives a value to a key
`chade config set <key> [<value>...]`  | Replaces a whole list, and empties it without a value
`chade config add <key> <value>...`    | Adds values to a list, and keeps a value that is already there
`chade config remove <key> <value>...` | Removes values from a list, a custom entry by its name
`chade config unset <key>`             | Removes a key, or a whole section such as `windows`, to go back to the default
`chade discover --add`                 | Adds the configuration files and the folders of git repositories found

A key is a path in the file, `linux.repos` or `scan.unusedDays` for instance.
A custom inventory takes its command with `--command`, and a tool of `inventory.tools` its repository with `--github`.
Each change is checked as every command checks the file, and a change that chade refuses leaves the file as it was.

```bash
chade config add linux.repos ~/repos ~/work
chade config add linux.files /etc/wsl.conf ~/.bashrc
chade config add windows.files '%USERPROFILE%\.wslconfig'
chade config set linux.inventories apt-manual npm-global git-config
chade config add linux.inventories pip --command "pip list --user"
chade config add inventory.tools mytool --github owner/mytool
chade config add provisioning.linux.profiles base security
chade config set store ~/notes/machines
chade config set daily false
chade config unset windows
```

A Linux path is written from the home with `~`, and a relative path is read from the current folder.
A Windows path is written between single quotes in the shell, so that it keeps its backslashes.
`chade config set store` creates the store as `chade init --store` does, and `chade config unset store` removes it from the configuration, without changing its folder.

## Schema

The first line of the file names its [JSON Schema](../packages/cli/schema/config.schema.json), which the package also holds:

```yaml
# yaml-language-server: $schema=https://cdn.jsdelivr.net/npm/@devprofr/chade/schema/config.schema.json
```

An editor with the YAML language server, such as VS Code with the YAML extension of Red Hat, then completes and checks the keys.
[yamlctl](https://github.com/devpro/yamlctl) checks the file against it from the command line:

```bash
npx yamlctl -C ~/.chade check
```

## Example

```yaml
store: ~/system-snapshots
linux:
  files:
    - /etc/wsl.conf
    - /etc/docker/daemon.json
    - /etc/apt/sources.list.d
    - ~/.istarci/config.yml
  inventories:
    - apt-manual
    - vscode-extensions
    - systemd-services
    - name: pip
      command: pip list --user
  repos:
    - ~/repos
windows:
  files:
    - '%USERPROFILE%\.wslconfig'
    - '%APPDATA%\Code\User\settings.json'
  inventories: [winget, vscode-extensions, wsl-distros, scheduled-tasks]
  repos:
    - '%USERPROFILE%\projects'
redact:
  - ^license$
scan:
  unusedDays: 60
provisioning:
  linux:
    profiles: [base, security]
```

## Keys

Key                | Content
-------------------|------------------------------------------------------------------------------------------------------------------------------------
`store`            | Folder the snapshots are written to, the root of a git repository or a subfolder of one, optional
`machine`          | Name of the machine folder, detected when absent
`linux`, `windows` | One section per system, a system without its section is not captured
`files`            | Absolute paths of files, a folder stands for every file under it
`inventories`      | Built-in inventory names, or a custom one with a `name` and a `command`
`repos`            | Folders scanned for git repositories, three levels deep, into the `git-repos` inventory and the web interface
`redact`           | Regular expressions of key names whose values are masked, on top of the defaults
`cleanup`          | Read and ignored, from the configuration of an earlier `chade init`, and removed with `chade config unset cleanup`
`scan`             | `unusedDays` and `skip` of `chade scan`, as [packages and images](scan.md) says
`inventory`        | `skip` and `tools` of `chade inventory`, as [inventory](inventory.md) says
`compliance`       | `images`, `baseImages` and `skip` of `chade compliance`, as [compliance](compliance.md#images) says
`daily`            | `false` stops the hourly check of the alerts, and the daily scan, inventory and report of the [web interface](web-interface.md#daily-runs) server, which run by default
`provisioning`     | `linux` and `windows`, each with the `profiles` that the Updates page writes into the data of [Puppet](provisioning.md), optional
`incidents`        | Periods during which the releases of a publisher are not safe, see [incidents](#incidents), optional
`organization`     | `url` and `tokenFile` of the API of an [organization](organization.md), optional

A Linux path starts with `/` or `~`.
A Windows path starts with a drive letter or a variable such as `%USERPROFILE%`, and is written between single quotes, where YAML keeps backslashes as they are.

## Incidents

`chade scan` finds what was built or installed during an incident of its publisher, as [packages and images](scan.md#incidents) says.

```yaml
incidents:
  - id: HCSEC-2026-64
    publishers: [hashicorp]
    from: 2026-12-04
    reference: https://discuss.hashicorp.com/t/hcsec-2026-64-security-update-regarding-hashicorp-ci-systems/78844
```

Key          | Option        | Content
-------------|---------------|------------------------------------------------------------------------------------------
`id`         |               | Name of the incident, unique
`publishers` | `--publisher` | Owners, `hashicorp`, or projects, `hashicorp/aws`, with or without the host, one or more
`from`       | `--from`      | First day, `YYYY-MM-DD`, in UTC
`to`         | `--to`        | Last day, included, absent while the incident is open
`reference`  | `--reference` | Web page that describes the incident, optional

`chade config remove incidents <id>` removes an incident, and adding it again gives it other days.

## Store

The store is a dedicated repository, or a subfolder of a repository that holds other things, such as personal notes.
It holds system details, so a remote, if any, stays private.

The store is optional.
Only `chade snapshot`, `chade diff` and `chade provision` need it, and without it they name the command that sets it.
The other commands and the web interface work without a store, and the Store page names the command that sets it.

The store has one folder per machine, and in it one folder per system: `windows` for the Windows host, the name of the distribution on WSL, `linux` on Linux.
A file keeps its absolute path under `files/`, an inventory is a file of `inventories/`.

A snapshot is one commit, named after the machine, its systems and the local date and time: `DESKTOP-9AMBHO5: snapshot of windows, wsl-ubuntu, 2026-11-10 17:45`.
Each snapshot rewrites the folder of the system, so a file removed from the configuration, or from the system, disappears from the next commit.
Only the folder of the current machine is committed, so several machines share one store, and anything else of the repository, staged or not, stays out of the commit.

## Inventories

Name                    | System  | Source                                             | Content
------------------------|---------|----------------------------------------------------|-------------------------------------------------------------
`apt-manual`            | Linux   | `apt-mark showmanual`                              | Packages installed on purpose, not their dependencies
`snap`                  | Linux   | `snap list`                                        | Snaps and their versions
`vscode-extensions`     | Linux   | `code --list-extensions --show-versions`           | Extensions of VS Code, those of the WSL server on WSL
`npm-global`            | Linux   | `npm ls --global --depth=0`                        | Global npm packages
`dotnet-tools`          | Linux   | `dotnet tool list --global`                        | Global .NET tools
`git-config`            | Linux   | `git config --global --list`                       | Global git settings
`crontab`               | Linux   | `crontab -l`                                       | Scheduled jobs of the user
`systemd-services`      | Linux   | `systemctl list-unit-files --state=enabled`        | Enabled system services and timers
`systemd-user-services` | Linux   | `systemctl --user list-unit-files --state=enabled` | Enabled user services and timers
`winget`                | Windows | `winget export`                                    | Installed applications, as a file `winget import` reads back
`vscode-extensions`     | Windows | `code --list-extensions --show-versions`           | Extensions of VS Code on Windows
`wsl-distros`           | Windows | `wsl.exe --list --quiet`                           | WSL distributions
`git-config`            | Windows | `git config --global --list`                       | Global git settings
`scheduled-tasks`       | Windows | `schtasks /query`                                  | Scheduled task names, those under `\Microsoft\` and `\SoftLanding\` left out
`git-repos`             | Both    | `git remote -v` in each repository under `repos`   | Repository paths and remotes

An inventory whose tool is not installed is skipped, and the run says so.
A custom inventory runs its command with `sh -c` on Linux and `cmd.exe /c` on Windows, and saves the output to `inventories/<name>.txt`.

## Secrets

A snapshot is meant for a git repository, so chade masks secrets before writing them.

- Values of keys named like a secret are replaced by `xxx`: `token`, `password`, `passwd`, `secret`, `apikey`, `api_key`, `credential`, `private_key`, `auth`, `*-key-data`, and the `redact` entries.
- Credentials in URLs keep the user and lose the password: `https://user:xxx@host`.
- gitleaks scans the staged snapshot before the commit, and a finding stops it, with nothing committed.
- `--no-secret-scan` commits without the scan, and a missing gitleaks gives a warning.
