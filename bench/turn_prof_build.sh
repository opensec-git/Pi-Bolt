#!/usr/bin/env bash
# Builds a profiling variant of Pi-Bolt from this tree's dist/: the same build as scripts/build-pi.sh, with
# bench/turn_prof_hook.js imported first by the Bun entry (dist/bun/cli.js), which is restored afterwards.
# Usage: bench/turn_prof_build.sh OUT_DIR [build-pi.sh options]
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$1"; shift
entry="$root/packages/coding-agent/dist/bun/cli.js"
cp "$entry" "$entry.orig"
trap 'mv "$entry.orig" "$entry"' EXIT
{ head -1 "$entry.orig"; echo "import \"$root/bench/turn_prof_hook.js\";"; tail -n +2 "$entry.orig"; } >"$entry"
"$root/scripts/build-pi.sh" --out "$out" "$@"
