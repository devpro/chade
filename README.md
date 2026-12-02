# Chade

[![CI](https://github.com/devpro/chade/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/devpro/chade/actions/workflows/ci.yaml)
[![PKG](https://github.com/devpro/chade/actions/workflows/pkg.yaml/badge.svg?branch=main)](https://github.com/devpro/chade/actions/workflows/pkg.yaml)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=devpro_chade&metric=alert_status)](https://sonarcloud.io/dashboard?id=devpro_chade)

Command line tool and local web interface to get insights on one machine and manage its git repositories:

- Commits the configuration of the system into a git repository.
- Lists every git repository of the machine with its current state and provides common git actions.
- Measures what takes disk and memory and how to clean it.
- Shows the technologies of the repositories, and which tools, packages and images have a newer version.
- Finds the vulnerable and malicious packages and the container images on the disk, and what nothing uses.

> [!IMPORTANT]
> Chade never changes the system, and changes a git repository only when asked in the web interface.

## Requirements

- Linux and/or Windows 11
- Node.js 24 or later
- git

## Quick start

1. Install chade.

   ```bash
   npm install --global @devprofr/chade
   ```

2. Create the store and the configuration file, `~/.chade/config.yml`.

   ```bash
   chade init --store ~/system-snapshots
   ```

3. List the configuration files present on the system, to add under `files` in the configuration.

   ```bash
   chade discover
   ```

4. Take a snapshot, then open the web interface.

   ```bash
   chade snapshot
   chade ui
   ```

### From GitHub Packages

The same package is on GitHub Packages as `@devpro/chade`, for a machine that cannot install it from npmjs.org.
npm reaches it with a GitHub token that has the `read:packages` scope, in `~/.npmrc`:

```ini
@devpro:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<token>
```

```bash
npm install --global @devpro/chade
```

## Documentation

- [Configuration](docs/configuration.md)
- [Contributor guide](CONTRIBUTING.md)
- [Commands](docs/commands.md)
- [Inventory](docs/inventory.md)
- [Provisioning](docs/provisioning.md)
- [System clean-up](docs/cleanup.md)
- [Packages and images](docs/scan.md)
- [Web interface](docs/web-interface.md)
- [Linux, Windows and WSL](docs/platforms.md)

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free to use, change and share for any noncommercial purpose.
Any commercial use, including shipping chade or a part of its code in a product, needs a separate license from the author.
Versions up to 0.1.4 were published under MIT.
