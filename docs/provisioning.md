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

Puppet is OpenVox 8, installed as gems of Ruby in the folders of the user, without a Puppet agent and without a package of OpenVox.
The packages of OpenVox, from apt or as an MSI, install for all the users, with root access or an administrator.
Each system needs, one time:

1. Ruby 3.2 or later, with the tools that build the native extensions of the gems fiddle and racc.
2. The gem `openvox` 8, in the gems of the user.
3. The module `devpro-workstation` and the modules that it needs, in the modules of the user, `~/.puppetlabs/etc/code/modules`.
4. The commands of the gems of the user and `~/.local/bin` first on the `PATH`, so that `puppet` runs, and the tools of Puppet run before the copies of apt or winget.

The module is not on the Forge, and the latest release of [puppet-workstation](https://github.com/devpro/puppet-workstation/releases) gives its package.
`puppet module install` takes the modules that it needs, puppet-archive and puppetlabs-stdlib, from the Forge.

### Linux

Ubuntu has no Ruby, and this step is the only one with root access:

```bash
sudo apt install ruby ruby-dev libffi-dev g++ make
```

Then as the user:

```bash
gem install --user-install openvox -v '~> 8.0'
bin="$(ruby -e 'puts Gem.bindir(Gem.user_dir)')"
echo "export PATH=\"$bin:\$HOME/.local/bin:\$PATH\"" >> ~/.profile
. ~/.profile
version=$(curl -fsSL https://api.github.com/repos/devpro/puppet-workstation/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')
curl -fsSLO "https://github.com/devpro/puppet-workstation/releases/download/v${version}/devpro-workstation-${version}.tar.gz"
puppet module install "devpro-workstation-${version}.tar.gz"
```

### Windows

Each step is in the Command Prompt.
RubyInstaller installs Ruby for the user only, without an administrator, and adds its `bin` folder to the `Path` of the user:

```bat
winget install --id RubyInstallerTeam.RubyWithDevKit.3.2 --scope user
```

Then in a new Command Prompt, so that the `Path` has Ruby:

```bat
ridk exec bash -lc "pacman -S --needed --noconfirm mingw-w64-ucrt-x86_64-libffi"
gem install openvox -v "~> 8.0"
gem install ffi -v "~> 1.17"
gem install minitar -v "~> 0.9"
```

- gem installs into the folder of Ruby, which belongs to the user, and puts `puppet.bat` in its `bin` folder, which is on the `Path`.
  `--user-install` is for a Ruby of the system, as on Linux, and on Windows it puts the commands in a folder that is not on the `Path`.
- libffi is an MSYS2 package of the Ruby DevKit, which builds fiddle, and the first run of `ridk` also sets up MSYS2, so it takes longer.
- OpenVox loads ffi on Windows, but its gem for Windows does not depend on it.
- `puppet module install` extracts a module with minitar on Windows, as it does not use `tar` there.

`%USERPROFILE%\.local\bin` must come first on the `Path` of the user, so that the tools of Puppet run before the copies of winget.
The window of the environment variables of the account, which `rundll32 sysdm.cpl,EditEnvironmentVariables` opens, adds it to `Path` and moves it up to the first place.

Then the module, from the latest release:

```bat
for /f %t in ('curl -fsSLo NUL -w "%{url_effective}" https://github.com/devpro/puppet-workstation/releases/latest') do set tag=%~nxt
set version=%tag:~1%
curl -fsSLO https://github.com/devpro/puppet-workstation/releases/download/%tag%/devpro-workstation-%version%.tar.gz
puppet module install devpro-workstation-%version%.tar.gz
```

The first line reads the tag of the latest release, `v<version>`, from the address that GitHub gives for `releases/latest`.

### Windows with WSL

WSL and Windows each need the steps above: the steps of Linux in WSL, the steps of Windows on Windows.
Each has its own Ruby, its own gems and its own modules.

### Check

On each system, in a new terminal:

```bash
puppet --version
puppet module list
```

The version is 8, and the list has `devpro-workstation`, in `~/.puppetlabs/etc/code/modules`.
Then Check, on the Updates page, or `chade inventory`, shows the line of Puppet in the Tools tab.

### Update

- OpenVox: the same `gem install` takes the newest version 8.
- The module: `puppet module uninstall devpro-workstation`, then the lines of the module above again, which take the latest release.

`docs/usage.md` of [puppet-workstation](https://github.com/devpro/puppet-workstation/blob/main/docs/usage.md), in From a release, gives the check of the signature of the package with cosign, before its install.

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
   cosign takes only the version of the module, `workstation::cosign::version`, as the module pins it with its own sha256.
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

## IstarCI

[IstarCI](https://github.com/devpro/istarci) refuses a tool whose binary differs from the `sha256` that its configuration pins.
A sha256 taken from the disk trusts whatever is there, so chade compares each pin with the sha256 that the module has from the official release, `workstation::binary_checksums` and `workstation::checksums`.

When `~/.istarci/config.yml` exists, `%USERPROFILE%\.istarci\config.yml` on Windows, Check, or `chade inventory`, reads each `binary` with its `sha256`, and gives:

- A warning when IstarCI refuses the binary: its path is not absolute, `~` included, the file is missing, or it differs from the pin.
  When the file is a version that the module knows, the warning gives the sha256 of the module to pin.
- A warning when the file matches no version that the module knows: its sha256 must not be pinned.
- A tip when IstarCI runs a copy that Puppet does not manage, and Puppet checks its own copy on each run.

chade never writes the configuration of IstarCI.
`puppet facts show workstation_sha256` gives the same sha256, from the module, for each tool that IstarCI pins.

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
- Puppet reads `puppet.yaml` only through `hiera.yaml`, and ignores a missing `--hiera_config` without a warning.
  For a `puppet.yaml` without `hiera.yaml`, the Updates page and `chade inventory` say that Puppet does not read the data, and the button or `chade provision` writes `hiera.yaml`.
- The git history of the store gives each change of a profile or of a version.
- On Windows with WSL, the lines of the Windows system name the store with its path for Windows, `\\wsl.localhost\<distribution>\...`.
- The facts hold no network address and no key.

chade reads:

What                   | Where
-----------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
The module             | The folders of `puppet config print modulepath`, or the default folders of the user without `puppet`
The default versions   | `data/common.yaml` of the module
The accepted versions  | `workstation::checksums` of `data/common.yaml`, for the platform of the system: `linux-amd64`, `linux-arm64` or `windows-amd64`, and `workstation::cosign::version` for cosign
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
A folder of WSL, `\\wsl.localhost\...`, does not work: `puppet module list` shows the module, but Puppet does not load its facts, and the run fails on a `bin_dir` of `/.local/bin`.
A copy of `.vendor/modules` of the clone of WSL in a folder of Windows works, and the copy is made again after each change.

To test the install of a release before it exists, `task build` of the clone makes the same package as a release, in `pkg`:

```bash
puppet module install <clone>/pkg/devpro-workstation-<version>.tar.gz
```

A test in a temporary home leaves the gems and the modules of the user as they are, with `HOME`, and `USERPROFILE` on Windows, set to an empty folder for the steps of [Install](#install).
chade then needs a configuration in this home, `.chade/config.yml`, with a `store` that is a git repository.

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
