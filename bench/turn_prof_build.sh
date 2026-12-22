#!/usr/bin/env bash
# Builds a profiling variant of Pi-Bolt from this tree's sources: the same build as scripts/build-pi.sh, with
# bench/turn_prof_hook.js imported first by the Bun entry (src/bun/cli.ts), which is restored afterwards.
# Usage: bench/turn_prof_build.sh OUT_DIR [--hook FILE] [build-pi.sh options]
#   --hook FILE  the module to import first (default bench/turn_prof_hook.js; bench/prof_hook.js profiles the whole process)
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$1"; shift
hook="$root/bench/turn_prof_hook.js"
if [ "${1:-}" = --hook ]; then hook="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"; shift 2; fi
entry="$root/packages/coding-agent/src/bun/cli.ts"
cp -p "$entry" "$entry.orig"
trap 'mv "$entry.orig" "$entry"' EXIT
{ head -1 "$entry.orig"; echo "import \"$hook\";"; tail -n +2 "$entry.orig"; } >"$entry"
touch -r "$entry.orig" "$entry" # (build-pi.sh refuses sources newer than their dist.)
PIBOLT_KEEP_PROFILER=1 "$root/scripts/build-pi.sh" --out "$out" "$@"
