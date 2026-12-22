# Packages and images

`chade scan` reads what is installed on the disk, packages and container images, and the security updates that the systems have not installed, and changes nothing.
It reports the packages that are malicious or have a known vulnerability, the updates that fix one, and what nothing uses, with the command that removes it.

The scan reads what an install left, never the code: the lock files and manifests of a repository are the code of its commits, which IstarCI reads.
Only the disk as it is now is read, never the history of a repository.

## Scan

```bash
chade scan
```

Each system of the machine is read by its own tools, Windows and the distribution both on WSL.

Place                     | What is read                                                                                                                      | Unused when
--------------------------|-----------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------
Installed for the user    | Global npm and pnpm packages, each Node.js of nvm, pipx, dotnet tools, Go binaries, including `/usr/local/bin` and `~/.local/bin` | A Node.js of nvm on Linux is neither the default nor the one running chade
.NET runtime              | Each runtime of each dotnet folder, `~/.dotnet`, those of Microsoft and of the distribution, `/usr/lib/dotnet` for example        | Never
Installed in a repository | `node_modules`, `.terraform`, `.venv`, and `obj/project.assets.json` of a restored .NET project, under the `repos` of each system | Nothing happened in the repository for 30 days, see below
Cache                     | The npx cache, the NuGet cache, the Terraform plugin cache                                                                        | Always for npx and NuGet, which their tool fills again
Container image           | Every image Docker holds                                                                                                          | No container, running or stopped, was created from it

Every place is read by each scanner installed on its system, as each one misses what another finds, and a missing one only takes its layer away.
What several scanners report of one advisory is one finding, which names them all, as [Scanners](#scanners) says.

The output gives the malicious packages, the places with the most severe findings, the notes, such as an operating system past its end of life,
what nothing uses with its command, largest first, the scanners of each system with their versions, and the parts skipped with why.
Every finding is in `chade scan --json`, and on the Security page of the [web interface](web-interface.md).

The scan is saved to `scan.json`, beside the [configuration](configuration.md), where `chade report` and the web interface read it.
The server of the web interface runs it [once a day](web-interface.md#daily-runs).
The terminal shows each step with its time, and the [Logs](web-interface.md#logs) page shows the same.
A part left out keeps what the last scan found of it.
`chade scan` exits with 1 when a malicious package is on the disk, so a script running it does not miss one.

Option       | Effect
-------------|--------------------------------------------------------------
`--json`     | Prints the scan as JSON
`--packages` | Reads the packages only
`--images`   | Reads the container images only
`--updates`  | Reads the security updates the systems have not installed only
`--offline`  | Downloads no database, and reads those already on the machine
`--now`      | Starts at once, without waiting for a busy machine

## Busy machine

A scan first looks at the load of each system of the machine, Windows and the distribution both on WSL, and waits while one of them is busy:

- Half of its processor or more is in use when the scan looks.
- Less than 4 GB of its memory is free, or less than a quarter of it on a machine with less than 16 GB.

It looks again every minute, and starts after an hour on a machine that stays busy, so that no machine is left without a scan.
The terminal and the [Logs](web-interface.md#logs) page say why it waits, and `--now` starts it at once.
A scan of the web interface, asked from the page or daily, waits the same way.
With `--json`, only Logs says it.

Its commands then run at the lowest priority of the processor, so work that starts during the scan goes first.
`chade alerts` has the same priority and does not wait, as it is short.
The priority does not apply to the use of the disk, to the work of Docker itself, nor to the tools of Windows started from WSL.

## Scanners

Scanner     | Packages                                                                        | Images                                 | Checked with
------------|---------------------------------------------------------------------------------|----------------------------------------|-----------------
osv-scanner | Reads each place, matches against OSV, the one source of malicious packages     | Reads each image through `docker save` | 2.7.0, 2.7.1
trivy       | Reads each place, matches against the database of Aqua                          | Reads each image from Docker           | 0.76.2
grype       | Matches the packages osv-scanner and trivy read against the database of Anchore | Reads each image from Docker           | 0.104.4, 0.122.1

grype reads lock files and not what an install left, `node_modules` giving it nothing, so it is given the packages the two others read, as a CycloneDX list.
The packages chade lists itself, the NuGet cache, a restored .NET project and the .NET runtimes, go to the three of them, so grype alone still reads those.
A runtime is listed as the package the advisories of .NET name, `Microsoft.NETCore.App.Runtime.linux-x64` for example, read from its `deps.json`.
A runtime that a distribution builds, such as `ubuntu.24.04-x64`, has the same source, and is listed under the name of Microsoft, `linux-x64`.

Each scanner names an advisory its own way: a GHSA, the CVE behind it, `UBUNTU-CVE-2026-1` for the CVE of a distribution, `v1.7.30` for the version `1.7.30` of a Go module.
Two findings are one when they have the package, the version once a leading `v` or `go` is left out, and an identifier or a CVE in common.
The merged finding keeps every identifier and every scanner, the most severe level any of them gives, and the lowest version that fixes it.
A finding one scanner alone reports is no less real: it is often an advisory the others do not know yet.

A scanner that is not installed or fails is named under the scanners of its system, and the others still run.
A part is skipped only when none of the three is installed on its system, and chade still lists the images for what nothing uses, without their vulnerabilities.
docker lists the images and the containers created from them.

## Installing the scanners

Each comes from the release of its publisher, checked against the checksums of that same release, the binary owned by root.
The versions are the latest checked, and a later one is expected to work.

```bash
v=2.7.1
base="https://github.com/google/osv-scanner/releases/download/v${v}"
curl -fsSLO "${base}/osv-scanner_linux_amd64"
curl -fsSLO "${base}/osv-scanner_SHA256SUMS"
grep ' osv-scanner_linux_amd64$' osv-scanner_SHA256SUMS | sha256sum --check
sudo install -o root -g root -m 0755 osv-scanner_linux_amd64 /usr/local/bin/osv-scanner
```

```bash
v=0.76.2
base="https://github.com/aquasecurity/trivy/releases/download/v${v}"
curl -fsSLO "${base}/trivy_${v}_Linux-64bit.tar.gz"
curl -fsSLO "${base}/trivy_${v}_checksums.txt"
sha256sum --check --ignore-missing "trivy_${v}_checksums.txt"
tar -xzf "trivy_${v}_Linux-64bit.tar.gz" trivy
sudo install -o root -g root -m 0755 trivy /usr/local/bin/trivy
```

```bash
v=0.122.1
base="https://github.com/anchore/grype/releases/download/v${v}"
curl -fsSLO "${base}/grype_${v}_linux_amd64.tar.gz"
curl -fsSLO "${base}/grype_${v}_checksums.txt"
sha256sum --check --ignore-missing "grype_${v}_checksums.txt"
tar -xzf "grype_${v}_linux_amd64.tar.gz" grype
sudo install -o root -g root -m 0755 grype /usr/local/bin/grype
```

`~/.local/bin` works as well without `sudo`, for a machine where the user is not an administrator.

On Windows, winget installs the three, checking each against the hash its manifest gives:

```bat
winget install --id Google.OSVScanner --exact
winget install --id AquaSecurity.Trivy --exact
winget install --id Anchore.Grype --exact
```

A WSL started before an install does not see the new `PATH` of Windows, so chade also looks in the folder of winget, `%LOCALAPPDATA%\Microsoft\WinGet\Packages`.

`chade scan` prints the version of each scanner it found, under Scanners, which checks an install.

## Vulnerability databases

The `baseimage` plugin of osv-scanner, which sends the identifiers of the layers of an image to a server, is disabled.
The scan does not send the list of the packages: each scanner downloads its database, and matches the packages on the machine.
The [inventory](inventory.md) is different: it sends names of packages, images and tools to their registries to know the newest versions.
The same names go to the same registries when the user runs `npm outdated` or `docker pull`.
[Shared data](inventory.md#shared-data) lists what each registry receives.

Scanner     | Database                                                                          | Updated
------------|-----------------------------------------------------------------------------------|------------------------------------------------------
osv-scanner | The OSV database of each ecosystem it meets, `~/.cache/osv-scalibr`, about 1.3 GB | By each scan
trivy       | The database of Aqua, `~/.cache/trivy`, its Java database only for a jar          | Once per scan
grype       | The database of Anchore, `~/.cache/grype`                                         | Once before the images, and by grype for the packages

`--offline` reads them as they are: an ecosystem osv-scanner never downloaded makes it fail, and the others still run.
Each scan matches every image against the databases it has just updated.
The [images](#images) section says what is kept between two scans.
A database that cannot be updated, without a network for example, matches as it was, and the scan names it under Scanners.
An ecosystem without a database is a failure for the images that hold it, and never an image without a finding.

A package is malicious when OSV names it so, with an identifier starting with `MAL-` or the weakness CWE-506, so osv-scanner is the scanner not to go without.
A malicious package may have run at its install, so it is removed rather than updated, and the machine looked at.

## Images

The packages of an image do not change while its ID is the same, so the scan does not read all of it again.
The findings are never kept.

Scanner     | Between two scans                                                                  | At each scan
------------|------------------------------------------------------------------------------------|-----------------------------------------------------------
osv-scanner | The list of the packages of each image, in `image-lists`, beside the configuration | Matches the lists of all the images, one call per database
trivy       | Its own cache of the layers, in `~/.cache/trivy`                                   | Matches each image, and reads the layers it does not know
grype       | Nothing, as its list does not give the same findings for a Go binary               | Reads each image

A list is kept with the ID of the image, and the name and the version of osv-scanner, so a new version reads the image again.
A list that cannot be read makes chade read the image again, and the list of an image that Docker no longer holds is deleted.

osv-scanner reads an image in full, as one call that reads and matches, at each scan when a list would lose findings:

- It holds rpm packages of Red Hat or SUSE.
- A package of its list does not come back from the match as the image names it.
- Its list cannot be read.

Up to 4 images are read at the same time, one for each 2 GB of free memory, and one at a time when the memory is low.
trivy locks its cache, so it reads one image at a time.
With less than 8 GB of free memory, the scanners also run one after the other.
The match of the packages of Ubuntu takes more than 2 GB and some minutes, as its database holds more than 8 GB of text.

The temporary files of the scan are deleted at its end, or when it is stopped, by `Ctrl+C` for example.
Those of the images that a scan killed at once has left are deleted by a scan of a later day.

## Runtimes

No scanner matches a Node.js that nvm, an installer or another tool put on the machine, so chade does it.
`chade alerts` reads them in about a minute, every hour when the server runs, and `chade scan` with the packages.

System  | What is read
--------|-----------------------------------------------------------------------------------------------------------------------------------
Linux   | Each file `node` of the home folder, `/opt`, `/usr/local` and `/usr/bin`, and those that run
Windows | The `PATH`, `Program Files`, nvm, fnm, Volta, winget, the Playwright of NuGet, and those that run
Docker  | The images that give `NODE_VERSION` in their environment, as those built from `node` do

The version is read in the file, which is never run.
A process that still runs a Node.js replaced by an update shows as such, as it keeps the vulnerability until it starts again.
A Node.js built by a distribution is left to the updates of the distribution, which fixes it without a new version number.

Source                             | What it gives
-----------------------------------|-------------------------------------------------------------------
`raw.githubusercontent.com/nodejs` | The advisories of the project, and the end of life of each version
`api.osv.dev`                      | The urgent advisories, often days before the project lists them
`www.cisa.gov`                     | The CVEs used in attacks

Each one is downloaded whole, so no version, no path and no name of the machine is sent.
A source that does not answer keeps what it gave the last time, and is named under Scanners.
The result is saved to `alerts.json`, beside the configuration.

## Incidents

A breach of a publisher often has no CVE and no malicious package in a database, and a release signed with a stolen key looks right to every scanner.
An incident names the publisher and the days on which its releases are not safe, and the scan finds what was built or installed on these days:

```bash
chade config add incidents HCSEC-2026-64 --publisher hashicorp --from 2026-12-04 \
  --reference https://discuss.hashicorp.com/t/hcsec-2026-64-security-update-regarding-hashicorp-ci-systems/78844
chade scan
```

What                | Where                                                                                          | Name compared
--------------------|------------------------------------------------------------------------------------------------|--------------------------------------
Terraform providers | `.terraform` of the repositories, the Terraform plugin cache                                   | `registry.terraform.io/hashicorp/aws`
Go programs         | The `PATH`, `/usr/local/bin`, `~/.local/bin`, the Go folder, the packages of winget on Windows | `github.com/hashicorp/terraform`
Container images    | Docker                                                                                         | `docker.io/hashicorp/vault`

- A publisher is an owner, `hashicorp`, or one project, `hashicorp/aws`, and a host before it limits it to that host.
- The dates of a file are its creation and its last change, those of an image its build and its last pull, and one of them in the incident is enough.
- A finding is a suspicion, not a vulnerability: it has the level `high`, no fix, and the publisher says which releases are safe.
- The scan never runs a program to know its version, as it may be the malicious one, so a program that does not hold its version has none.
- No scanner is needed, and nothing is sent.
- An incident raises no [alert](web-interface.md#alerts).
- An [organization](organization.md) can give its incidents to all its machines.

[Configuration](configuration.md#incidents) gives the keys of an incident.

## Updates of the systems

The updates of a system are not packages that the scanners read, so the scan asks the system itself.

System  | What is read                                                                       | Level
--------|------------------------------------------------------------------------------------|--------------------------------------------------------------------
Windows | The security updates that Windows Update has not installed, with the CVEs they fix | The CVSS score of each CVE, or the level Microsoft gives the update
Linux   | The packages that apt upgrades from a security pocket, such as `noble-security`    | None, as apt does not give one

Windows Update decides which update applies to the machine, against Microsoft or the server of the organization, as Windows does by itself, and needs no administrator.
It names no CVE for a cumulative update of Windows or of .NET Framework.
So each month of the [security update guide](https://msrc.microsoft.com/update-guide) of Microsoft, in its CVRF form, gives the CVEs that each KB fixes.
The scan downloads the month of each missing update and the month before, about 20 MB each, at each scan, as Microsoft changes them after their release.
It keeps the CVEs of each KB in `msrc`, beside the configuration, which `--offline` reads.
Only the name of a month goes to Microsoft.

Each CVE of a missing update is a finding, so the text filter of the Security page finds an update by a CVE it fixes.
The update is installed by Windows Update, which installs the latest cumulative update, the KB itself or a later one.

chade never runs `apt update`, which needs root, so apt knows only the updates of its last lists, and a note says when they are 7 days old or more.
apt runs `apt update` itself each day with its timer, and unattended-upgrades installs most security updates on Ubuntu.

## Unused

A repository's `node_modules`, `.terraform` or `.venv` is unused when the repository has no commit, no change in its working tree,
and no install in the folder, for `scan.unusedDays` days, 30 by default.

Unused                   | Command
-------------------------|--------------------------------------------------------------------
A folder of a repository | `rm -rf <path>` on Linux, `rmdir /s /q "<path>"` on Windows
A Node.js of nvm         | `nvm uninstall <version>`
The npx cache            | `rm -rf ~/.npm/_npx`, `rmdir /s /q "%LOCALAPPDATA%\npm-cache\_npx"`
The NuGet cache          | `dotnet nuget locals global-packages --clear`
A container image        | `docker image rm <names>`, or its ID when it has none

The size of an image counts the layers it shares with others, so removing it frees up to that size.

## Configuration

```yaml
scan:
  unusedDays: 60
  skip: [images, updates]
```

Key          | Content
-------------|------------------------------------------------------------------------------------------------------------
`unusedDays` | Days without a commit, a change or an install after which a folder of a repository is unused, 30 by default
`skip`       | Parts the scan leaves out, `packages`, `images` or `updates`, which `--packages`, `--images` and `--updates` override

```bash
chade config set scan.unusedDays 60
chade config add scan.skip images
```

## Limits

- An incident finds no npm, NuGet or Python package, no Terraform module, and no program that is not written in Go.
- An artifact released during an incident and installed after its last day is missed when its file does not keep the date of its build.
- Only apt is read on Linux, not dnf, zypper or pacman.
- A Windows several months behind gets the CVEs of the months of the updates it misses, and not those of the cumulative updates these replace.
- A Go advisory often has no CVSS score, and reads as `unknown` severity.
- Only Go binaries say what they hold, so another binary is not read.
- Docker Desktop shares one engine between Windows and WSL, so the images are read once, by Linux.
- Only the images of Docker are read, not those of podman.
- A scan of 74 images, 10 of them of Ubuntu, takes about 9 minutes the first time and 6 minutes after, on a machine with 22 processors.
- A folder of a repository deeper than four levels is not looked for.
