#!/bin/bash
# mac-run.sh OUT STEP...: 1.4.1 (published archive), base and new (TypeScript on the released 1.4.1 runtime), macOS.
S="/Volumes/T7 Shield 2/pibolt-w142/prerelease"; R=$HOME/Downloads/Pi-Bolt/w142/prerelease; B=$R/bench
export TMPDIR="$S/tmp"
A="$S/rel141/pi-bolt-darwin-arm64/pi"; BASE="$S/out/base/pi"; NEW="$S/out/new/pi"
O="$S/res/$1"; shift; mkdir -p "$O"
note() { echo "=== $(date "+%F %T") load $(sysctl -n vm.loadavg) $*" | tee -a "$O/progress.txt"; }
q() { printf '%q' "$1"; }
for step in "$@"; do case $step in
bigtree)
	note bigtree
	python3 $B/results/2026-12-10-1.4.1/drivers/big_tree.py --build "1.4.1=$(q "$A")" --build "base=$(q "$BASE")" --build "new=$(q "$NEW")" --tree "$S/trees/big" --rounds 12 >> "$O/bigtree.jsonl" 2>> "$O/bigtree.err" ;;
search)
	for r in 0 1; do
		if [ $r = 0 ]; then bs=(--build "1.4.1=$(q "$A")" --build "base=$(q "$BASE")" --build "new=$(q "$NEW")"); else bs=(--build "new=$(q "$NEW")" --build "base=$(q "$BASE")" --build "1.4.1=$(q "$A")"); fi
		note "search pibolt warm $r"
		(cd $R && python3 bench/search_bench.py --tree "$S/trees/pibolt" --corpus bench/search-corpus/pibolt.json --out "$O/search-pibolt-warm.jsonl" "${bs[@]}" --repeat 3 --rounds 1) >> "$O/search.txt" 2>&1
		note "search pibolt fresh $r"
		(cd $R && python3 bench/search_bench.py --tree "$S/trees/pibolt" --corpus bench/search-corpus/pibolt.json --out "$O/search-pibolt-fresh.jsonl" "${bs[@]}" --repeat 1 --session-calls 1 --rounds 1) >> "$O/search.txt" 2>&1
	done ;;
greptree)
	note "grep tool"
	python3 $B/results/2026-12-10-1.4.1/drivers/grep_tree.py --build "1.4.1=$(q "$A")" --build "base=$(q "$BASE")" --build "new=$(q "$NEW")" --tree "$S/trees/grep" --rounds 12 >> "$O/grep.jsonl" 2>> "$O/grep.err" ;;
kept)
	note kept
	python3 $B/results/2026-12-14-prerelease/scripts/kept_connection.py --build "base=$(q "$BASE")" --build "new=$(q "$NEW")" --rounds 4 >> "$O/kept-connection.jsonl" 2>> "$O/kept.err" ;;
tests)
	note "tests/pi/run.sh"; (cd $R && tests/pi/run.sh "$NEW") > "$O/run-sh.txt" 2>&1; echo "exit $?" >> "$O/run-sh.txt"
	note "tests/pi/libsystem.py"; (cd $R && python3 tests/pi/libsystem.py "$S/runtime/pi-bolt-runtime-darwin-arm64/bun") > "$O/libsystem.txt" 2>&1; echo "exit $?" >> "$O/libsystem.txt"
	note "tests/pi/compile.py"; (cd $R && python3 tests/pi/compile.py "$NEW" "$S/out/kit-new" "$S/runtime/pi-bolt-runtime-darwin-arm64/bun") > "$O/compile.txt" 2>&1; echo "exit $?" >> "$O/compile.txt" ;;
esac; done
note done
