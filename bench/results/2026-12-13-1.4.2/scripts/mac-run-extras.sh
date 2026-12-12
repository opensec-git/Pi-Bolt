#!/bin/bash
# The rows the w142 rounds added, on macOS: 1.4.1 (published archive) against the candidate's TypeScript on the 1.4.1 runtime.
# Usage: run-extras-mac.sh OUT [STEP...]   steps: editor quit turn long search (default: all)
F=/private/tmp/claude-501/fb/ssd; B=/Users/kushalkhemka/Downloads/Pi-Bolt/w142/rel/bench
unset TERM_PROGRAM TERM_PROGRAM_VERSION
export TMPDIR=/private/tmp/claude-501/fb/tmp
A=$F/141/pi-bolt-darwin-arm64/pi; C=$F/out/cand/pi
O=$F/res/$1; shift; mkdir -p $O
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(editor quit turn long search)
note() { echo "=== $(date "+%F %T") load $(sysctl -n vm.loadavg | tr -d '{}' | xargs) $*" | tee -a $O/progress.txt; }
pair() { if [ $(($1 % 2)) -eq 0 ]; then echo "1.4.1=$A candidate-ts=$C"; else echo "candidate-ts=$C 1.4.1=$A"; fi; }
for step in "${steps[@]}"; do case $step in
editor)
	for r in 0 1 2 3; do note "editor keys, 1,000 lines, round $r"
		args=(); for b in $(pair $r); do args+=(--build $b); done
		python3 $B/editor_keys.py "${args[@]}" --lines 1000 --keys 20 --rounds 1 --json $O/editor-keys.jsonl >> $O/editor-keys.txt 2>&1
	done ;;
quit)
	for r in 0 1 2 3 4 5; do note "quit, new session and 2,292 entries, round $r"
		for b in $(pair $r); do for e in 0 2292; do
			python3 $B/results/2026-12-12-cpu/drivers/resume_quit.py ${b#*=} $e fullscreen 1 | sed "s/^/${b%%=*} /" >> $O/quit.txt
		done; done
	done ;;
turn)
	note "turn cost at 10, 1,000, 4,000 turns (RPC and fullscreen)"
	python3 $B/turn_cost.py --build 1.4.1=$A --build candidate-ts=$C --turns 10,1000,4000 --mode rpc,fullscreen --pace-ms 2 --prompts 4 --rounds 2 --out $O/turn.jsonl >> $O/turn.txt 2>&1 ;;
long)
	note "long session, 100 prompts, 4 rounds"
	bash $B/memory/compare.sh $O/long.jsonl 4 1.4.1=$A candidate-ts=$C -- --scenario long --prompts 100 --every 20 2>> $O/long.txt ;;
search)
	for r in 0 1; do
		if [ $r = 0 ]; then bs="--build 1.4.1=$A --build candidate-ts=$C"; else bs="--build candidate-ts=$C --build 1.4.1=$A"; fi
		note "search corpus pibolt warm, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $F/trees/pibolt --corpus bench/search-corpus/pibolt.json --out $O/search-pibolt-warm.jsonl $bs --repeat 3 --rounds 1) >> $O/search.txt 2>&1
		note "search corpus pibolt fresh process, order $r"
		(cd $B/.. && python3 bench/search_bench.py --tree $F/trees/pibolt --corpus bench/search-corpus/pibolt.json --out $O/search-pibolt-fresh.jsonl $bs --repeat 1 --session-calls 1 --rounds 1) >> $O/search.txt 2>&1
	done ;;
*) echo "unknown step $step"; exit 2 ;;
esac; done
note done
echo EXTRAS-DONE
