# Provisioning

This is a design, not a feature yet.
chade does not install or upgrade tools.
An engine of configuration management does it, Puppet first, Ansible later.
chade reads what the engine does, shows it, and proposes the changes.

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

Repository                   | Content                                                                    | Written by
-----------------------------|----------------------------------------------------------------------------|--------------------
`puppet-workstation`, public | The generic code: how to install each tool, the profiles and the roles     | Reviewed commits
The store, private           | What each machine is, and what each machine must be: its role and versions | chade, and the user

The code does not know the machines.
The store already has one folder for each machine, so the choice of the machine goes into this folder.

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

A machine has one role.

## Without root access

Puppet runs as the user, and installs the tools in the home of the user, in `~/.local/bin`.
A profile uses apt, winget or Chocolatey only for a tool that has no other installation, and this tool then needs root, or an administrator.

The machine needs no Puppet agent.
`task install` of `puppet-workstation` installs OpenVox and its tools from `Gemfile.lock`, and the modules of the Forge from `modules.lock.yaml`, after a check of the SHA256 of each gem and each module.
Only the installation of Ruby needs root, one time, see `docs/tools.md` of `puppet-workstation`.

WSL and Windows are two nodes, as chade already names them two systems.

## The choice of each machine

The folder of the machine in the store has one more file, `puppet.yaml`:

```yaml
workstation::role: workstation::role::base
workstation::versions:
  trivy: 0.76.2
```

- `workstation::role` gives the role of this machine.
- `workstation::versions` replaces a default version of the module, for this machine only.
- The git history of the store gives each change of the role or of a version.
- The public repository holds no name of a machine, no path and no secret.

Puppet does not need a git repository, only files on the disk.
`task noop` and `task apply` run Puppet from the clone of `puppet-workstation`,
and read `puppet.yaml` from the first level of a Hiera configuration that chade writes:

```bash
task --dir <clone> noop HIERA_CONFIG=<store>/<machine>/hiera.yaml
```

The Hiera configuration gives `datadir: .`, so that `puppet.yaml` is next to it.
`docs/usage.md` of `puppet-workstation` gives the tasks.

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

- The inventory has a new source, Puppet.
  chade reads the last report of Puppet, in the state folder of the user, `~/.puppetlabs/opt/puppet/cache/state`.
  A tool then shows "managed by Puppet", its desired version and its drift.
- A tool of the source Direct, without Puppet, is a candidate for a profile.
- When the inventory finds a newer version of a managed tool, the web interface proposes the change of the version.
  It writes the line in `puppet.yaml` of the machine, in the store.
  This is a new action of `packages/daemon/src/actions.ts`, with the same checks as the others.
- The snapshot saves the summary of the last run: date, status, changed and failed resources, and the commit of the module.
- The snapshot saves the facts, without the network addresses and the keys.
- A file that Puppet manages is marked as managed in the store.
  A difference on this file is then a drift, not a change of the user.

chade does not run `puppet apply`, because chade never changes the system.
The web interface gives the command, with `task noop` first, then `task apply`.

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
2. Done: `signed_release` installs cosign and trivy, on Linux and on the Windows of the CI.
   The user writes the hash for IstarCI from the fact.
3. Add the other tools of the source Direct.
   The tools of apt and winget come later, as they already have a path to upgrade.
4. Read the last run of Puppet in the inventory and in the store.
5. Add the action that proposes a new version.
