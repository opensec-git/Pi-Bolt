#!/bin/bash
# Rechecks of the Linux rows slower than 1.4.1 in the first pass, 1.4.1 against 1.4.9 only, orders alternating.
# Usage: linux-recheck.sh OUT [STEP...]   steps: idle find todo threads (default: all)
# threads: the kernel corpus's memory run with the threads listed by name 1, 12 and 35 s after the last call, 2 runs per build
# todo: 1.4.1 with the copy of opensec-pi-todo that declares read-only messages (1.4.1 has no such declaration), against 1.4.9
# with the same copy, 5 rounds, as the ext step of linux-run-extras.sh
W=/home/contactus_opensec_in/w142-bench149; B=$W/src/bench; D=$B/results/2026-12-10-1.4.1/drivers
export TMPDIR=$W/tmp PATH=$W/bin:$PATH
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/149/pi-start
O=$W/res/$1; shift; mkdir -p $O
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(idle find todo threads)
note() { echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) $*" | tee -a $O/progress.txt; }
for step in "${steps[@]}"; do case $step in
idle)
	# Post-answer idle over 60 s instead of 15 s, with each thread's CPU: whether the extra idle CPU is one collection per
	# quiet period (it then shrinks per second with a longer wait) and on which thread it runs.
	for r in 0 1 2; do note "idle, 60 s, 2 rounds, order $r"
		if [ $((r % 2)) = 0 ]; then bs="--build 1.4.1=$A --build 1.4.9=$C"; else bs="--build 1.4.9=$C --build 1.4.1=$A"; fi
		python3 -I $D/idle.py $bs --rounds 2 --seconds 60 >> $O/idle60.txt 2>&1
	done ;;
find)
	for r in 0 1; do note "large tree grep and find, 12 rounds, order $r"
		if [ $r = 0 ]; then bs="--build 1.4.1=$A --build 1.4.9=$C"; else bs="--build 1.4.9=$C --build 1.4.1=$A"; fi
		python3 -I $D/big_tree.py $bs --tree $W/trees/big --rounds 12 >> $O/bigtree.jsonl
	done ;;
todo)
	for r in 0 1 2 3 4; do note "opensec-pi-todo declared read-only, 1.4.1 and 1.4.9, 50 prompts, round $r"
		if [ $((r % 2)) = 0 ]; then v=("1.4.1 $A" "1.4.9 $C"); else v=("1.4.9 $C" "1.4.1 $A"); fi
		for x in "${v[@]}"; do set -- $x
			python3 $B/long_session.py --build "$1/todo-ro=$2" --package $W/ext/opensec-pi-todo-ro --prompts 50 --every 10 --out $O/ext-todo.jsonl >> $O/ext-todo.txt 2>&1
		done
	done ;;
threads)
	note "search memory, kernel tree, threads by name"
	python3 $B/results/2026-12-13-1.4.9/scripts/search_memory.py --bench $B --build 1.4.1=$A --build 1.4.9=$C --tree $W/trees/linux --corpus $B/search-corpus/linux.json --repeat 3 --rounds 2 --thread-names --out $O/search-memory-threads.jsonl >> $O/search-memory-threads.txt 2>&1 ;;
*) echo "unknown step $step"; exit 2 ;;
esac; done
note done
echo RECHECK-DONE
