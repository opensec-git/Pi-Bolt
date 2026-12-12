#!/bin/bash
# The added rows on macOS: the published 1.0.0 and 1.4.1 archives and 1.4.9, builds interleaved, order alternating.
# Usage: mac-run-extras.sh OUT [STEP...]   steps: editor quit turn long ext extstart search (default: all)
F=/private/tmp/claude-501/b149; B=$(cd "$(dirname "$0")/../../.." && pwd); H=$B/results/2026-12-13-1.4.9/scripts
unset TERM_PROGRAM TERM_PROGRAM_VERSION
export TMPDIR=${MAC_TMP:?set MAC_TMP to an empty folder} DRIVERS=$B/results/2026-12-10-1.4.1/drivers
V0=$F/100/pi-bolt-darwin-arm64/pi; A=$F/141/pi-bolt-darwin-arm64/pi; C=$F/out/149/pi
EXTS=$F/trees/ext/opensec-pi-subagents,$F/trees/ext/opensec-pi-todo
O=$F/res/$1; shift; mkdir -p $O
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(editor quit turn long ext extstart search)
note() { echo "=== $(date "+%F %T") load $(sysctl -n vm.loadavg | tr -d '{}' | xargs) $*" | tee -a $O/progress.txt; }
perm() { case $(($1 % 6)) in
	0) echo "1.0.0=$V0 1.4.1=$A 1.4.9=$C" ;; 1) echo "1.4.9=$C 1.4.1=$A 1.0.0=$V0" ;; 2) echo "1.4.1=$A 1.4.9=$C 1.0.0=$V0" ;;
	3) echo "1.0.0=$V0 1.4.9=$C 1.4.1=$A" ;; 4) echo "1.4.9=$C 1.0.0=$V0 1.4.1=$A" ;; 5) echo "1.4.1=$A 1.0.0=$V0 1.4.9=$C" ;; esac; }
bargs() { for b in $(perm $1); do echo --build $b; done; }
for step in "${steps[@]}"; do case $step in
editor)
	for r in 0 1 2 3 4 5; do note "editor keys, 1,000 lines, round $r"
		python3 $B/editor_keys.py $(bargs $r) --lines 1000 --keys 20 --rounds 1 --json $O/editor-keys.jsonl >> $O/editor-keys.txt 2>&1
	done ;;
quit)
	for r in 0 1 2 3 4 5; do note "quit, new session and 2,292 entries, round $r"
		for b in $(perm $r); do for e in 0 2292; do
			python3 $B/results/2026-12-12-cpu/drivers/resume_quit.py ${b#*=} $e fullscreen 1 | sed "s/^/${b%%=*} /" >> $O/quit.txt
		done; done
	done ;;
turn)
	for r in 0 1; do note "turn cost at 1,000 and 4,000 turns (RPC and fullscreen), round $r"
		python3 $B/turn_cost.py $(bargs $r) --turns 1000,4000 --mode rpc,fullscreen --pace-ms 2 --prompts 4 --rounds 1 --out $O/turn.jsonl >> $O/turn.txt 2>&1
	done ;;
long)
	note "long session, 100 prompts, 4 rounds"
	bash $B/memory/compare.sh $O/long.jsonl 4 1.0.0=$V0 1.4.1=$A 1.4.9=$C -- --scenario long --prompts 100 --every 20 2>> $O/long.txt ;;
ext)
	[ -d $F/trees/ext/opensec-pi-todo-ro ] || bash $H/make-readonly-copy.sh $F/trees/ext/opensec-pi-todo $F/trees/ext/opensec-pi-todo-ro > $O/readonly-copy.diff
	for r in 0 1 2 3 4; do note "opensec-pi-todo, 50 prompts, round $r"
		v=("1.0.0 $V0 todo" "1.4.1 $A todo" "1.4.9 $C todo" "1.4.9 $C todo-ro" "1.4.9 $C none")
		[ $((r % 2)) = 1 ] && v=("1.4.9 $C none" "1.4.9 $C todo-ro" "1.4.9 $C todo" "1.4.1 $A todo" "1.0.0 $V0 todo")
		for x in "${v[@]}"; do set -- $x
			pk=(); case $3 in todo) pk=(--package $F/trees/ext/opensec-pi-todo) ;; todo-ro) pk=(--package $F/trees/ext/opensec-pi-todo-ro) ;; esac
			python3 $B/long_session.py --build "$1/$3=$2" "${pk[@]}" --prompts 50 --every 10 --out $O/ext-todo.jsonl >> $O/ext-todo.txt 2>&1
		done
	done ;;
extstart)
	note "extensions, 1st, 2nd and 3rd start in a new home, 8 runs"
	EXT=$EXTS python3 $H/ext_starts.py --build 1.0.0=$V0 --build 1.4.1=$A --build 1.4.9=$C --runs 8 --starts 3 >> $O/ext-starts.jsonl 2>> $O/ext-starts.err ;;
search)
	for r in 0 1; do
		note "search corpus pibolt warm, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $F/trees/pibolt --corpus bench/search-corpus/pibolt.json --out $O/search-pibolt-warm.jsonl $(bargs $r) --repeat 3 --rounds 1) >> $O/search.txt 2>&1
		note "search corpus pibolt fresh process, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $F/trees/pibolt --corpus bench/search-corpus/pibolt.json --out $O/search-pibolt-fresh.jsonl $(bargs $r) --repeat 1 --session-calls 1 --rounds 1) >> $O/search.txt 2>&1
	done ;;
*) echo "unknown step $step"; exit 2 ;;
esac; done
note done
echo EXTRAS-DONE
