#!/bin/bash
# run.sh OUT STEP...: 1.4.1 (published archive), base (release/1.4.2 TypeScript) and new (fix/pre-release TypeScript), both
# built on the released 1.4.1 runtime, builds interleaved. Steps: bigtree search searchmem kept smoke
W=/home/contactus_opensec_in/w142-prerelease; T=$W/tree; B=$T/bench
export TMPDIR=$W/tmp PATH=$W/bin:$PATH
A=$W/rel141/pi-bolt-linux-x64/pi-start; BASE=$W/out/base/pi-start; NEW=$W/out/new/pi-start
O=$W/res/$1; shift; mkdir -p $O
note() { echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) $*" | tee -a $O/progress.txt; }
for step in "$@"; do case $step in
bigtree)
	note "bigtree: grep function / find readme* over trees/big, 24 rounds"
	python3 $B/results/2026-12-10-1.4.1/drivers/big_tree.py --build 1.4.1=$A --build base=$BASE --build new=$NEW --tree $W/trees/big --rounds 24 >> $O/bigtree.jsonl 2>> $O/bigtree.err ;;
bigtree-pinned)
	note "bigtree pinned to one CPU, 12 rounds"
	taskset -c 5 python3 $B/results/2026-12-10-1.4.1/drivers/big_tree.py --build 1.4.1=$A --build base=$BASE --build new=$NEW --tree $W/trees/big --rounds 12 >> $O/bigtree-pinned.jsonl 2>> $O/bigtree.err ;;
search)
	for t in pibolt linux; do for r in 0 1; do
		if [ $r = 0 ]; then bs="--build 1.4.1=$A --build base=$BASE --build new=$NEW"; else bs="--build new=$NEW --build base=$BASE --build 1.4.1=$A"; fi
		note "search corpus $t warm, order $r"
		(cd $T && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-warm.jsonl $bs --repeat 3 --rounds 1) >> $O/search.txt 2>&1
		note "search corpus $t cold, order $r"
		(cd $T && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-cold.jsonl $bs --repeat 2 --rounds 1 --cold) >> $O/search.txt 2>&1
		note "search corpus $t fresh process, order $r"
		(cd $T && python3 bench/search_bench.py --tree $W/trees/$t --corpus bench/search-corpus/$t.json --out $O/search-$t-fresh.jsonl $bs --repeat 1 --session-calls 1 --rounds 2) >> $O/search.txt 2>&1
	done; done ;;
searchmem)
	note "search memory, kernel tree (26 calls x 3)"
	python3 $B/results/2026-12-13-1.4.2/scripts/search_memory.py --bench $B --build 1.4.1=$A --build base=$BASE --build new=$NEW --tree $W/trees/linux --corpus $B/search-corpus/linux.json --repeat 3 --rounds 6 --out $O/search-memory.jsonl >> $O/search-memory.txt 2>&1
	note "search memory, Pi-Bolt repository (83 calls)"
	python3 $B/results/2026-12-13-1.4.2/scripts/search_memory.py --bench $B --build 1.4.1=$A --build base=$BASE --build new=$NEW --tree $W/trees/pibolt --corpus $B/search-corpus/pibolt.json --repeat 1 --rounds 6 --out $O/search-memory.jsonl >> $O/search-memory.txt 2>&1 ;;
greptree)
	note "grep tool, 7 searches over trees/grep, 12 rounds"
	python3 $B/results/2026-12-10-1.4.1/drivers/grep_tree.py --build 1.4.1=$A --build base=$BASE --build new=$NEW --tree $W/trees/grep --rounds 12 >> $O/grep.jsonl 2>> $O/grep.err ;;
kept)
	note "kept connection reset, 8 rounds"
	python3 $B/results/2026-12-14-prerelease/scripts/kept_connection.py --build base=$BASE --build new=$NEW --rounds 8 >> $O/kept-connection.jsonl 2>> $O/kept-connection.err ;;
smoke)
	note "tests/pi/run.sh new"; (cd $T && tests/pi/run.sh $W/out/new/pi) > $O/run-sh.txt 2>&1; echo "exit $?" >> $O/run-sh.txt ;;
*) echo "unknown step $step"; exit 2 ;;
esac; done
note done
