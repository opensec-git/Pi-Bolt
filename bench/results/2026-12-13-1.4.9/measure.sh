#!/usr/bin/env bash
# Measures two or three Pi-Bolt builds against each other with the drivers in ../2026-12-10-1.4.1/drivers/ and writes the raw
# results to a folder. The 1.4.2 round's measure.sh (../2026-12-13-1.4.2), which is the 1.4.1 round's with scripts/replay.py
# recording each build's own reference (Pi 1.10.0's requests differ from Pi 1.9.0's). One change: it also takes three builds,
# and then orders them as the three-build rounds did (../2026-11-28-1.3.2/measure.sh): the drivers that take the order from the
# command line run once per rotation (A B C, B C A, C A B), benchmark.py 4 runs per rotation, long_answer.py and
# measure_resume.py once per order of the six.
# summarize.py turns that folder (one per OS) into the tables of README.md.
#
# Usage: measure.sh A B [C] OUT [STEP...]
#   A, B, C   a build: its launcher (`pi`, or `pi-start` on Linux x86-64), or the folder of an extracted release archive
#             (then `pi-start` if it has one, else `pi`). A is the oldest, the last the candidate
#   OUT       the folder for the raw results (created; results are appended to files already there)
#   STEP      any of: startup modes session restored idle special grep bigtree codemode standard (default: all, in that
#             order);
#             extensions runs only the "typical home with extensions" row of standard
# Environment:
#   NAMES  the builds' names in the results, separated by commas (default 1.4.0,1.4.1; summarize.py reads them from
#          builds.txt, the first is the baseline)
#   PREVIEW_SKIP  a build's name that the nested edit preview (step special) leaves out: its record subscribes to a subagent
#          over RPC (subagent_subscribe), which 1.0.0 answers with an error
#   EXT    extensions for the "typical home with extensions" row: unpacked npm packages, separated by commas, for example
#          the folders `npm pack opensec-pi-subagents opensec-pi-todo` gives once extracted. Without it that row is skipped.
#          Keep them outside a checkout of this repository: with its node_modules above them, the extensions' imports
#          resolve to the packages there, and the row measures loading those.
#   GREP_TREE  the source tree the grep step searches, for example `git archive <commit> packages | tar -x -C DIR` (DIR).
#              Without it that step is skipped.
#   BIG_TREE   the large tree the bigtree step searches with grep and find, for example a checkout with its node_modules,
#              without .git and .gitignore files (DIR). Without it that step is skipped.
#
# Order: the drivers that take the builds' order from the command line (all but empty.py and answer.py, which go through
# every order themselves) run three times, in the orders A B, B A, A B, so that every build has as many runs as in the
# three-build rounds (2026-11-28); each of those drivers reverses the order every other round, so each call is balanced.
# benchmark.py, which keeps the order it is given, runs four times with 3 runs each, in the orders A B, B A, A B, B A.
# long_answer.py and measure_resume.py run six times, the two orders in turn.
#
# Every workload talks to a fake model on 127.0.0.1. Nothing is sent to a real provider. Needs python3 and openssl; tmux is
# not used. About an hour on an M5 Mac; longer on a loaded machine.
#
# Example, on the official archives and a local build:
#   EXT=ext/opensec-pi-subagents,ext/opensec-pi-todo ./measure.sh 140/pi-bolt-darwin-arm64 b141 mac
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
drivers="$here/../2026-12-10-1.4.1/drivers"
[ $# -ge 3 ] || { sed -n '2,25p' "$0"; exit 2; }

launcher() {
	local p="$1"
	if [ -d "$p" ]; then
		if [ -x "$p/pi-start" ]; then p="$p/pi-start"; else p="$p/pi"; fi
	fi
	[ -x "$p" ] || { echo "measure.sh: $1: no executable Pi launcher" >&2; exit 2; }
	case "$p" in *[[:space:]]*) echo "measure.sh: $p: a path with spaces" >&2; exit 2 ;; esac
	(cd "$(dirname "$p")" && echo "$PWD/$(basename "$p")")
}

IFS=, read -r -a names <<< "${NAMES:-1.4.0,1.4.1}"
nb=${#names[@]}
[ "$nb" = 2 ] || [ "$nb" = 3 ] || { echo "measure.sh: NAMES needs two or three names" >&2; exit 2; }
[ $# -ge $((nb + 1)) ] || { echo "measure.sh: $nb builds and OUT expected" >&2; exit 2; }
paths=(); for ((i = 1; i <= nb; i++)); do paths+=("$(launcher "${!i}")"); done
o=$((nb + 1)); mkdir -p "${!o}"; out="$(cd "${!o}" && pwd)"
shift $o
steps=("$@")
[ ${#steps[@]} -gt 0 ] || steps=(startup modes session restored idle special grep bigtree codemode standard)
specs=(); for ((i = 0; i < nb; i++)); do specs+=("${names[$i]}=${paths[$i]}"); done

# --build arguments for the builds in the order given by indices into specs.
order() { local i; for i in "$@"; do printf '%s\0' --build "${specs[$i]}"; done; }
if [ "$nb" = 3 ]; then
	rotations=("0 1 2" "1 2 0" "2 0 1")
	permutations=("0 1 2" "2 1 0" "1 2 0" "0 2 1" "2 0 1" "1 0 2")
	builds=(); while IFS= read -r -d '' a; do builds+=("$a"); done < <(order 0 1 2)
else
	rotations=("0 1" "1 0" "0 1")
	permutations=("0 1" "1 0" "0 1" "1 0" "0 1" "1 0")
	builds=(); while IFS= read -r -d '' a; do builds+=("$a"); done < <(order 0 1)
fi

# A home of its own, as the drivers make their own Pi homes: nothing is read from or written to the real ~/.pi.
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch"

sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
note() { echo "=== $(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$out/progress.txt" >&2; }
load() { if [ "$(uname)" = Darwin ]; then sysctl -n vm.loadavg | tr -d '{}' | xargs; else cut -d' ' -f1-3 /proc/loadavg; fi; }

{
	echo "date: $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
	echo "host: $(uname -srm)"
	if [ "$(uname)" = Darwin ]; then
		echo "cpu: $(sysctl -n machdep.cpu.brand_string), $(sysctl -n hw.ncpu) cores, $(( $(sysctl -n hw.memsize) / 1073741824 )) GB"
		echo "power: $(pmset -g batt | sed -n 's/^Now drawing from //p' | tr -d "'")"
	else
		echo "cpu: $(sed -n 's/^model name[[:space:]]*: //p' /proc/cpuinfo | head -1), $(nproc) threads"
	fi
	echo "load: $(load)"
	for b in "${specs[@]}"; do
		name="${b%%=*}"; path="${b#*=}"; dir="$(dirname "$path")"
		echo "build $name: $path"
		echo "  version: $("$path" --version </dev/null 2>&1 | head -1)"
		for f in pi pi-bin pi-start; do [ -f "$dir/$f" ] && echo "  sha256 $f: $(sum "$dir/$f" | cut -d' ' -f1)"; done
	done
	echo "steps: ${steps[*]}"
} >> "$out/builds.txt"

py() { python3 -I "$@"; }

# Runs a driver once per order in rotations: per_rotation SCRIPT [ARG...] (the --build arguments come first).
per_rotation() {
	local r b
	for r in "${rotations[@]}"; do
		b=(); while IFS= read -r -d '' a; do b+=("$a"); done < <(order $r)
		py "$@" "${b[@]}"
	done
}

# The same, in the orders A B, B A, A B, B A (for benchmark.py, which does not alternate the order itself).
per_pair_order() {
	local r b
	for r in "0 1" "1 0" "0 1" "1 0"; do
		b=(); while IFS= read -r -d '' a; do b+=("$a"); done < <(order $r)
		py "$@" "${b[@]}"
	done
}

# benchmark.py in one home (blank, realistic or extensions), 3 runs per call, 12 in all.
bench_home() {
	local args=(--runs $((nb == 3 ? 4 : 3)) --scenarios startup,headless,interactive --baseline "${names[0]}")
	case $1 in
	blank) ;;
	realistic) args+=(--home realistic) ;;
	extensions)
		if [ -z "${EXT:-}" ]; then note "standard: no EXT, skipping the typical home with extensions"; return; fi
		args+=(--home realistic --home-extensions "$EXT") ;;
	esac
	if [ "$nb" = 3 ]; then
		note "standard: benchmark.py, $1 home, 4 runs per rotation"
		per_rotation "$drivers/benchmark.py" "${args[@]}" --out "$out/standard-$1.jsonl" >> "$out/standard-$1.txt" 2>&1
		return
	fi
	note "standard: benchmark.py, $1 home, 3 runs in each of 4 orders"
	per_pair_order "$drivers/benchmark.py" "${args[@]}" --out "$out/standard-$1.jsonl" >> "$out/standard-$1.txt" 2>&1
}

for step in "${steps[@]}"; do
	note "load $(load)"
	case "$step" in
	startup)
		note "startup: blank home, launch to visible typing, 30 rounds"
		py "$drivers/empty.py" "${builds[@]}" --rounds 30 >> "$out/startup.jsonl" ;;
	modes)
		note "modes: headless, RPC and TUI single answer, 12 rounds"
		py "$drivers/answer.py" "${builds[@]}" --rounds 12 >> "$out/modes.jsonl" ;;
	session)
		note "session: 101 interactive tool prompts over HTTPS, 6 rounds, rotating order"
		py "$here/scripts/replay.py" "${builds[@]}" --tls --rotate-order --rounds 6 --turns 101 >> "$out/session.jsonl" 2>> "$out/session.log" ;;
	restored)
		note "restored: 6,000 restored messages in RPC, 2 rounds per rotation"
		per_rotation "$drivers/resumed.py" --entries 6000 --sentences 2 --rounds 2 >> "$out/restored.jsonl" ;;
	idle)
		note "idle: post-answer idle CPU and memory, 4 rounds of 15 s per rotation"
		per_rotation "$drivers/idle.py" --rounds 4 --seconds 15 >> "$out/idle.txt" ;;
	special)
		note "special: get_entries / get_session_stats on 12,000 entries, 2 rounds per rotation"
		per_rotation "$drivers/rpc.py" --rounds 2 >> "$out/special-rpc.jsonl"
		note "special: tree search, linear and branched, 2 rounds per rotation"
		per_rotation "$drivers/tree_filter.py" --rounds 2 >> "$out/special-tree.jsonl"
		note "special: 8 Mi and 32 Mi nested edit preview, 6 pairs per rotation${PREVIEW_SKIP:+ (without $PREVIEW_SKIP)}"
		if [ -n "${PREVIEW_SKIP:-}" ]; then
			# nested.py's record needs the subagent_subscribe RPC command, which a build before it lacks: the builds but that
			# one, in the two-build orders.
			keep=(); for ((i = 0; i < nb; i++)); do [ "${names[$i]}" = "$PREVIEW_SKIP" ] || keep+=("$i"); done
			for r in "${keep[0]} ${keep[1]}" "${keep[1]} ${keep[0]}" "${keep[0]} ${keep[1]}"; do
				b=(); while IFS= read -r -d '' a; do b+=("$a"); done < <(order $r)
				py "$drivers/nested.py" "${b[@]}" >> "$out/special-preview.jsonl"
			done
		else
			per_rotation "$drivers/nested.py" >> "$out/special-preview.jsonl"
		fi ;;
	grep)
		if [ -z "${GREP_TREE:-}" ]; then note "grep: no GREP_TREE, skipping"; continue; fi
		note "grep: 7 searches with the grep tool over $GREP_TREE, 12 rounds"
		echo "grep tree: $GREP_TREE, $(find "$GREP_TREE" -type f | wc -l | tr -d ' ') files" >> "$out/builds.txt"
		py "$drivers/grep_tree.py" "${builds[@]}" --tree "$GREP_TREE" --rounds 12 >> "$out/grep.jsonl" ;;
	bigtree)
		if [ -z "${BIG_TREE:-}" ]; then note "bigtree: no BIG_TREE, skipping"; continue; fi
		note "bigtree: grep and find with their default limits over $BIG_TREE, 12 rounds each"
		echo "big tree: $BIG_TREE, $(find "$BIG_TREE" -type f | wc -l | tr -d ' ') files" >> "$out/builds.txt"
		py "$drivers/big_tree.py" "${builds[@]}" --tree "$BIG_TREE" --rounds 12 >> "$out/bigtree.jsonl" ;;
	codemode)
		note "codemode: 4 and 20 codemode calls at once, PI_CODEMODE_MAX_WORKERS=51, 6 rounds"
		py "$drivers/codemode.py" "${builds[@]}" --calls 4,20 --rounds 6 --max-workers 51 >> "$out/codemode.jsonl" ;;
	extensions) bench_home extensions ;;
	standard)
		for home in blank realistic extensions; do bench_home $home; done
		r=0
		for p in "${permutations[@]}"; do
			r=$((r + 1))
			note "standard: 60,000-character answer, order $r of 6"
			b=(); while IFS= read -r -d '' a; do b+=("$a"); done < <(order $p)
			py "$drivers/long_answer.py" "${b[@]}" --sizes 60000 >> "$out/standard-long-answer.txt"
		done
		r=0
		for p in "${permutations[@]}"; do
			r=$((r + 1))
			note "standard: resuming a 2,292-entry session in fullscreen, order $r of 6"
			for i in $p; do
				b="${specs[$i]}"
				record="$(py "$drivers/measure_resume.py" "${b#*=}" 2292 fullscreen)"
				echo "{\"build\": \"${b%%=*}\", \"round\": $r, \"record\": $record}" >> "$out/standard-resume.jsonl"
			done
		done ;;
	*) echo "measure.sh: unknown step $step" >&2; exit 2 ;;
	esac
done
note "load $(load)"
note "done"
