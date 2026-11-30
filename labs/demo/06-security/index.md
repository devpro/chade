# Security and updates

## Scan

1. Read the packages on the disk for known vulnerabilities and malicious packages, without changing anything:

   <!-- verify: requires=network timeout=300 expect="~/repos/api/node_modules" -->

   ```bash exec
   chade scan --packages
   ```

   > [!NOTE]
   > The scan reads what an install left, `node_modules` of `api`, the global packages of npm and the binaries of `/usr/local/bin`, never the code of a repository.
   > A Go binary such as gitleaks holds the modules and the Go version it was built with, so a recent release can still carry known vulnerabilities.
   > Each scanner installed reads each place, osv-scanner here, trivy and grype when they are on the machine.

2. [The **Security** page](:action:ui.security) shows the same, a tab for each kind of place, the most severe place first: `api` under **Repositories**, `/usr/local/bin` under **Installed**.
   Opened, a place lists each package with the version that fixes all its advisories, and each advisory with a link to OSV.

## Updates

1. List the tools and the dependencies of the repositories that have a newer version, without changing anything:

   <!-- verify: requires=network timeout=180 expect="express 4.17.1 -> " -->

   ```bash exec
   chade inventory
   ```

2. [The **Updates** page](:action:ui.updates) shows Express first, since its newest version fixes known vulnerabilities, and opened, the file that uses it and the command that updates it.
   The **Tools** tab gives cowsay, one version behind.

3. [The **Inventory** page](:action:ui.inventory) lists the technologies of the repositories, Node.js for `api`.

> [!TIP]
> While the server runs, it scans the disk, makes the inventory and measures the report once a day, so the pages open on what the day found.
