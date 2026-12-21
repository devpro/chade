#!/usr/bin/env bash
# runs the built chade with Windows Node.js from WSL, to test changes on native Windows without leaving Linux.
# Copies the CLI and its dependencies under %TEMP% first, because Windows cannot start a program from a WSL folder.
# Keeps the configuration and store in that copy across calls until --remove deletes them.
# Runs the Windows CI job with --check in a copy of the working tree using Windows npm,
# because node_modules holds Linux binaries.
#
# Usage: scripts/run_on_windows.sh <chade args...>
#        scripts/run_on_windows.sh --check
#        scripts/run_on_windows.sh --remove
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
# switches to /mnt/c, because cmd.exe refuses a Linux working directory and falls back to C:\Windows with a warning on every call
cd /mnt/c
win_dir="$(cmd.exe /d /c echo %TEMP% | tr -d '\r')\\chade-wintest"
dir=$(wslpath -u "$win_dir")

if [[ "${1:-}" == "--remove" ]]; then
  cmd.exe /d /c "rmdir /s /q $win_dir" || true
  cmd.exe /d /c "rmdir /s /q ${win_dir}-repo" || true
  exit 0
fi

if [[ "${1:-}" == "--check" ]]; then
  repo=$(wslpath -u "${win_dir}-repo")
  mkdir -p "$repo"
  # copies tracked and new files as a checkout would hold them, over what an earlier check installed
  git -C "$root" ls-files -co --exclude-standard | tar -C "$root" -cf - -T - | tar -C "$repo" -xf -
  # points npm to Git Bash, because npm defaults to cmd.exe on Windows while the scripts are bash scripts as in CI
  cmd="cd /d ${win_dir}-repo && set npm_config_script_shell=C:\Program Files\Git\bin\bash.exe"
  cmd+="&& npm ci --no-audit --no-fund && npm run typecheck && npm run build && npm run test:unit && npm run test:pkg"
  cmd.exe /d /c "$cmd"
  exit
fi

[[ -f "$root/packages/cli/dist/bin.js" ]] || { echo "run_on_windows: packages/cli/dist is missing, task build builds it" >&2; exit 1; }
mkdir -p "$dir/node_modules"
cp -R "$root/packages/cli/bin" "$root/packages/cli/dist" "$root/packages/cli/package.json" "$dir/"
# dereferences workspace symlinks, because Windows cannot follow symlinks into the WSL distribution
cp -RL "$root/node_modules/commander" "$root/node_modules/yaml" "$dir/node_modules/"

# omits quotes in the command, because WSL interop escapes them in a way cmd.exe does not read and %TEMP% has no spaces
cmd.exe /d /c "cd /d $win_dir && set CHADE_CONFIG=$win_dir\\cfg\\config.yml&& node bin\\chade.js $*"
