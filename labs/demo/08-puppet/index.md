# Puppet

Puppet is optional.
Without it, the inventory has no part for Puppet, as in the steps before.
With Puppet and the module `devpro-workstation`, chade finds them by itself,
writes the tools and their versions into the data of the store, and gives the line that runs Puppet.
chade never runs Puppet, because chade never changes the system.

## Install Puppet

Puppet is OpenVox 8, installed as gems of Ruby in the folders of the user, without an agent and without root access.

1. Install OpenVox, and put the commands of the gems first on the `PATH`:

   <!-- verify: requires=network timeout=300 expect="8." -->

   ```bash exec
   gem install --user-install openvox -v "${OPENVOX_VERSION}" --no-document > /dev/null && \
   echo "export PATH=\"$(ruby -e 'puts Gem.bindir(Gem.user_dir)'):\$HOME/.local/bin:\$PATH\"" >> ~/.bashrc && \
   . ~/.bashrc && \
   puppet --version
   ```

2. Install the module `devpro-workstation` and the two modules it depends on, with the line of the latest release that chade gives:

   <!-- verify: requires=network timeout=300 expect="is installed" -->

   ```bash exec
   chade setup --system linux | bash
   ```

   > [!NOTE]
   > The script checks the sha256 of each module before Puppet reads it, and the signature of the module when cosign is on the `PATH`.
   > The same line updates the modules to a newer release, and `chade inventory` gives it when that release comes.
   > The module knows how to install each tool, the default version of each one, and the sha256 of each version it accepts.
   > Its README lists the profiles, the groups of tools: `base` installs task.

## Detect

1. Ask for the profile `base` on Linux, then make a new inventory:

   <!-- verify: requires=network timeout=180 expect="Puppet on linux: module" -->

   ```bash exec
   chade config add provisioning.linux.profiles base && \
   chade inventory 2> /dev/null | sed -n '/^Puppet/,/^$/p'
   ```

   > [!NOTE]
   > chade asks Puppet where it is and how it is set up: its command, the folders of its modules, its last run.
   > So a gem of the user, a package of the system and a `puppet.conf` of the user all work, on Linux and on Windows.

## Use

1. Write the profile into the data of the store, as the inventory says:

   <!-- verify: expect="puppet.yaml" -->

   ```bash exec
   chade provision
   ```

   > [!NOTE]
   > The data is `puppet.yaml` in the folder of the system in the store, and `hiera.yaml` beside it tells Puppet to read it.
   > `chade provision` gives each line on its own, so that the dry run is read before the run.

2. Run the dry run that `chade provision` gives, which changes nothing:

   <!-- verify: timeout=120 expect="task_linux_amd64.tar.gz" -->

   ```bash exec
   puppet apply --noop --color=false --hiera_config ~/system-snapshots/laptop/linux/provisioning/hiera.yaml -e 'include workstation'
   ```

3. Run Puppet, which installs task in `~/.local/bin`, after a check of its sha256:

   <!-- verify: requires=network timeout=180 expect=".local/bin/task" -->

   ```bash exec
   puppet apply --color=false --hiera_config ~/system-snapshots/laptop/linux/provisioning/hiera.yaml -e 'include workstation' > /dev/null && \
   command -v task && task --version
   ```

4. Make a new inventory: task is now managed by Puppet, at the version of the data:

   <!-- verify: requires=network timeout=180 expect="managed by Puppet" -->

   ```bash exec
   chade inventory 2> /dev/null | grep -E "^Puppet|^  task "
   ```

   > [!TIP]
   > When a newer version is in the module, `chade provision` writes it into the data, and the same two lines install it.
   > A version that is released but not in the module stays out of the data, because Puppet refuses a version without its sha256.

5. Take a snapshot, which keeps the data of Puppet in the store:

   <!-- verify: timeout=120 expect="provisioning/puppet.yaml" -->

   ```bash exec
   chade snapshot > /dev/null && \
   git -C ~/system-snapshots show --stat --format="%s%n" -- '*provisioning*'
   ```
