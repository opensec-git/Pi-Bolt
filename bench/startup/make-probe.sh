#!/usr/bin/env bash
# Builds a probe executable of this tree: every module of Pi's bundle marks its start and end, ttiTrace() events and the
# first answer's steps are marked too, each mark with the main thread's instruction count (macOS, pm.node), and an
# optional JavaScript sampling profile is written at exit. See README.md.
#
# Usage: bench/startup/make-probe.sh SCRATCH OUT
#   SCRATCH  a folder on the same APFS volume as this tree (the tree is cloned there with cp -c, then changed)
#   OUT      where the probe executable goes (scripts/build-pi.sh --out)
# Needs a built tree (npm run build:offline) and the runtime build-pi.sh uses.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
scratch="$1"; out="$2"
tree="$scratch/probe-tree"
mkdir -p "$scratch"
rm -rf "$tree"
cp -c -R "$root" "$tree"
rm -f "$tree/.git"
# (cp does not keep times: the packages' dist folders must not look older than their sources to build-pi.sh.)
find "$tree"/packages/*/dist -type f -exec touch {} +
bun="${PIBOLT_BUN:-$root/.work/runtime/bun}"
(cd "$tree/packages/coding-agent" && "$bun" build --target=bun --format=esm --splitting --metafile="$scratch/meta.json" \
	--outdir "$scratch/meta-js" ./dist/bun/cli.js ./src/utils/image-resize-worker.ts ./src/extensions/codemode/worker.ts >/dev/null)
python3 "$here/inject.py" "$scratch/meta.json" "$tree/packages/coding-agent" "$tree"
(cd "$tree/packages" && python3 "$here/marks.py")
cp "$here/prof-hook.js" "$tree/packages/coding-agent/dist/bun/prof-hook.js"
python3 - "$tree" <<'EOF'
import sys
tree = sys.argv[1]
p = f"{tree}/packages/coding-agent/dist/bun/cli.js"; s = open(p).read()
if 'import "./prof-hook.js";' not in s:
    i = s.index('import "./sandbox-env-setup.js";'); s = s[:i] + 'import "./prof-hook.js";\n' + s[i:]
open(p, "w").write(s)
p = f"{tree}/packages/tui/src/tti-trace.ts"; s = open(p).read()
a = "export function ttiTrace(event: string, detail?: string): void {"
if "__pmk" not in s.split(a)[1][:200]:
    s = s.replace(a, a + '\n\t(globalThis as any).__pmk?.(3, detail ? event + " " + detail : event);', 1)
open(p, "w").write(s)
EOF
find "$tree"/packages/*/dist -type f -exec touch {} +
cc -shared -fPIC -O2 -DNAPI_VERSION=8 -arch arm64 -mmacosx-version-min=13.0 -undefined dynamic_lookup \
	-I"$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')" "$here/pm.c" -o "$scratch/pm.node"
(cd "$tree" && scripts/build-pi.sh --out "$out")
echo "probe: $out/pi; marks: PM_ADDON=$scratch/pm.node PM_OUT=FILE; profile: PM_PROF=FILE BUN_JSC_sampleInterval=50"
