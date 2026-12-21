# Linux, Windows and WSL

chade runs on Linux, on Windows, and on WSL, where it reads the Windows host as well as the distribution.
This page lists what changes from one platform to another, and links to the page that gives the details.

## Systems

- On WSL, the machine has two systems, Windows and the distribution, and each one gets its own folder in the store, its own tab and its own tools.
- A container on a WSL 2 kernel, a dev container of VS Code on Windows for instance, is Linux, since it cannot reach Windows.
- The folder of a system in the store is `windows` for the Windows host, the name of the distribution on WSL, and `linux` on Linux, see [configuration](configuration.md).
- A Windows path in the configuration starts with a drive letter or a variable such as `%USERPROFILE%`, between single quotes.
- The keys of a system are under its kind, `linux.repos` or `windows.repos`, so `chade config add windows.repos '%USERPROFILE%\source\repos'` adds a folder of Windows, from WSL as well.
- A custom inventory runs with `sh -c` on Linux and `cmd.exe /c` on Windows.

## Repositories

- A Windows repository is read by the git of Windows, on WSL as well, since the git of Linux is slow on a Windows disk and reads its line endings and file modes differently.
- A repository is the same whether named from WSL or from Windows: `/mnt/c/Users/<user>/projects/<name>` matches `C:\Users\<user>\projects\<name>`.
- The git of Windows started from WSL gets only the variables that `WSLENV` names, so chade adds to `WSLENV` the variables it sets for git.

## Fetch and credentials

A fetch of the repositories listed, or `chade fetch`, runs git as Fetch on the page of a repository does, see [web interface](web-interface.md#fetch-the-repositories-listed).

Prompt                   | Linux and WSL                         | Windows
-------------------------|---------------------------------------|------------------------------------------------------------
Username and password    | `GIT_TERMINAL_PROMPT=0`               | `GIT_TERMINAL_PROMPT=0`, given through `WSLENV` from WSL
Git Credential Manager   | its window, as git sets it            | its window, as git sets it
ssh passphrase, host key | the ssh agent, then the window of ssh | the ssh agent, then the window of ssh

- Git for Windows answers `unable to get password from user` where git on Linux answers `terminal prompts disabled`, and chade reads both as a request for credentials.
- A window that nobody answers holds the fetch of that repository until its timeout, two minutes, or until Cancel.
- Cancel stops git with the commands it started, a process group on Linux, a process tree with `taskkill /t` on Windows.
- From WSL, Cancel stops the wait for the git of Windows, but WSL does not stop the processes of Windows, so that git ends by itself, at its timeout at the latest.

## Packages and images

- Each system is read by its own tools, Windows and the distribution both on WSL, see [packages and images](scan.md).
- On Windows, winget installs the scanners, and chade also looks in the folder of winget, as a WSL started before the install does not see the new `PATH` of Windows.
- Docker Desktop shares one engine between Windows and WSL, so the images are read once, by Linux.

## Clean-up

- On WSL, the report measures Windows and the distribution, each in its own sections, see [system clean-up](cleanup.md).
- A command of a Windows section runs from a Windows prompt, since the same command in WSL acts on Linux.
- The compaction of the WSL disk image and the memory settings of `.wslconfig` are done from Windows, with WSL shut down.
- `chade disk` measures Linux with `du` and Windows with `robocopy`, both on WSL, where Windows is read through a log file, see [system clean-up](cleanup.md#disk).

## Provisioning

- WSL and its Windows host are two systems, each with its own Puppet and its own data, see [provisioning](provisioning.md).
- Puppet installs the tools in `~/.local/bin`, and in `%USERPROFILE%\.local\bin` on Windows.
- On Windows with WSL, the lines of the Windows system name the store with its Windows path, `\\wsl.localhost\<distribution>\...`, and go into a Command Prompt.
- A local clone of the Puppet module for Windows is a folder of Windows, as Puppet does not load the facts of a module in a folder of WSL.

## Web interface

- On WSL, `chade ui` opens the browser of Windows, see [web interface](web-interface.md).
- IstarCI runs on Linux and WSL only, so chade on Windows without WSL shows no IstarCI mark.
