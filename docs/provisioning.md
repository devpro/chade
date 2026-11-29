# Provisioning

chade does not install or upgrade tools.
An engine of configuration management does it, Puppet first, Ansible later.
chade reads what the engine does, shows it, and writes the versions and the profiles of each machine into the store.
The user runs the engine, with one line for all the updates.

The engine is optional, a help to automate a workstation.
A user of chade does not need it.
Without an engine, chade works as it does now: the inventory, the store and the web interface show nothing of the engine, and propose nothing of it.

## Why

The inventory finds the tools that have a newer version.
For a tool that no package manager owns, the upgrade is a manual procedure.
For trivy, this procedure has 5 steps: install cosign, download the package and its signature, check the signature, block the copy of Microsoft, and record the hash for IstarCI.
A manual procedure is slow, and a missed step is a security issue.
Puppet does the steps in order, stops at the first failure, and does them again the same way at each release.

## Two repositories

Repository                   | Content                                                                | Written by
-----------------------------|------------------------------------------------------------------------|--------------------
`puppet-workstation`, public | The generic code: how to install each tool, the profiles and the roles | Reviewed commits
The store, private           | What each machine must be: its profiles and the versions of its tools  | chade, and the user

The code does not know the machines.
The store already has one folder for each system of each machine, so the data of the machine goes into this folder.

## The code

`puppet-workstation` is a Puppet module, `devpro-workstation`, for OpenVox 8.
The name follows the convention of Vox Pupuli, `puppet-<module>`.
An Ansible version is then `ansible-workstation`, a collection `devpro.workstation`.

The module follows the pattern of roles and profiles:

Level   | Example                       | Content
--------|-------------------------------|-------------------------------------------------------------
Class   | `workstation`                 | Includes the role that Hiera gives in `workstation::role`
Role    | `workstation::role::base`     | The type of machine: it includes profiles, and only profiles
Profile | `workstation::profile::base`  | A group of tools, and the folder `~/.local/bin` they go into
Type    | `workstation::signed_release` | How to install a release that cosign checks
Data    | `data/common.yaml`            | The default value of each parameter, versions and checksums

A machine has one role, or the profiles that `workstation::profiles` gives.

## Without root access

Puppet runs as the user, and installs the tools in the home of the user, in `~/.local/bin`, `%USERPROFILE%\.local\bin` on Windows.
A profile uses apt, winget or Chocolatey only for a tool that has no other installation, and this tool then needs root, or an administrator.
The machine needs no Puppet agent.
WSL and Windows are two nodes, as chade already names them two systems.

## Install

Each system needs, one time:

1. Ruby, which needs root, or an administrator, see `docs/tools.md` of `puppet-workstation`.
2. OpenVox 8 for the user, so that `puppet` is on the `PATH`.
3. The module `devpro-workstation` in the module path of the user, `~/.puppetlabs/etc/code/modules`, from the package of a release of `puppet-workstation`, after a check of its sha256.

`docs/usage.md` of `puppet-workstation` gives the commands.
chade finds the module where Puppet finds it: it asks `puppet config print modulepath`, and without `puppet` on the `PATH`, it reads the default folders.

## Develop the module

The module path of Puppet can lead to a clone of `puppet-workstation`, so that Puppet and chade use the local code.
`task install` of the clone puts the module and its dependencies in `.vendor/modules`, and `task noop` and `task apply` build the module again after each change.
`~/.puppetlabs/etc/puppet/puppet.conf` then gives this folder first:

```ini
[main]
basemodulepath = /home/<user>/repos/puppet-workstation/.vendor/modules:$codedir/modules
```

On Windows, the file is `%USERPROFILE%\.puppetlabs\etc\puppet\puppet.conf`, the clone is a folder of Windows, and `;` separates the folders.

## The data of each machine

The folder of each system in the store has a folder `provisioning`, which the snapshot keeps:

```text
<store>/<machine>/<system>/provisioning/
  hiera.yaml    written by chade, one level, puppet.yaml
  puppet.yaml   the profiles and the versions of this system
```

```yaml
workstation::profiles: [base, security]
workstation::versions:
  trivy: "0.76.2"
```

- `workstation::profiles` comes from the [configuration](configuration.md) of chade, `provisioning.<system>.profiles`.
- `workstation::versions` replaces a default version of the module, for this system only.
- chade keeps the comments and the other keys of the file.
- The git history of the store gives each change of a profile or of a version.
- The public repository holds no name of a machine, no path and no secret.

Puppet reads `puppet.yaml` through `hiera.yaml`:

```bash
puppet apply --noop --hiera_config <store>/<machine>/<system>/provisioning/hiera.yaml -e 'include workstation'
puppet apply --hiera_config <store>/<machine>/<system>/provisioning/hiera.yaml -e 'include workstation'
```

On Windows with WSL, the path of the store is the one Windows gives, `\\wsl.localhost\<distribution>\...`.

## A signed release

The type `workstation::signed_release` does the procedure of trivy for each tool that publishes a signature.
The profile `workstation::profile::security` declares it, with the version of `workstation::versions` from the data:

```puppet
workstation::signed_release { 'trivy':
  version         => $trivy_version,
  url_template    => "https://github.com/aquasecurity/trivy/releases/download/v%{version}/trivy_%{version}_${trivy_platform}",
  identity_regexp => '^https://github\.com/aquasecurity/trivy/\.github/workflows/',
  oidc_issuer     => 'https://token.actions.githubusercontent.com',
  bin_dir         => $bin_dir,
  cache_dir       => $cache_dir,
}
```

Step             | Resource                                                               | Effect
-----------------|------------------------------------------------------------------------|------------------------------------------------------------------------
cosign           | `file` in `~/.local/bin`, with the sha256 in the data of the module    | The trust comes from a reviewed commit, not from GitHub at install time
Download         | `archive`, in `~/.cache/workstation/trivy/<version>`                   | The archive and its Sigstore bundle, `.sigstore.json`
Check            | `exec` of `cosign verify-blob --bundle`                                | Each next step requires it, so a failure stops the chain
Install          | `exec` of `tar` in the cache, then a `file` in `~/.local/bin`          | The version of the data
Hash for IstarCI | The fact `workstation_sha256` gives the sha256 of `~/.local/bin/trivy` | IstarCI refuses a binary that changes after the install

For now, the user writes the hash of the fact in `~/.istarci/config.yml`, with the path `~/.local/bin/trivy`, so that its owner is the user.

The copy of trivy that apt installs from Microsoft stays in `/usr/bin`, and the copy of winget stays in its folder.
`~/.local/bin` comes first on the `PATH`, and IstarCI names the path of the binary it pins, so the copy of apt is not used.
The owner of `~/.istarci/config.yml` must be one: Puppet, or the user.

An upgrade is one line in the data, then a run of Puppet.

## What chade does

- The inventory finds the module, and reads its default versions in `data/common.yaml`, then the versions of `puppet.yaml`.
  The copy of a tool in the folder of the module shows the source Puppet, and the version that the data asks for when the copy has another one.
  A copy of another source, apt for instance, stays as it is, and the page marks the copy that does not run.
- The installed version is the one the file holds, or its command prints, as for each tool of the [inventory](inventory.md).
  The report of Puppet does not give it, as Puppet 8 leaves the unchanged resources out of the report.
- The inventory reads the last run in `~/.puppetlabs/opt/puppet/cache/state/last_run_report.yaml`: the date, the status, the changed and the failed resources.
- On the Updates page, one button writes each newer version of a managed tool, and the profiles of the configuration, into `puppet.yaml`.
  The action accepts only the managed tools and the versions of the last inventory.
  The page then gives the dry run and the run, one line for all the tools.
- The snapshot saves the last run in `inventories/puppet-last-run.json`, and the facts of the module in `inventories/puppet-facts.json`: `user_home` and `workstation_sha256`, without the network addresses and the keys.

chade does not run `puppet apply`, because chade never changes the system.

## Ansible later

The model of chade does not depend on Puppet:

Concept          | Puppet                                     | Ansible
-----------------|--------------------------------------------|------------------------------------------------------------------
Desired versions | Hiera, YAML                                | `host_vars`, YAML
Dry run          | `puppet apply --noop`                      | `ansible-playbook --check --diff`
Last run         | The report in the state folder of the user | Nothing by default: a JSON callback must write it to a known path
Facts            | `facter --json`                            | `ansible -m setup`
Windows          | Ruby and the gems run on Windows           | Runs from Linux or WSL, and connects to Windows with SSH or WinRM

The code of each engine stays in one module of chade, behind these concepts.
Ansible is then one more module, and the Puppet module does not change.
The logic of a tool is written two times, a Puppet type and an Ansible role, each with the conventions of its engine.

## CI

`puppet-workstation` uses `reusable-puppet-quality.yml` of `github-workflow-parts`:
the checks of voxpupuli-test, two runs of `examples/init.pp` without root access, the second with no change, and a Trivy scan of the gems.
An acceptance job runs `spec/acceptance` with Beaker, in a container of Ubuntu 24.04, as a user without root access.
It applies the role two times, changes the version of trivy in the data of a machine and back, and checks that each failure of `signed_release` stops the chain and keeps the binaries.
Its container has no privileges and no systemd, because a privileged container with systemd resets the WSL interop.
The quality job runs a second time on `windows-2025`, with the checks and the two runs of the examples, and without the Trivy scan.
IstarCI runs the quality job and the acceptance job in the image `ghcr.io/devpro/ubuntu-ruby` of `container-images`, the acceptance job with the Docker daemon of the machine.

## Order

1. Done: `puppet-workstation` has the class `workstation`, the base role and profile, and its CI on Linux and Windows.
2. Done: `signed_release` installs cosign and trivy, on Linux and on Windows.
   The user writes the hash for IstarCI from the fact.
3. Done: chade reads the module, the data and the last run, on Linux, on Windows and on Windows from WSL, writes the data, and saves the run in the store.
4. `puppet-workstation`: the package of each release with its sha256, the install of OpenVox for the user, and the parameter `workstation::profiles`.
5. `puppet-workstation`: a profile for each tool of the source Direct, with `signed_release` or the same checks.
   The tools of apt, npm and winget come next, so that one run of Puppet updates each tool of the inventory.
