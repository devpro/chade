# System clean-up

`chade report` measures what takes disk and memory, and changes nothing.
Each finding of the report links to one of the steps below.
chade runs none of them, and each one is run by hand, in a terminal.

On WSL, Linux lives in a virtual disk image on C:, which grows with what Linux writes and never shrinks on its own,
and in a virtual machine that takes memory from Windows.
The steps keep both within limits set once.

## Report

```bash
chade report
```

The report measures, and changes nothing:

- on WSL and Windows, the free space of C:, the size of each WSL disk image, and the memory settings of `.wslconfig` once a distribution is installed
- on WSL, the size of the disk image of the distribution against what Linux uses in it
- the memory and the largest processes
- on Linux and WSL, the memory free in one piece, the reserve of the kernel, and the allocations it refused, see [memory in pieces](#memory-in-pieces)
- Docker data and what of it is unused
- on Linux and WSL, the swap, the timers that trim the disk, the systemd journal, snap revisions kept for a rollback
- the caches of the tools, the Claude Code sessions, and the size of the repositories under `repos`
- on Windows, the temporary files of the user
- what the last `chade scan` found, malicious packages, vulnerabilities and what nothing uses

On WSL, the report measures Windows and the distribution, each in its own sections.
Docker is the one of the distribution there.
A command of a Windows section runs from a Windows prompt, since the same command in WSL acts on Linux.

Each finding comes with the command or setting that fixes it, and a link to its step below.
`--json` prints the report as JSON.
Each report is saved to `report.json`, beside the configuration, which the web interface opens on, and its server measures one [every day](web-interface.md#daily-runs).

## Disk

```bash
chade disk
```

`chade disk` measures what takes the disk of each system, folder by folder, and changes nothing.
On WSL, it measures the drive of Windows and the file system of the distribution, each apart, so that one that fails leaves the other.
It keeps the folders and the files of at least a 2,000th of the total, and of 1 MiB at least,
so the measure stops by itself at the level where nothing large is left, and the rest counts as smaller.
A folder lists at most its 50 largest entries.

System  | Folder measured                                     | Tool                                       | Time on a disk of 1 TB
--------|-----------------------------------------------------|--------------------------------------------|--------------------------------
Linux   | `/`, without `/proc`, `/mnt/c` and the other mounts | `du` and `find`, with `-x`                 | seconds, minutes the first time
Windows | the system drive, `C:\`, without the junctions      | `robocopy /L`, which lists without copying | about two minutes

On Windows, `robocopy` writes its list to a log file in `%TEMP%`, removed after the measure,
as the same list read through the output of a program of Windows started from WSL takes four times as long.
The Node.js of Windows takes three times as long as `robocopy`, and `du` through `/mnt/c` takes far longer.

A folder that only root or an administrator reads, such as `/var/lib/docker`, is listed without a size,
and what the file system uses beyond what was measured is given as not measured.
The [report](#report) measures Docker data with Docker itself.
`robocopy` gives the size of each file, and not the space it takes on the disk,
so a sparse file such as the disk image of WSL, and the hard links of Windows in `C:\Windows\WinSxS`, count in full, and the total can pass what is used.

`--depth <levels>` sets the levels printed, 3 by default, and `--json` prints the measure as JSON.
`chade disk <folder>` measures that folder alone, a path such as `C:\Users` with `robocopy` and the others with `du`, and prints it without saving it.
Each measure of the whole disks is saved to `disk.json`, beside the configuration, which the [Disk page](web-interface.md#disk) opens on,
and its server measures one [every day](web-interface.md#daily-runs).

## WSL memory

WSL takes up to half of the RAM of Windows by default, and keeps the memory Linux uses as cache.
`%USERPROFILE%\.wslconfig` sets a limit, and gives the cache back to Windows:

```ini
[wsl2]
memory=42GB
swap=12GB

[experimental]
autoMemoryReclaim=gradual
```

The values fit a host of 64 GB, and apply after a `wsl --shutdown` from Windows.

## Memory in pieces

A program can fail with `ENOMEM` or `Cannot allocate memory` while most of the memory is available.
The kernel sometimes needs several pages side by side, and the cache of files leaves the free memory in small pieces.
On WSL, each read or write of a Windows drive, such as `/mnt/c`, needs 64 kB in one piece, so git or a copy of a file fails there first.

The Memory section of the report tells this case from a memory that is full:

Measure                   | Meaning
--------------------------|---------------------------------------------------------------------------------------------
`free in blocks of 64 kB` | Free memory in pieces large enough for a Windows drive, which is low just before a failure
`kernel reserve`          | Memory the kernel keeps free, `vm.min_free_kbytes`
`failed allocations`      | Requests the kernel refused since the start, from the systemd journal, with the last program

A larger reserve makes the kernel free the cache earlier, and join the free pieces.
The report advises 1/32 of the memory, and 1 GiB at most.
It does so on WSL when the reserve is lower, and on another Linux once an allocation failed:

```bash
echo 'vm.min_free_kbytes=1048576' | sudo tee /etc/sysctl.d/60-memory-reserve.conf
sudo sysctl -p /etc/sysctl.d/60-memory-reserve.conf
```

The value applies at once, and again at each start.
The failures already counted stay in the report until the next start.

When a program fails now, this joins the free pieces at once, for a moment:

```bash
echo 1 | sudo tee /proc/sys/vm/compact_memory
```

To keep the setting in the store, add its file to the configuration:

```bash
chade config add linux.files /etc/sysctl.d/60-memory-reserve.conf
```

## Running services

A Kubernetes cluster, a VM or a language server keeps its memory as long as it runs, and a development machine starts them for a while and forgets them.

```bash
sudo microk8s stop
```

`sudo microk8s start` brings MicroK8s back when needed.

## Docker data

`docker system df` counts the build cache that holds layers of images twice: in the images and in the build cache.
The report gives this shared cache, and the size **on disk** counts it once.
The shared cache is freed only once the images that hold its layers are removed.

Each kind of unused data has its own command, and the report gives the one for each kind above 5 GB:

Unused data                             | Command                                          | What stays
----------------------------------------|--------------------------------------------------|-------------------------------------------
Untagged images, left by each rebuild   | `docker image prune -f`                          | Images a container uses
Tagged images older than a week         | `docker image prune -a --filter until=168h -f`   | Images a container uses, and recent images
Build cache unused for a week           | `docker builder prune -a -f --filter until=168h` | Cache shared with images, and recent cache
Images that only stopped containers use | `docker container rm <names>`                    | Volumes of the containers
Anonymous volumes no container uses     | `docker volume prune -f`                         | Named volumes
Named volumes no container uses         | `docker volume rm <names>`                       | Other volumes

A rebuild of a project leaves the image it replaced untagged, and the filter of a week keeps it, so `docker image prune -f` removes it at any age.
`docker builder prune` without `-a` removes only dangling cache.
No image prune removes an image that a container uses, even a stopped one, so the report names the stopped containers that keep images.
The report names the unused named volumes, as their data may still be wanted.

## Docker build cache cap

Docker 29 collects nothing below 750 GiB of build cache, so the cap is set in `/etc/docker/daemon.json`:

```json
{"builder": {"gc": {"enabled": true, "defaultMaxUsedSpace": "30GB"}}}
```

```bash
sudo systemctl restart docker
```

A restart of Docker stops the running containers.

## Weekly prune and trim

Ubuntu's `fstrim.timer` is never scheduled under WSL, so the space Linux frees stays taken in the disk image.
One weekly timer removes the unused Docker data and trims the disk:

```bash
sudo tee /etc/systemd/system/docker-prune.service >/dev/null <<'EOF'
[Unit]
Description=Remove unused Docker images, build cache and volumes, and trim the disk
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/usr/bin/docker image prune -f
ExecStart=/usr/bin/docker image prune -a --filter until=168h -f
ExecStart=/usr/bin/docker builder prune -a -f --filter until=168h
ExecStart=/usr/bin/docker volume prune -f
ExecStart=/sbin/fstrim -av
EOF

sudo tee /etc/systemd/system/docker-prune.timer >/dev/null <<'EOF'
[Unit]
Description=Weekly Docker prune and disk trim

[Timer]
OnCalendar=weekly
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now docker-prune.timer
systemctl list-timers docker-prune.timer
```

`Persistent=true` runs a week missed while WSL was shut down at its next start.
`docker image prune -f` removes the untagged images, which each rebuild leaves, at any age.
`docker image prune -a --filter until=168h` removes the images no container uses and older than a week.
`docker builder prune -a -f --filter until=168h` removes the build cache unused for a week, once the images that share it are gone.
`docker volume prune -f` removes anonymous volumes only, so named volumes stay.

A first run frees what is already there:

```bash
sudo systemctl start docker-prune.service
docker system df
```

## Disk image compaction

The trim marks blocks as free, and the image file on C: only shrinks once compacted.
The report gives the path of the image, under the `LocalState` folder of the distribution.

From an administrator prompt on Windows:

```bat
wsl --shutdown
diskpart
```

Then:

```text
select vdisk file="<path of ext4.vhdx>"
attach vdisk readonly
compact vdisk
detach vdisk
exit
```

## Disk image ceiling

The virtual disk may grow to 1 TB, more than C: itself, so a full disk would fill C: before failing inside Linux.
Shrinking the maximum size with `--resize` is not verified on every WSL version, so a backup on another drive comes first, from a Windows prompt:

```bat
wsl --shutdown
wsl --export Ubuntu D:\backup\ubuntu.tar
wsl --manage Ubuntu --resize 400GB
```

A refused resize leaves the disk as it was, and the backup restores with `wsl --import`.

## Journal

```bash
sudo journalctl --vacuum-size=500M
```

The last 500 MB of system logs stay.

## Snap revisions

Snap keeps the previous revision of each snap for a rollback, listed as `disabled` by `snap list --all`.
The report gives the command for each one, such as:

```bash
sudo snap remove cups --revision=1266
sudo snap set system refresh.retain=2
```

`refresh.retain=2` keeps one previous revision instead of two.

## Caches

Each cache is rebuilt by its tool on the next install or build, at the cost of a download.

Cache                    | Clear
-------------------------|--------------------------------------------------------------------------
`~/.npm`                 | `npm cache clean --force`
`~/.nuget/packages`      | `dotnet nuget locals all --clear`
`~/.local/share/pnpm`    | `pnpm store prune`, which keeps the packages a project still references
`~/.cache/JetBrains`     | `rm -rf ~/.cache/JetBrains`, IDE backends and indexes rebuilt on demand
`~/.cache/ms-playwright` | `npx playwright uninstall --all`, then the browsers each project installs
`~/.vscode-server`       | Old versions under `~/.vscode-server/bin`, unused extensions from VS Code

On Windows, the same tools keep their caches under the profile, and the same commands clear them, from a Windows prompt.

Cache                           | Clear
--------------------------------|--------------------------------------------------------------------------
`%LOCALAPPDATA%\npm-cache`      | `npm cache clean --force`
`%USERPROFILE%\.nuget\packages` | `dotnet nuget locals all --clear`
`%LOCALAPPDATA%\pnpm\store`     | `pnpm store prune`, which keeps the packages a project still references
`%LOCALAPPDATA%\ms-playwright`  | `npx playwright uninstall --all`, then the browsers each project installs
`%LOCALAPPDATA%\Temp`           | Storage Sense or Disk Cleanup, in the settings of Windows

## Packages and images

The report gives the counts of the last `chade scan`, and the largest of what nothing uses with the commands that remove it.

```bash
chade scan
```

[Packages and images](scan.md) describes what the scan reads and the commands it gives.

## Agent sessions

Claude Code keeps the transcript of each session in `~/.claude/projects`, for 30 days by default.
`cleanupPeriodDays` in `~/.claude/settings.json` sets how long:

```json
{"cleanupPeriodDays": 14}
```

## Check

```bash
chade report
```
