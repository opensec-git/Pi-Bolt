#!/bin/bash
# After the extras: big-tree rechecks, then the correctness smoke on the candidate build.
W=/home/contactus_opensec_in/w142-final; D=$W/cand/bench/results/2026-12-10-1.4.1/drivers
export TMPDIR=$W/tmp PATH=$W/bin:$PATH
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/cand/pi-start
while pgrep -f chain.sh >/dev/null; do sleep 30; done
O=$W/res/recheck; mkdir -p $O
note() { echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) $*" | tee -a $O/progress.txt; }
note "bigtree recheck, 24 rounds"
python3 -I $D/big_tree.py --build 1.4.1=$A --build candidate=$C --tree $W/trees/big --rounds 24 >> $O/bigtree.jsonl
note "bigtree, both pinned to one CPU (no search workers), 12 rounds"
python3 -I $D/big_tree.py --build "1.4.1=taskset -c 41 $A" --build "candidate=taskset -c 41 $C" --tree $W/trees/big --rounds 12 >> $O/bigtree-1cpu.jsonl
C2=$W/res/smoke; mkdir -p $C2
note "tests/pi/run.sh"
(cd $W/cand && timeout 1800 tests/pi/run.sh $W/out/cand/pi) > $C2/tests-pi-run.txt 2>&1; echo "exit $?" >> $C2/tests-pi-run.txt
note "tests/pi/compile.py"
(cd $W/cand && timeout 3600 python3 tests/pi/compile.py $W/out/cand/pi $W/out/kit-cand $W/rt/bun) > $C2/tests-pi-compile.txt 2>&1; echo "exit $?" >> $C2/tests-pi-compile.txt
note "e2e_tools"
(cd $W/cand && timeout 1800 python3 bench/e2e_tools.py --reference stock=$W/out/stock/pi --build candidate=$C) > $C2/e2e-tools.txt 2>&1; echo "exit $?" >> $C2/e2e-tools.txt
note "e2e_screen"
(cd $W/cand && timeout 1800 python3 bench/e2e_screen.py --reference stock=$W/out/stock/pi --build candidate=$C) > $C2/e2e-screen.txt 2>&1; echo "exit $?" >> $C2/e2e-screen.txt
note "e2e_fullscreen"
(cd $W/cand && timeout 1800 python3 bench/e2e_fullscreen.py --build candidate=$C) > $C2/e2e-fullscreen.txt 2>&1; echo "exit $?" >> $C2/e2e-fullscreen.txt
note "done"
echo AFTER-DONE >> $O/progress.txt
