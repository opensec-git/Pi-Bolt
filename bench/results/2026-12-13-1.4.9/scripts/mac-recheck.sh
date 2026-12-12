#!/bin/bash
# macOS recheck: post-answer idle over 60 s instead of 15 s (instructions), 1.4.1 against 1.4.9, orders alternating; 1.4.1 with
# the declared copy of opensec-pi-todo; then the correctness smoke of the 1.4.9 build (tests/pi/run.sh).
F=/private/tmp/claude-501/b149; R=$(cd "$(dirname "$0")/../../../.." && pwd); D=$R/bench/results/2026-12-10-1.4.1/drivers
unset TERM_PROGRAM TERM_PROGRAM_VERSION
export TMPDIR=${MAC_TMP:?set MAC_TMP to an empty folder}
A=$F/141/pi-bolt-darwin-arm64/pi; C=$F/out/149/pi
O=$F/res/$1; mkdir -p $O
note() { echo "=== $(date "+%F %T") load $(sysctl -n vm.loadavg | tr -d '{}' | xargs) $*" | tee -a $O/progress.txt; }
for r in 0 1 2; do note "idle, 60 s, 2 rounds, order $r"
	if [ $((r % 2)) = 0 ]; then bs="--build 1.4.1=$A --build 1.4.9=$C"; else bs="--build 1.4.9=$C --build 1.4.1=$A"; fi
	python3 -I $D/idle.py $bs --rounds 2 --seconds 60 >> $O/idle60.txt 2>&1
done
# 1.4.1 with the copy of opensec-pi-todo that declares read-only messages (1.4.1 has no such declaration), against 1.4.9 with
# the same copy, 5 rounds, as the ext step of mac-run-extras.sh.
for r in 0 1 2 3 4; do note "opensec-pi-todo declared read-only, 1.4.1 and 1.4.9, 50 prompts, round $r"
	if [ $((r % 2)) = 0 ]; then v=("1.4.1 $A" "1.4.9 $C"); else v=("1.4.9 $C" "1.4.1 $A"); fi
	for x in "${v[@]}"; do set -- $x
		python3 $R/bench/long_session.py --build "$1/todo-ro=$2" --package $F/trees/ext/opensec-pi-todo-ro --prompts 50 --every 10 --out $O/ext-todo.jsonl >> $O/ext-todo.txt 2>&1
	done
done
note "tests/pi/run.sh on 1.4.9"
(cd $R && tests/pi/run.sh $C) > $O/tests-pi-run.txt 2>&1; echo "exit $?" >> $O/tests-pi-run.txt
note done
