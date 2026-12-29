# Chade

[![CI](https://github.com/devpro/chade/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/devpro/chade/actions/workflows/ci.yaml)
[![PKG](https://github.com/devpro/chade/actions/workflows/pkg.yaml/badge.svg?branch=main)](https://github.com/devpro/chade/actions/workflows/pkg.yaml)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=devpro_chade&metric=alert_status)](https://sonarcloud.io/dashboard?id=devpro_chade)
[![npm version](https://img.shields.io/npm/v/@devprofr/chade.svg)](https://www.npmjs.com/package/@devprofr/chade)

Command line tool and local web interface to get insights on one machine and manage its git repositories:

- Commits the configuration of the system into a git repository.
- Lists every git repository of the machine with its current state and provides common git actions.
- Measures what takes disk and memory and how to clean it.
- Shows the technologies of the repositories, and which tools, packages and images have a newer version.
- Compares the systems and the repositories with a set of rules, such as shared workflows, recommended images and images that do not run as root.
- Finds the vulnerable and malicious packages and the container images on the disk, the security updates the systems have not installed, and what nothing uses.

> [!IMPORTANT]
> Chade never changes the system, and changes a git repository only when asked in the web interface.

## Requirements

- Linux and/or Windows 11
- Node.js 24 or later
- git

## Quick start

1. Install chade from npmjs.org:

   ```bash
   npm install --global @devprofr/chade
   ```

2. Create the configuration, with a store:

   ```bash
   chade init --store ~/system-snapshots
   ```

   chade lists the configuration files and the folders of git repositories that it finds on the machine, and asks to add them to the configuration.
   `--store` is optional, and names the folder of the store, a git repository that keeps one commit for each snapshot, in any folder.
   chade creates the repository, or uses a folder in a repository that exists.
   Only `chade snapshot` needs the store, and `chade config set store <path>` adds one later.

3. Take the first snapshot, when there is a store, then open the web interface:

   ```bash
   chade snapshot
   chade ui
   ```

`chade config` changes the configuration later, as `git config` does:

```bash
chade config show
chade config add linux.repos ~/work
chade config set store ~/notes/machines
```

[Installation](docs/installation.md) gives the other ways to install chade, and [configuration](docs/configuration.md) every key.

## Documentation

- [Installation](docs/installation.md)
- [Configuration](docs/configuration.md)
- [Contributor guide](CONTRIBUTING.md)
- [Commands](docs/commands.md)
- [Compliance](docs/compliance.md)
- [Inventory](docs/inventory.md)
- [Provisioning](docs/provisioning.md)
- [Organization](docs/organization.md)
- [System clean-up](docs/cleanup.md)
- [Packages and images](docs/scan.md)
- [Web interface](docs/web-interface.md)
- [Linux, Windows and WSL](docs/platforms.md)

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free to use, change and share for any noncommercial purpose.
Any commercial use, including shipping chade or a part of its code in a product, needs a separate license from the author.
Versions up to 0.1.4 were published under MIT.
