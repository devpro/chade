# Backlog

What is left to do, in the order agreed.

## GitHub and GitLab

- Show the build status of each commit and branch from GitHub and GitLab, as the IstarCI marks are shown.
- List the repositories of the account that are not cloned on the machine.
- Read them through `gh` and `glab` when they are mature enough, through their REST APIs otherwise.
- chade stores no credential: it uses the sign-in of `gh` and `glab`, or of the credential helper of git.

## IstarCI

- chade started from Windows reads no IstarCI running in WSL, because its configuration lives in the home of WSL.
  It could be read through `\\wsl.localhost\<distro>\home\<user>\.istarci\config.yml`, once the distribution to read is chosen.

## Packages and images

- The pnpm store keeps its packages by content, not by name, so `chade scan` does not read it.
- A Node.js of nvm for Windows is never called unused, as the one in use is a link whose target is not read yet.
- A Docker of Windows with an engine of its own, not shared with WSL, is not read from WSL.
- The images of podman, which trivy reads with `--image-src podman`, grype as `podman:<image>`, and `podman images --format json` lists.
- The packages of an rpm image, Red Hat or SUSE, which osv-scanner 2.7.1 cannot match from a list, so it reads the image at each scan.
- More scanners as layers, each one optional: Docker Scout for images, and a reader of jars without Maven.

## Alerts

- The other runtimes, PHP, Python, Java, Go and .NET, as only Node.js is read: PHP2Shell, CVE-2026-109618, raises nothing today.
- The CVEs of the updates of apt, which names none, so a missing update of Linux raises no alert.
- The Node.js of an image without `NODE_VERSION`.
- A notification of the system, for when the interface is not open.

## Inventory

- More dependencies: Helm charts, GitHub Actions, GitLab CI, Azure Pipelines, Go, Python and Java.
- The modules of Terraform, and the providers without a lock file.
- The images of the Kubernetes manifests and of the Helm values.
- The arguments of a Dockerfile with a default value, and the properties of MSBuild.
- Private registries, with the sign-in that their tool has.
- The tools of dotnet, pipx, uv, snap and Homebrew.
- The copies of a tool on Windows, as only those of Linux are read.
- The versions of the technologies, with the end of their support.
- A proxy for the requests that chade makes itself.

## Provisioning

- `puppet-workstation` publishes the package of the module with its sha256, and gives the install of OpenVox for the user.
- `puppet-workstation` includes the profiles of `workstation::profiles`.
- A profile of `puppet-workstation` for each tool of the source Direct, then for the tools of apt, npm and winget, so that one run of Puppet updates each tool of the inventory.

## Restore

- Restore scripts generated from a snapshot, `winget import` and `code --install-extension` for instance.

## Disk

- The space a file of Windows takes on the disk, a sparse file and the hard links counting in full today.
- The drives of Windows other than the system drive.
- The size of the folders that only root reads, such as `/var/lib/docker`.

## Web interface

- The graph draws at most 12 lanes.
- A file in conflict is listed without a comparison.
- Nothing discards changes, deletes a branch, merges or rebases, on purpose, until decided otherwise.
- A snapshot is taken in a terminal, not from the Store page.
