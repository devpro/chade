#!/usr/bin/env bash
# packs the tarball, installs it into an empty project, and runs the binary as `npm install -g @devprofr/chade` does.
# Unit tests import ../src directly and never check the packaged layout,
# so a missing `bin` entry, a file left out of `files`, a non-executable bin or an omitted dependency
# all pass unit tests and fail on the first real install.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
ui=
# stops any server left by a failed check, so it neither outlives the test nor holds its folder open on Windows
trap '[ -z "$ui" ] || "$chade" daemon stop >/dev/null 2>&1; rm -rf "$tmp"' EXIT

tarball=$(cd "$here" && npm pack --pack-destination "$tmp" --silent)
cd "$tmp"
npm init -y >/dev/null 2>&1
npm install --no-audit --no-fund "$tmp/$tarball" >/dev/null 2>&1

fail() { echo "smoke: $1" >&2; exit 1; }
# buffers the output whole without Windows carriage returns before grep -q,
# because grep -q exits on its first match and causes SIGPIPE under pipefail when uutils tr streams line by line
outputs() { local pattern=$1 message=$2 out; shift 2; out=$("$chade" "$@" | tr -d '\r') || fail "chade $* failed"; grep -q "$pattern" <<<"$out" || fail "$message"; }

# detects Git Bash on Windows, where chade uses Windows paths and runs commands through cmd.exe
windows=false
case $OSTYPE in msys* | cygwin*) windows=true ;; esac
native() { if $windows; then cygpath -w "$1"; else echo "$1"; fi; }

chade=./node_modules/.bin/chade
# verifies the npm bin link, because its absence means the package manifest is wrong
[ -x "$chade" ] || fail 'node_modules/.bin/chade was not created or is not executable'

# runs through the shim to exercise the shebang
version=$("$chade" --version) || fail 'chade --version failed'
# reads package.json from its own folder, because Node.js on Windows does not read Git Bash paths
[ "$version" = "$(cd "$here" && node -p "require('./package.json').version")" ] || fail "reported version $version does not match package.json"

# isolates HOME and git config, so the machine configuration and git identity do not affect the test
export HOME="$tmp/home" CHADE_CONFIG; CHADE_CONFIG=$(native "$tmp/home/.chade/config.yml")
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=smoke GIT_AUTHOR_EMAIL=smoke@example.test GIT_COMMITTER_NAME=smoke GIT_COMMITTER_EMAIL=smoke@example.test
mkdir -p "$HOME"
if $windows; then export USERPROFILE; USERPROFILE=$(native "$HOME"); fi

out=$("$chade" snapshot 2>&1 || true)
case $out in
  *'chade init creates it'*) ;;
  *'Cannot find module'*|*'ERR_MODULE_NOT_FOUND'*) fail "the bundle is incomplete: $out" ;;
  *) fail "snapshot without a configuration should point to init, got: $out" ;;
esac

# verifies that the store is optional until chade config set store creates it
"$chade" init >/dev/null || fail 'chade init without --store failed'
if grep -q '^store: ' "$CHADE_CONFIG"; then fail 'chade init without --store wrote a store in the configuration'; fi
out=$("$chade" snapshot 2>&1 || true)
case $out in *'chade config set store'*) ;; *) fail "snapshot without a store should point to chade config set store, got: $out" ;; esac
"$chade" config set store "$(native "$tmp/store")" >/dev/null || fail 'chade config set store failed'
[ -d "$tmp/store/.git" ] || fail 'chade config set store did not create the store as a git repository'
grep -q '^store: ' "$CHADE_CONFIG" || fail 'chade config set store did not write the store in the configuration'

# configures a single section with a fixed machine name via chade config, so WSL runs never reach the Windows host
printf 'secret: hunter2\n' > "$HOME/.app.conf"
if $windows; then
  kind=windows other=linux file='%USERPROFILE%\.app.conf' command=ver kernel='Microsoft Windows'
else
  kind=linux other=windows file="$HOME/.app.conf" command='uname -s' kernel='Linux'
fi
"$chade" config unset "$other" >/dev/null || fail "chade config unset $other failed"
"$chade" config set machine smoke >/dev/null || fail 'chade config set machine failed'
"$chade" config add "$kind.files" "$file" >/dev/null || fail "chade config add $kind.files failed"
"$chade" config set "$kind.inventories" >/dev/null || fail "chade config set $kind.inventories failed"
"$chade" config add "$kind.inventories" kernel --command "$command" >/dev/null || fail "chade config add $kind.inventories failed"
"$chade" config add "$kind.repos" "$(native "$tmp")" >/dev/null || fail "chade config add $kind.repos failed"
outputs '^smoke$' 'chade config get machine does not give the machine set' config get machine
$windows || outputs '^~/.app.conf$' 'chade config add does not write a path of the home with ~' config get linux.files
if "$chade" config add "$kind.inventories" brew >/dev/null 2>&1; then fail 'chade config add accepts an unknown inventory'; fi

"$chade" snapshot --no-secret-scan >/dev/null || fail 'chade snapshot failed'
# locates the system folder (linux, wsl-<distribution>, or windows where files live under their drive letter)
system=$(ls "$tmp/store/smoke")
if $windows; then path=$(cygpath -m "$HOME/.app.conf"); path=/${path/:/}; else path="$HOME/.app.conf"; fi
stored="$tmp/store/smoke/$system/files$path"
[ "$(cat "$stored")" = 'secret: xxx' ] || fail "the snapshot of .app.conf is not redacted: $(cat "$stored")"
grep -q "$kernel" "$tmp/store/smoke/$system/inventories/kernel.txt" || fail 'the custom inventory was not written'
[ "$(git -C "$tmp/store" rev-list --count HEAD)" = 1 ] || fail 'the snapshot was not committed'

outputs 'No change' 'a second snapshot of an unchanged system should commit nothing' snapshot --no-secret-scan
outputs 'kernel.txt' 'chade diff does not show the first snapshot' diff --stat

# verifies that chade report reads the machine as it is without changing anything
"$chade" report --json | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!r.sections.some((s) => s.title === "Memory")) process.exit(1)' \
  || fail 'chade report --json does not give a report with a Memory section'

# verifies that the packaged tarball serves the web interface on a free port, with the store listed under repos
ui=started
url=$("$chade" ui --no-open --port 0 | sed -n 's/^Address that signs in: //p' | tr -d '\r')
[ -n "$url" ] || fail "chade ui did not start the server: $(cat "$HOME/.chade/daemon.log" 2>/dev/null)"
"$chade" daemon status >/dev/null || fail 'chade daemon status does not see the server chade ui started'
node -e '
const [address, token] = process.argv[1].split("/#token=")
const check = (ok, message) => { if (!ok) { console.error(message); process.exit(1) } }
const page = await fetch(address)
check(page.ok && (await page.text()).includes("app.js"), "the page is not served")
check((await fetch(address + "/app.js")).ok && (await fetch(address + "/app.css")).ok, "the script or the style sheet is not served")
check((await fetch(address + "/api/state")).status === 401, "the API answers without the token")
const state = await (await fetch(address + "/api/state", { headers: { Authorization: "Bearer " + token } })).json()
check(state.repositories?.some((repository) => repository.name === "store" && repository.branch === "main"), "the store is not listed: " + JSON.stringify(state))
const headers = { Authorization: "Bearer " + token }
const store = await (await fetch(address + "/api/store", { headers })).json()
check(store.machines?.[0]?.snapshots?.length > 0 && store.repository?.path, "the store gives no machine with its snapshots: " + JSON.stringify(store))
const report = await (await fetch(address + "/api/report", { headers })).json()
check(report.sections?.some((section) => section.title === "Memory"), "the report has no Memory section: " + JSON.stringify(report))
' "$url" || fail 'chade ui does not serve the interface, the repositories, the store and the report'
outputs '^Stopped the server' 'chade daemon stop did not stop the server' daemon stop
ui=
if "$chade" daemon status >/dev/null; then fail 'the server still answers after chade daemon stop'; fi

echo "smoke: $tarball installs, links chade, initializes without a store, creates one, configures it, snapshots, redacts, diffs, reports and serves the interface (v$version)"
