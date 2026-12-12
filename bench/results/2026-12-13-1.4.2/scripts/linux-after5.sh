#!/bin/bash
# Search memory follow-up (kernel tree): longer holds (do the workers end, does memory come back), and both builds pinned to
# one CPU (no search workers: what the kept walks and the rest keep).
W=/home/contactus_opensec_in/w142-final; B=$W/cand/bench
export TMPDIR=$W/tmp PATH=$W/bin:$PATH
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/cand/pi-start
while pgrep -f after4.sh >/dev/null; do sleep 30; done
O=$W/res/recheck
echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) search memory, kernel, holds to 120 s" >> $O/progress.txt
python3 $W/search_memory.py --bench $B --build 1.4.1=$A --build candidate=$C --tree $W/trees/linux --corpus $B/search-corpus/linux.json --repeat 3 --rounds 4 --hold-at 1,35,60,120 --out $O/search-memory-long-hold.jsonl >> $O/search-memory.txt 2>&1
echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) search memory, kernel, one CPU (no workers)" >> $O/progress.txt
python3 $W/search_memory.py --bench $B --build "1.4.1=taskset -c 45 $A" --build "candidate=taskset -c 45 $C" --tree $W/trees/linux --corpus $B/search-corpus/linux.json --repeat 3 --rounds 4 --hold-at 1,35 --out $O/search-memory-1cpu.jsonl >> $O/search-memory.txt 2>&1
echo AFTER5-DONE >> $O/progress.txt
