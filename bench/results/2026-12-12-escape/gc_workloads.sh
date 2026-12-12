#!/usr/bin/env bash
# Runs the bench workloads once each (a few runs where they are short) with a launcher made by gc_wrap.sh, keeping each
# workload's GC logs in OUT/<workload>/. gc_parse.py OUT summarizes them.
# Usage: gc_workloads.sh NAME=LAUNCHER OUT [WORKLOAD...]
#   workloads: headless interactive long60k resume2292 codemode replay101 restored6000 (default: all)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
drivers="$here/../2026-12-10-1.4.1/drivers"
spec="$1"; out="$(mkdir -p "$2" && cd "$2" && pwd)"; shift 2
launcher="${spec#*=}"
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(headless interactive long60k resume2292 codemode replay101 restored6000)
scratch="$(mktemp -d)"; trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch"
py() { python3 -I "$@"; }
for s in "${steps[@]}"; do
	export GCLOG_DIR="$out/$s"; rm -rf "$GCLOG_DIR"; mkdir -p "$GCLOG_DIR"
	echo "=== $(date '+%F %T') $s load $(cut -d' ' -f1-3 /proc/loadavg)" >&2
	case $s in
	headless) py "$drivers/benchmark.py" --runs 3 --warmup 0 --scenarios headless --build "$spec" ;;
	interactive) py "$drivers/benchmark.py" --runs 3 --warmup 0 --scenarios interactive --build "$spec" ;;
	long60k) py "$drivers/long_answer.py" --sizes 60000 --build "$spec" ;;
	resume2292) py "$drivers/measure_resume.py" "$launcher" 2292 fullscreen ;;
	codemode) py "$drivers/codemode.py" --calls 4,20 --rounds 1 --max-workers 51 --build "$spec" ;;
	replay101) py "$drivers/replay.py" --tls --rounds 1 --turns 101 --build "$spec" ;;
	restored6000) py "$drivers/resumed.py" --entries 6000 --sentences 2 --rounds 1 --build "$spec" ;;
	*) echo "unknown workload $s" >&2; exit 2 ;;
	esac > "$GCLOG_DIR/driver.out" 2> "$GCLOG_DIR/driver.err" || echo "$s: driver failed (see $GCLOG_DIR/driver.err)" >&2
done
