#!/bin/bash
# The added rows on Linux: the published 1.0.0 and 1.4.1 archives and 1.4.9, builds interleaved, order alternating.
# Usage: linux-run-extras.sh OUT [STEP...]   steps: editor quit turn long ext extstart search searchmem (default: all)
# (searchmem: 1.4.1 and 1.4.9 only)
W=/home/contactus_opensec_in/w142-bench149; B=$W/src/bench; H=$B/results/2026-12-13-1.4.9/scripts
export TMPDIR=$W/tmp PATH=$W/bin:$PATH DRIVERS=$B/results/2026-12-10-1.4.1/drivers
V0=$W/rel100/pi-bolt-linux-x64/pi; A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/149/pi-start
EXTS=$W/ext/opensec-pi-subagents,$W/ext/opensec-pi-todo
O=$W/res/$1; shift; mkdir -p $O
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(editor quit turn long ext extstart search searchmem)
note() { echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) $*" | tee -a $O/progress.txt; }
# The three builds in order r of the six.
perm() { case $(($1 % 6)) in
	0) echo "1.0.0=$V0 1.4.1=$A 1.4.9=$C" ;; 1) echo "1.4.9=$C 1.4.1=$A 1.0.0=$V0" ;; 2) echo "1.4.1=$A 1.4.9=$C 1.0.0=$V0" ;;
	3) echo "1.0.0=$V0 1.4.9=$C 1.4.1=$A" ;; 4) echo "1.4.9=$C 1.0.0=$V0 1.4.1=$A" ;; 5) echo "1.4.1=$A 1.0.0=$V0 1.4.9=$C" ;; esac; }
bargs() { for b in $(perm $1); do echo --build $b; done; }
for step in "${steps[@]}"; do case $step in
editor)
	for r in 0 1 2 3 4 5; do note "editor keys, 1,000 and 3,000 lines, round $r"
		python3 $B/editor_keys.py $(bargs $r) --lines 1000,3000 --keys 30 --rounds 1 --json $O/editor-keys.jsonl >> $O/editor-keys.txt 2>&1
	done ;;
quit)
	for r in 0 1 2 3 4 5 6 7 8 9 10 11; do note "quit, new session and 2,292 entries, round $r"
		for b in $(perm $r); do for e in 0 2292; do
			python3 $B/results/2026-12-12-cpu/drivers/resume_quit.py ${b#*=} $e fullscreen 1 | sed "s/^/${b%%=*} /" >> $O/quit.txt
		done; done
	done ;;
turn)
	for r in 0 1 2 3; do note "turn cost at 1,000 and 4,000 turns, round $r"
		python3 $B/turn_cost.py $(bargs $r) --turns 1000,4000 --mode rpc,tui,fullscreen --pace-ms 2 --prompts 4 --rounds 1 --out $O/turn.jsonl >> $O/turn.txt 2>&1
	done ;;
long)
	note "long session, 100 prompts, 6 rounds"
	bash $B/memory/compare.sh $O/long.jsonl 6 1.0.0=$V0 1.4.1=$A 1.4.9=$C -- --scenario long --prompts 100 --every 20 2>> $O/long.txt ;;
ext)
	[ -d $W/ext/opensec-pi-todo-ro ] || bash $H/make-readonly-copy.sh $W/ext/opensec-pi-todo $W/ext/opensec-pi-todo-ro > $O/readonly-copy.diff
	for r in 0 1 2 3 4; do note "opensec-pi-todo, 50 prompts, round $r"
		v=("1.0.0 $V0 todo" "1.4.1 $A todo" "1.4.9 $C todo" "1.4.9 $C todo-ro" "1.4.9 $C none")
		[ $((r % 2)) = 1 ] && v=("1.4.9 $C none" "1.4.9 $C todo-ro" "1.4.9 $C todo" "1.4.1 $A todo" "1.0.0 $V0 todo")
		for x in "${v[@]}"; do set -- $x
			pk=(); case $3 in todo) pk=(--package $W/ext/opensec-pi-todo) ;; todo-ro) pk=(--package $W/ext/opensec-pi-todo-ro) ;; esac
			python3 $B/long_session.py --build "$1/$3=$2" "${pk[@]}" --prompts 50 --every 10 --out $O/ext-todo.jsonl >> $O/ext-todo.txt 2>&1
		done
	done ;;
extstart)
	note "extensions, 1st, 2nd and 3rd start in a new home, 12 runs"
	EXT=$EXTS python3 $H/ext_starts.py --build 1.0.0=$V0 --build 1.4.1=$A --build 1.4.9=$C --runs 12 --starts 3 >> $O/ext-starts.jsonl 2>> $O/ext-starts.err ;;
search)
	for t in pibolt linux; do for r in 0 1; do
		bs="$(bargs $r)"
		note "search corpus $t warm, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-warm.jsonl $bs --repeat 3 --rounds 1) >> $O/search.txt 2>&1
		note "search corpus $t cold, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-cold.jsonl $bs --repeat 2 --rounds 1 --cold) >> $O/search.txt 2>&1
		note "search corpus $t fresh process, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-fresh.jsonl $bs --repeat 1 --session-calls 1 --rounds 2) >> $O/search.txt 2>&1
	done; done ;;
searchmem)
	note "search memory, kernel tree (26 calls x 3)"
	python3 $H/search_memory.py --bench $B --build 1.4.1=$A --build 1.4.9=$C --tree $W/trees/linux --corpus $B/search-corpus/linux.json --repeat 3 --rounds 6 --out $O/search-memory.jsonl >> $O/search-memory.txt 2>&1
	note "search memory, Pi-Bolt repository (83 calls)"
	python3 $H/search_memory.py --bench $B --build 1.4.1=$A --build 1.4.9=$C --tree $W/trees/pibolt --corpus $B/search-corpus/pibolt.json --repeat 1 --rounds 6 --out $O/search-memory.jsonl >> $O/search-memory.txt 2>&1 ;;
*) echo "unknown step $step"; exit 2 ;;
esac; done
note done
echo EXTRAS-DONE
