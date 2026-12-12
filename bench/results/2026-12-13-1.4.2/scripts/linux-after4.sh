#!/bin/bash
# Recheck of the fullscreen /quit after 4,000 turns (turn_cost.py, quit only: 1 prompt, no warm-up), 10 rounds.
W=/home/contactus_opensec_in/w142-final; B=$W/cand/bench
export TMPDIR=$W/tmp
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/cand/pi-start
while pgrep -f after3.sh >/dev/null; do sleep 30; done
O=$W/res/recheck
echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) quit after 4,000 turns recheck" >> $O/progress.txt
python3 $B/turn_cost.py --build 1.4.1=$A --build candidate=$C --turns 4000 --mode fullscreen --pace-ms 2 --prompts 1 --warmup 1 --rounds 10 --out $O/turn-quit4000.jsonl >> $O/turn-quit4000.txt 2>&1
echo AFTER4-DONE >> $O/progress.txt
