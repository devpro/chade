# Provisioning

chade finds the tools that have a newer version.
With Puppet, it also gives one line that updates them: Puppet installs each tool as the user, after a check of its signature or its checksum.

Puppet is optional.
Without it, chade works as it does without this page: the inventory, the store and the web interface show nothing of Puppet.

## How it works

1. The Puppet module `devpro-workstation`, from the repository `puppet-workstation`, knows how to install each tool, the default version of each one, and the sha256 of each version it accepts.
2. The store holds the data of each system: its profiles, the groups of tools to install, and the versions that replace the defaults.
3. chade reads the module, the data and the last run of Puppet, and shows the tools that Puppet installs on the Updates page.
4. When a tool has a newer version, one button of the Updates page writes it into the data, in the store.
5. The user runs Puppet with the line that the page gives, and Puppet installs each version of the data.

chade never runs Puppet, because chade never changes the system.
Puppet runs as the user, without root access, and installs the tools in `~/.local/bin`, `%USERPROFILE%\.local\bin` on Windows.
WSL and its Windows host are two systems, each with its own Puppet and its own data.

## Install

Puppet is OpenVox 8, from the gems of a clone of [puppet-workstation](https://github.com/devpro/puppet-workstation), without a Puppet agent and without a package of the system.
Each system needs, one time:

1. git, Ruby, Bundler and Task, the only steps with root access, or an administrator.
2. A clone of the tag of a release of `puppet-workstation`, and `task install` in it, which checks each gem and module against a sha256 of that commit, and puts them in `<clone>/.vendor`.
3. `<clone>/.vendor/bin` on the `PATH`, so that the command `puppet` runs, and `<clone>/.vendor/modules` in `basemodulepath` of `puppet.conf`, so that Puppet and chade find the module.
4. `~/.local/bin` first on the `PATH`, so that the tools of Puppet run before the copies of apt or winget.

`<version>` is the version of a release of `puppet-workstation`, and the clone can be in another folder.

### Linux

```bash
sudo apt install git unzip ruby ruby-dev libffi-dev g++ make
sudo gem install bundler -v 4.1.1
```

Task is a release of [go-task/task](https://github.com/go-task/task/releases), in `~/.local/bin`.
Ruby is 3.2 or later, and the version of Bundler is the one under `BUNDLED WITH` in `Gemfile.lock` of the clone.
`ruby-dev`, `libffi-dev`, `g++` and `make` build the native extensions of some gems.

```bash
clone="$HOME/repos/puppet-workstation"
git clone --branch v<version> https://github.com/devpro/puppet-workstation.git "$clone"
(cd "$clone" && task install)
echo "export PATH=\"$clone/.vendor/bin:\$HOME/.local/bin:\$PATH\"" >> ~/.profile
mkdir -p ~/.puppetlabs/etc/puppet
printf '[main]\nbasemodulepath = %s/.vendor/modules:$codedir/modules\n' "$clone" >> ~/.puppetlabs/etc/puppet/puppet.conf
```

The new `PATH` applies at the next login, or after `. ~/.profile`.

### Windows

In PowerShell:

```powershell
winget install --id Git.Git
winget install RubyInstallerTeam.RubyWithDevKit.3.2
winget install --id Task.Task
```

Then in a new terminal, so that the `Path` has Ruby:

```powershell
gem install bundler -v 4.1.1
ridk exec bash -lc 'pacman -S --needed --noconfirm mingw-w64-ucrt-x86_64-libffi'
```

libffi is an MSYS2 package of the Ruby DevKit, which builds fiddle, a gem that OpenVox needs.
The first run of `ridk` also sets up MSYS2 and the keys of pacman, so it takes longer.

```powershell
$clone = "$env:USERPROFILE\repos\puppet-workstation"
git clone --branch v<version> https://github.com/devpro/puppet-workstation.git $clone
Push-Location $clone; task install; Pop-Location
[Environment]::SetEnvironmentVariable('Path', "$clone\.vendor\bin;$env:USERPROFILE\.local\bin;" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')
New-Item -ItemType Directory -Force "$env:USERPROFILE\.puppetlabs\etc\puppet" | Out-Null
Add-Content "$env:USERPROFILE\.puppetlabs\etc\puppet\puppet.conf" "[main]`nbasemodulepath = $clone\.vendor\modules;`$codedir\modules"
```

The new `Path` applies in a new terminal.
In `puppet.conf` of Windows, `;` separates the folders.

### Windows with WSL

WSL and Windows each need the steps above: the steps of Linux in WSL, the steps of Windows on Windows.
The clone of Windows is a folder of Windows, not a folder of `\\wsl$`, because the gems of a clone of WSL are built for Linux.

### Check

On each system, in a new terminal:

```bash
puppet --version
puppet config print modulepath
```

The version is 8, and one folder of the module path has the folder `workstation`.
Then Check, on the Updates page, or `chade inventory`, shows the line of Puppet in the Tools tab.

An update of the module is `git fetch --tags` and `git checkout v<version>` in the clone, then `task install` again.
`docs/usage.md` of [puppet-workstation](https://github.com/devpro/puppet-workstation/blob/main/docs/usage.md) gives more details on each step.

## Configure

The [configuration](configuration.md) of chade gives the profiles of each system:

```yaml
provisioning:
  linux:
    profiles: [base, security]
  windows:
    profiles: [base]
```

Key                             | Content
--------------------------------|---------------------------------------------------------------------------------------------
`provisioning.linux.profiles`   | The profiles of the Linux or WSL system, names of lower-case letters, digits and underscores
`provisioning.windows.profiles` | The profiles of the Windows system

A profile is a class `workstation::profile::<name>` of the module, and `docs/usage.md` of `puppet-workstation` lists them.
Without `provisioning`, chade writes no profile, and the module applies its role, `workstation::role::base`.
The module always adds the profile `base`, because the other profiles install into its folders, and it refuses an unknown profile.

## Use

1. On the Updates page, Check makes a new inventory, or `chade inventory` in a terminal.
2. The Tools tab shows a line for Puppet: the version of the module, and the date and the status of the last run.
   A tool that Puppet installs has the source Puppet.
   A copy of another source, apt for instance, stays in the list, and the page marks the copy that does not run.
3. When a tool of Puppet has a newer version, or the data does not give the profiles of the configuration, the button Write writes them into the data, as `chade provision` does in a terminal.
   For a pinned tool, the newer version is the newest one in `workstation::checksums` of the module, as Puppet refuses another one before any download.
   trivy and cosign take the newest release, as their signature is checked at install time.
4. The page, or `chade provision`, then gives two lines, which the user copies into a terminal:

   ```bash
   puppet apply --noop --hiera_config <store>/<machine>/<system>/provisioning/hiera.yaml -e 'include workstation'
   puppet apply --hiera_config <store>/<machine>/<system>/provisioning/hiera.yaml -e 'include workstation'
   ```

   The first line shows what Puppet would change, and the second does it.
5. Check again shows the new versions, and the last run of Puppet.
6. A commit of the store keeps the change of the data, from the page of the repository of the store, or with the next `chade snapshot`.

`chade inventory` gives the same information in a terminal: the drift of each tool, the newer versions, and the two lines.
`chade provision` writes from the last inventory, as the button does, and `--system <id>` keeps one system.

## Files

The folder of each system in the store has a folder `provisioning`, which `chade snapshot` keeps as it is:

```text
<store>/<machine>/<system>/
  provisioning/
    hiera.yaml                written by chade, it tells Puppet to read puppet.yaml
    puppet.yaml               the profiles and the versions of the system
  inventories/
    puppet-last-run.json      the last run: date, status, changed and failed resources
    puppet-facts.json         the facts of the module: user_home and workstation_sha256
```

```yaml
# puppet.yaml
workstation::profiles: [base, security]
workstation::versions:
  trivy: "0.76.2"
```

- `workstation::versions` gives only the versions that differ from the module, and the other versions stay those of the module.
- chade keeps the comments and the other keys of `puppet.yaml`, which the user can also write by hand.
- The git history of the store gives each change of a profile or of a version.
- On Windows with WSL, the lines of the Windows system name the store with its path for Windows, `\\wsl.localhost\<distribution>\...`.
- The facts hold no network address and no key.

chade reads:

What                   | Where
-----------------------|--------------------------------------------------------------------------------------------------------------------------------
The module             | The folders of `puppet config print modulepath`, or the default folders of the user without `puppet`
The default versions   | `data/common.yaml` of the module
The accepted versions  | `workstation::checksums` of `data/common.yaml`, for the platform of the system: `linux-amd64`, `linux-arm64` or `windows-amd64`
The data of the system | `provisioning/puppet.yaml` of the store
The last run           | `~/.puppetlabs/opt/puppet/cache/state/last_run_report.yaml`, in `%USERPROFILE%` on Windows
The installed version  | The file of the tool, or its command, as for each tool of the [inventory](inventory.md)

The report of Puppet does not give the installed versions, as Puppet 8 leaves the unchanged resources out of the report.

## Develop the module

The module path of Puppet can lead to a clone of `puppet-workstation`, so that Puppet and chade use the local code.
`task install` of the clone puts the module and its dependencies in `.vendor/modules`, and `task noop` and `task apply` build the module again after each change.
`~/.puppetlabs/etc/puppet/puppet.conf` then gives this folder first:

```ini
[main]
basemodulepath = /home/<user>/repos/puppet-workstation/.vendor/modules:$codedir/modules
```

On Windows, the file is `%USERPROFILE%\.puppetlabs\etc\puppet\puppet.conf`, the clone is a folder of Windows, and `;` separates the folders.

## Ansible later

The model of chade does not depend on Puppet:

Concept          | Puppet                                     | Ansible
-----------------|--------------------------------------------|------------------------------------------------------------------
Desired versions | Hiera, YAML                                | `host_vars`, YAML
Dry run          | `puppet apply --noop`                      | `ansible-playbook --check --diff`
Last run         | The report in the state folder of the user | Nothing by default: a JSON callback must write it to a known path
Facts            | `puppet facts show`                        | `ansible -m setup`
Windows          | Ruby and the gems run on Windows           | Runs from Linux or WSL, and connects to Windows with SSH or WinRM

The code of each engine stays in one module of chade, behind these concepts, and Ansible is then one more module.
