# Commands

`--config <path>` applies to every command.
`chade init` writes the configuration only to a `.yml` or `.yaml` file.

Command                 | Effect
------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
`chade init`            | Lists the configuration files and the folders of git repositories of the machine, and writes the [configuration](configuration.md) with them after a confirmation
`chade config <action>` | `show`, `get`, `set`, `add`, `remove` or `unset` a key of the configuration, as [configuration](configuration.md#change-it) says
`chade discover`        | Lists the known configuration files and folders of git repositories of the system that the configuration does not have, and the Debian configuration files changed since their installation
`chade snapshot`        | Collects, redacts, writes and commits the snapshot
`chade diff [rev]`      | Compares the last snapshot with the previous one, or with `rev`
`chade ui`              | Opens the [web interface](web-interface.md), starting its server in the background when it is not running
`chade daemon <action>` | `start`, `stop`, `status` or `run` the server of the web interface
`chade report`          | Measures disk and memory and suggests what to clean, without changing anything, see [system clean-up](cleanup.md)
`chade disk [folder]`   | Measures what takes the disk, folder by folder, down to what is large, without changing anything, see [system clean-up](cleanup.md#disk)
`chade scan`            | Reads the packages, the container images and the updates of the systems for vulnerabilities, malicious packages and what nothing uses, without changing anything, see [packages and images](scan.md)
`chade alerts`          | Checks what needs an action now: Node.js, system updates, vulnerabilities used in attacks and packages with an alert, exits with 1 on any finding, without changing anything, see [alerts](web-interface.md#alerts)
`chade inventory`       | Lists the tools and the dependencies of the repositories with their newest versions, without changing anything, see [inventory](inventory.md)
`chade compliance`      | Compares the systems and the repositories with a set of rules, and gives a score for the machine and each repository, without changing anything, see [compliance](compliance.md)
`chade fetch [path...]` | Fetches the git repositories, all of them or those of the paths, and stops at `Ctrl+C`, see [web interface](web-interface.md#fetch-the-repositories-listed)
`chade setup`           | Prints the lines that install or update the Puppet module devpro-workstation, from its latest release, without running them, see [provisioning](provisioning.md)
`chade provision`       | Writes newer Puppet tool versions, profiles and any missing `hiera.yaml` into the store from the last inventory without running Puppet, and prints any module update line, see [provisioning](provisioning.md)

## Options

Command            | Option                  | Effect
-------------------|-------------------------|--------------------------------------------------------------------
`chade init`       | `--store <path>`        | Creates the store in this folder, a git repository or a folder in one, which only `chade snapshot`, `chade diff` and `chade provision` need
`chade init`       | `--yes`                 | Adds what it finds without asking
`chade init`       | `--force`               | Overwrites an existing configuration
`chade discover`   | `--add`                 | Adds what it finds to the configuration
`chade config add` | `--command <command>`   | Gives the command of a custom inventory
`chade config add` | `--github <owner/name>` | Gives the repository of a tool of `inventory.tools`
`chade config add` | `--publisher <name...>` | Gives the publishers of an [incident](configuration.md#incidents)
`chade config add` | `--from <day>`          | Gives the first day of an incident
`chade config add` | `--to <day>`            | Gives the last day of an incident
`chade config add` | `--reference <address>` | Gives the web page of an incident
`chade snapshot`   | `--dry-run`             | Lists what would be written, without writing or committing
`chade snapshot`   | `--push`                | Pushes the repository of the store after the commit
`chade snapshot`   | `--no-secret-scan`      | Commits without the gitleaks scan
`chade diff`       | `--since <date>`        | Compares with the last snapshot before that date
`chade diff`       | `--stat`                | Lists the files only
`chade diff`       | `--machine <name>`      | Reads another machine folder
`chade ui`         | `--no-open`             | Prints the address without opening it
`chade ui`         | `--port <number>`       | Chooses the port of a server it starts
`chade daemon`     | `--port <number>`       | Chooses the port of `start`
`chade report`     | `--json`                | Prints the report as JSON
`chade disk`       | `--depth <levels>`      | Prints this number of levels of folders, 3 by default
`chade disk`       | `--json`                | Prints the measure as JSON
`chade alerts`     | `--json`                | Prints the alerts as JSON
`chade scan`       | `--json`                | Prints the scan as JSON
`chade scan`       | `--packages`            | Reads the packages only
`chade scan`       | `--images`              | Reads the container images only
`chade scan`       | `--updates`             | Reads the security updates the systems have not installed only
`chade scan`       | `--offline`             | Downloads no vulnerability database, and reads those on the machine
`chade inventory`  | `--json`                | Prints the inventory as JSON
`chade compliance` | `--json`                | Prints the result as JSON
`chade setup`      | `--system <id>`         | Prints only the line of this system, so that a script can run it
`chade provision`  | `--system <id>`         | Writes the data of this system only
`chade fetch`      | `--system <id>`         | Fetches the repositories of this system only
