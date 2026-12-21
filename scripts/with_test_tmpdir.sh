#!/usr/bin/env bash
# runs a test command with TMPDIR pointed at a dedicated directory, removed when the command ends whatever its result.
# Covers future tests and interrupted runs, because tests create stores and fixtures with mkdtemp under os.tmpdir() and leave them behind.
#
# Usage: scripts/with_test_tmpdir.sh <command> [args...]
set -uo pipefail

dir=$(mktemp -d "${TMPDIR:-/tmp}/chade-test-run-XXXXXX") || exit 1
trap 'rm -rf "$dir"' EXIT
TMPDIR="$dir" "$@"
