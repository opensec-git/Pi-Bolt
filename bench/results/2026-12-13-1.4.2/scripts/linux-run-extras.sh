#!/bin/bash
# The rows the w142 rounds added, 1.4.1 (published archive) against the candidate, builds interleaved, order alternating.
# Usage: run-extras.sh OUT [STEP...]   steps: editor quit turn long search searchmem (default: all)
W=/home/contactus_opensec_in/w142-final; B=$W/cand/bench
export TMPDIR=$W/tmp PATH=$W/bin:$PATH
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/cand/pi-start; RG=$W/out/rgpath/pi-start
O=$W/res/$1; shift; mkdir -p $O
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(editor quit turn long search searchmem)
note() { echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) $*" | tee -a $O/progress.txt; }
pair() { if [ $(($1 % 2)) -eq 0 ]; then echo "1.4.1=$A candidate=$C"; else echo "candidate=$C 1.4.1=$A"; fi; }
for step in "${steps[@]}"; do case $step in
editor)
	for r in 0 1 2 3 4 5; do note "editor keys, 1,000 and 3,000 lines, round $r"
		args=(); for b in $(pair $r); do args+=(--build $b); done
		python3 $B/editor_keys.py "${args[@]}" --lines 1000,3000 --keys 30 --rounds 1 --json $O/editor-keys.jsonl >> $O/editor-keys.txt 2>&1
	done ;;
quit)
	for r in 0 1 2 3 4 5 6 7 8 9 10 11; do note "quit, new session and 2,292 entries, round $r"
		for b in $(pair $r); do for e in 0 2292; do
			python3 $B/results/2026-12-12-cpu/drivers/resume_quit.py ${b#*=} $e fullscreen 1 | sed "s/^/${b%%=*} /" >> $O/quit.txt
		done; done
	done ;;
turn)
	note "turn cost at 10, 1,000, 4,000 turns"
	python3 $B/turn_cost.py --build 1.4.1=$A --build candidate=$C --turns 10,1000,4000 --mode rpc,tui,fullscreen --pace-ms 2 --prompts 4 --rounds 4 --out $O/turn.jsonl >> $O/turn.txt 2>&1 ;;
long)
	note "long session, 100 prompts, 6 rounds"
	bash $B/memory/compare.sh $O/long.jsonl 6 1.4.1=$A candidate=$C -- --scenario long --prompts 100 --every 20 2>> $O/long.txt ;;
search)
	for t in pibolt linux; do for r in 0 1; do
		if [ $r = 0 ]; then bs="--build 1.4.1=$A --build candidate=$C --build rg=$RG"; else bs="--build rg=$RG --build candidate=$C --build 1.4.1=$A"; fi
		note "search corpus $t warm, order $r"
		(cd $B/.. && nice -n 0 python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-warm.jsonl $bs --repeat 3 --rounds 1) >> $O/search.txt 2>&1
		note "search corpus $t cold, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-cold.jsonl $bs --repeat 2 --rounds 1 --cold) >> $O/search.txt 2>&1
		note "search corpus $t fresh process, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-fresh.jsonl $bs --repeat 1 --session-calls 1 --rounds 2) >> $O/search.txt 2>&1
	done; done
	for r in 0 1 2; do
		if [ $((r % 2)) = 0 ]; then bs="--build 1.4.1=$A --build candidate=$C --build rg=$RG"; else bs="--build rg=$RG --build candidate=$C --build 1.4.1=$A"; fi
		note "search corpus fd warm, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $W/trees/fd --corpus bench/search-corpus/fd.json --out $O/search-fd-warm.jsonl $bs --repeat 3 --rounds 1) >> $O/search.txt 2>&1
	done ;;
searchmem)
	note "search memory, kernel tree (26 calls x 3)"
	python3 $W/search_memory.py --bench $B --build 1.4.1=$A --build candidate=$C --tree $W/trees/linux --corpus $B/search-corpus/linux.json --repeat 3 --rounds 6 --out $O/search-memory.jsonl >> $O/search-memory.txt 2>&1
	note "search memory, Pi-Bolt repository (83 calls)"
	python3 $W/search_memory.py --bench $B --build 1.4.1=$A --build candidate=$C --tree $W/trees/pibolt --corpus $B/search-corpus/pibolt.json --repeat 1 --rounds 6 --out $O/search-memory.jsonl >> $O/search-memory.txt 2>&1 ;;
*) echo "unknown step $step"; exit 2 ;;
esac; done
note done
echo EXTRAS-DONE
