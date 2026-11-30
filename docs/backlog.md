# Backlog

What is left to do, in the order agreed.

## GitHub and GitLab

- Show the build status of each commit and branch from GitHub and GitLab, as the IstarCI marks are shown.
- List the repositories of the account that are not cloned on the machine.
- Read them through `gh` and `glab` when they are mature enough, through their REST APIs otherwise.
- chade stores no credential: it uses the sign-in of `gh` and `glab`, or of the credential helper of git.

## IstarCI

- chade started from Windows reads no IstarCI running in WSL, its configuration being in the home of WSL.
  It could be read through `\\wsl.localhost\<distro>\home\<user>\.istarci\config.yml`, once the distribution to read is chosen.

## Platform detection

- A container on a WSL 2 kernel is taken for WSL, since `/proc/sys/kernel/osrelease` names `microsoft` there too, a dev container of VS Code on Windows for instance.
  chade then names its system `wsl-linux`, asks Windows for the computer name, and the report measures `C:` and `.wslconfig`.
  WSL also has `/proc/sys/fs/binfmt_misc/WSLInterop`, which a container does not, so requiring it as well tells them apart.

## Packages and images

- The pnpm store keeps its packages by content, not by name, so `chade scan` does not read it.
- A Node.js of nvm for Windows is never called unused, as the one in use is a link whose target is not read yet.
- A Docker of Windows with an engine of its own, not shared with WSL, is not read from WSL.
- The images of podman, which trivy reads with `--image-src podman`, grype as `podman:<image>`, and `podman images --format json` lists.
- The packages of an rpm image, Red Hat or SUSE, which osv-scanner 2.7.1 cannot match from a list, so it reads the image at each scan.
- More scanners as layers, each one optional: Docker Scout for images, and a reader of jars without Maven.

## Inventory

- More dependencies: Helm charts, GitHub Actions, GitLab CI, Azure Pipelines, Go, Python and Java.
- The modules of Terraform, and the providers without a lock file.
- The images of the Kubernetes manifests and of the Helm values.
- The arguments of a Dockerfile with a default value, and the properties of MSBuild.
- Private registries, with the sign-in that their tool has.
- The tools of dotnet, pipx, uv, snap and Homebrew.
- The versions of the technologies, with the end of their support.
- A proxy for the requests that chade makes itself.

## Provisioning

- `puppet-workstation` publishes the package of the module with its sha256, and gives the install of OpenVox for the user.
- `puppet-workstation` includes the profiles of `workstation::profiles`.
- A profile of `puppet-workstation` for each tool of the source Direct, then for the tools of apt, npm and winget, so that one run of Puppet updates each tool of the inventory.

## Restore

- Restore scripts generated from a snapshot, `winget import` and `code --install-extension` for instance.

## Web interface

- The graph draws at most 12 lanes.
- A file in conflict is listed without a comparison.
- Nothing discards changes, deletes a branch, merges or rebases, on purpose, until decided otherwise.
- A snapshot is taken in a terminal, not from the Store page.
