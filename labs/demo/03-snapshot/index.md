# First snapshot

## A laptop with projects

1. Clone two repositories from GitHub, and start one of our own, with no remote:

   <!-- verify: requires=network timeout=120 expect="3 repositories" -->

   ```bash exec
   mkdir -p ~/repos && cd ~/repos && \
   git clone -q https://github.com/octocat/Hello-World.git && \
   git clone -q https://github.com/octocat/Spoon-Knife.git && \
   git init -q notes && cd notes && \
   echo "# Notes" > README.md && git add README.md && git commit -qm "Start the notes" && \
   echo "$(ls ~/repos | wc -l) repositories in ~/repos"
   ```

2. Start a second one, `api`, a Node.js project on an old version of Express, and install its packages:

   <!-- verify: requires=network timeout=180 expect="4 repositories" -->

   ```bash exec
   mkdir -p ~/repos/api && cd ~/repos/api && git init -q && \
   npm init -y > /dev/null && \
   npm install "express@${EXPRESS_VERSION}" --save-exact --no-fund --no-audit --no-update-notifier --loglevel=error && \
   echo "node_modules/" > .gitignore && \
   git add . && git commit -qm "Start the API" && \
   echo "$(ls ~/repos | wc -l) repositories in ~/repos"
   ```

## Configuration

1. Create the store in `~/system-snapshots`, a new git repository where each snapshot is a commit, and the configuration file:

   <!-- verify: expect="Wrote " -->

   ```bash exec
   chade init --store ~/system-snapshots --yes
   ```

   > [!NOTE]
   > `--store` names the folder of the store, which can also be a folder in a git repository that exists.
   > chade finds the configuration files of the machine and the folder of the repositories, `~/repos`, and adds them to the configuration.
   > In a terminal, `chade init` alone asks before it adds them, and `--yes` adds them without asking.

2. Keep three inventories, and add a clean-up step:

   <!-- verify: expect="Added npm-cache" -->

   ```bash exec
   chade config set linux.inventories apt-manual npm-global git-config && \
   chade config add cleanup npm-cache
   ```

3. Show the configuration:

   <!-- verify: expect="~/repos" -->

   ```bash exec
   chade config show
   ```

   > [!TIP]
   > `chade config` changes any key, as `git config` does, so the file is never edited by hand.
   > Each key is in `docs/configuration.md`, and in the Docs page of the web interface.

## Snapshot

1. Give npm a token to publish packages, as a developer does, here a random one:

   ```bash exec
   npm config set //registry.npmjs.org/:_authToken "npm_$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')"
   ```

   > [!NOTE]
   > The token lands in `~/.npmrc`, a new file, which chade is about to snapshot: we will see what becomes of it.

2. Find the new file, and add it to the configuration:

   <!-- verify: expect=".npmrc" -->

   ```bash exec
   chade discover --add
   ```

3. Take the first snapshot:

   <!-- verify: timeout=120 expect="Committed" -->

   ```bash exec
   chade snapshot
   ```

4. See what the commit holds, one folder for the machine and one for its system:

   <!-- verify: expect="laptop/linux/" -->

   ```bash exec
   git -C ~/system-snapshots show --stat --format="%s%n"
   ```

5. Look for the npm token in the store:

   <!-- verify: expect="_authToken=xxx" -->

   ```bash exec
   grep -r "_authToken" ~/system-snapshots/laptop
   ```

   > [!IMPORTANT]
   > The token is masked before it is written, and gitleaks scans the snapshot before it is committed.
   > The store can be pushed to a private remote with `chade snapshot --push`, and it never holds a credential.
