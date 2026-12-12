#!/usr/bin/env bash
# prof-build.sh OUT [build-pi.sh options...]: builds Pi with scripts/build-pi.sh into OUT with prof-hook.js imported first by
# dist/bun/cli.js (restored afterwards). The hook is idle unless AOTGAP_PROF_DIR is set when Pi runs.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
out="$1"; shift
bun_dir="$root/packages/coding-agent/dist/bun"
cp "$bun_dir/cli.js" "$bun_dir/cli.js.aotgap-orig"
trap 'mv "$bun_dir/cli.js.aotgap-orig" "$bun_dir/cli.js"; rm -f "$bun_dir/aotgap-prof-hook.js"' EXIT
cp "$here/prof-hook.js" "$bun_dir/aotgap-prof-hook.js"
{ head -1 "$bun_dir/cli.js.aotgap-orig"; echo 'import "./aotgap-prof-hook.js";'; tail -n +2 "$bun_dir/cli.js.aotgap-orig"; } >"$bun_dir/cli.js"
"$root/scripts/build-pi.sh" --out "$out" "$@"
