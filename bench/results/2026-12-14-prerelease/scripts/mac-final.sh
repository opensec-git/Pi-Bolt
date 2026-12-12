#!/bin/bash
S="/Volumes/T7 Shield 2/pibolt-w142/prerelease"; R=$HOME/Downloads/Pi-Bolt/w142/prerelease
cd $R && npm run build:offline > "$S/build-offline-final.log" 2>&1 || exit 1
rm -rf "$S/out/new" "$S/out/kit-new"
TMPDIR="$S/tmp" PIBOLT_BUN="$S/runtime/pi-bolt-runtime-darwin-arm64/bun" nice -n 10 scripts/build-pi.sh --out "$S/out/new" --kit "$S/out/kit-new" > "$S/build-mac-final.log" 2>&1 || exit 1
"$S/mac-run.sh" final bigtree tests
