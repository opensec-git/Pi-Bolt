#!/usr/bin/env bash
# Makes DIR/pi-start: a launcher that starts LAUNCHER with the engine's GC log on (BUN_JSC_logGC=1) and each process's
# stderr, where the engine logs, in a file of its own in $GCLOG_DIR. A build compiled with BUN_JSC_aotCountAllocations=1
# writes its allocation counts there too (counts-<pid>.txt). Extra NAME=VALUE arguments are exported as well.
# Usage: gc_wrap.sh DIR LAUNCHER [NAME=VALUE...]
set -euo pipefail
dir="$1"; launcher="$2"; shift 2
mkdir -p "$dir"
{
	echo '#!/bin/bash'
	echo 'd=${GCLOG_DIR:?GCLOG_DIR not set}'
	echo 'exec 2>>"$d/gc-$$.txt"'
	echo 'export BUN_JSC_logGC=1'
	echo 'export BUN_JSC_aotAllocationCountsPath="$d/counts-%pid.txt"'
	for kv in "$@"; do printf 'export %q\n' "$kv"; done
	printf 'exec %q "$@"\n' "$launcher"
} > "$dir/pi-start"
chmod +x "$dir/pi-start"
