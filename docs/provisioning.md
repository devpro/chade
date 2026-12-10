# Provisioning

chade finds the tools that have a newer version.
With Puppet, it also gives one line that updates them: Puppet installs each tool as the user, after a check of its signature or its checksum.

Puppet is optional.
Without it, chade works as it does without this page: the inventory, the store and the web interface show nothing of Puppet.

## How it works

1. The Puppet module `devpro-workstation`, from the repository `puppet-workstation`, knows how to install each tool, the default version of each one, and the sha256 of each version it accepts.
2. The [store](configuration.md#store) holds the data of each system: its profiles, the groups of tools to install, and the versions that replace the defaults.
   Without a store, chade shows nothing of Puppet.
3. chade reads the module, the data and the last run of Puppet, and shows the tools that Puppet installs on the Updates page.
4. When a tool has a newer version, one button of the Updates page writes it into the data, in the store.
5. The user runs Puppet with the line that the page gives, and Puppet installs each version of the data.

chade never runs Puppet, because chade never changes the system.
Puppet runs as the user, without root access, and installs the tools in the folder of the module, `~/.local/bin` by default, `%USERPROFILE%\.local\bin` on Windows.
WSL and its Windows host are two systems, each with its own Puppet and its own data.

## Install

Each system needs, one time and as the user, Puppet and the module `devpro-workstation`, in `~/.puppetlabs/etc/code/modules`.
Puppet is OpenVox 8, installed as gems of Ruby in the folders of the user, without a Puppet agent and without a package of OpenVox.
[The install of puppet-workstation](https://github.com/devpro/puppet-workstation/blob/main/docs/usage.md#install) gives each step, on Linux, on Windows, and on Windows with WSL:

1. Ruby and OpenVox, with the commands of the gems of the user and `~/.local/bin` first on the `PATH`.
2. The modules, with the line of the latest release that chade gives, one for Linux and WSL, one for the Command Prompt of Windows:

   ```bash
   chade setup
   ```

   `chade setup --system <id>` gives only the line of a system, so that `chade setup --system <id> | bash` runs it on Linux.
   The script of the release installs puppet-archive, puppetlabs-stdlib and devpro-workstation, after a check of the sha256 of each one, and of the signature of the module when cosign is on the `PATH`.

WSL and its Windows host are two systems, and each needs these steps.
Then Check, on the Updates page, or `chade inventory`, shows the line of Puppet in the Tools tab.

## Detect

chade finds Puppet as the user does, and then asks Puppet itself how it is set up.
So a gem of the user, a package of the system, a run as root and a `puppet.conf` of the user all work, with no folder that chade assumes.

1. The command: the `puppet` that a new terminal of the user runs, a new interactive bash on Linux, which reads `~/.bashrc`, and the `Path` of `cmd.exe` on Windows.
   Without it, chade tries its own `PATH`, then the folders of the gems that Ruby gives, and says that the `PATH` does not have Puppet.
2. The folders: `puppet config print modulepath` and `puppet config print lastrunreport`.
3. The home of the user: the fact `user_home` of the module, which gives the folder of the tools, `workstation::bin_dir` of the module or of the data.

`chade inventory` gives what it found, under the line of Puppet:

```text
Puppet on linux: module 0.1.0, last run 2026-12-02T22:16:45.456Z, unchanged, 0 changed, 0 failed
  command: puppet, version 8.34.0
  module: /home/<user>/.puppetlabs/etc/code/modules
  last run: /home/<user>/.puppetlabs/opt/puppet/cache/state/last_run_report.yaml
```

The Updates page gives the version of Puppet on its line, and the command and the folders when the pointer is on it.
[The update](https://github.com/devpro/puppet-workstation/blob/main/docs/usage.md#update) of OpenVox takes the same step, and the update of the modules takes the same line, with the tag of the new release.
[The uninstall](https://github.com/devpro/puppet-workstation/blob/main/docs/usage.md#uninstall) of the modules is `puppet module uninstall` of each one.

## Configure

The [configuration](configuration.md) of chade gives the profiles of each system, which `chade config` adds:

```bash
chade config add provisioning.linux.profiles base security
chade config add provisioning.windows.profiles base
```

The configuration then holds:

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

A profile is a class `workstation::profile::<name>` of the module, and the README of [puppet-workstation](https://github.com/devpro/puppet-workstation) lists them.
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
   `chade provision` gives a label to each line, so that the user copies one line at a time, because a copy of the two lines runs Puppet before anyone reads the dry run.
   For Windows, the lines go into a Command Prompt, with the path of the store through `\\wsl.localhost`.
5. Check again shows the new versions, and the last run of Puppet.
6. A commit of the store keeps the change of the data, from the page of the repository of the store, or with the next `chade snapshot`.

`chade inventory` gives the same information in a terminal: the drift of each tool, the newer versions, and the two lines.
`chade provision` writes from the last inventory, as the button does, and `--system <id>` keeps one system.
It gives the two lines of each system, also when the data has nothing new, because data written before may not be applied yet.

## Update the module

Check, or `chade inventory`, asks GitHub for the latest release of puppet-workstation.
When it is newer than the module, the Tools tab, `chade inventory` and `chade provision` give the line of its install script for the system, under the line of Puppet, with a bash script on Linux and a Ruby script on Windows,
as the Command Prompt has no bash.
`chade setup` gives the two lines of the latest release at any time, also before the first install, without a configuration, and with the module that the last inventory found on each system.

chade never runs it, as for the lines of Puppet.
The new release brings the versions that the module did not know, which the inventory gives as "a newer release of the module brings it", and Check then proposes them.
The line is absent:

- for a module of a clone, in `.vendor/modules` beside `modules.lock.yaml`, because `task install` of the clone updates it
- when GitHub does not answer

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

What                    | Where
------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
The command             | The `puppet` of a new terminal of the user, else the `PATH` of chade, else the folders of the gems of Ruby
The module              | The folders of `puppet config print modulepath`
The default versions    | `data/common.yaml` of the module
The accepted versions   | `workstation::checksums` of `data/common.yaml`, for the platform of the system: `linux-amd64`, `linux-arm64` or `windows-amd64`, and `workstation::cosign::version` for cosign
The data of the system  | `provisioning/puppet.yaml` of the store
The last run            | The file of `puppet config print lastrunreport`
The folder of the tools | `workstation::bin_dir` of the data or of the module, with the fact `user_home`
The installed version   | The file of the tool, or its command, as for each tool of the [inventory](inventory.md)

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

To test the install of a release before it exists, `task build` of the clone makes the same package as a release, in `pkg`,
and [the contributing guide of puppet-workstation](https://github.com/devpro/puppet-workstation/blob/main/CONTRIBUTING.md) gives its install from the clone.

A test in a temporary home leaves the gems and the modules of the user as they are, with `HOME`, and `USERPROFILE` on Windows, set to an empty folder for the steps of [Install](#install).
chade then needs a configuration in this home, which `chade init` writes.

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
