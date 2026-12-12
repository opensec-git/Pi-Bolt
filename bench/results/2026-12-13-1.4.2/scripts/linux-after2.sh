#!/bin/bash
# Recheck of the 60,000-character answer row (bimodal CPU in the main pass): 12 more orders, builds alternating.
W=/home/contactus_opensec_in/w142-final; D=$W/cand/bench/results/2026-12-10-1.4.1/drivers
export TMPDIR=$W/tmp
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/cand/pi-start
while pgrep -f after.sh >/dev/null; do sleep 30; done
O=$W/res/recheck
for r in $(seq 1 12); do
  echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) long answer recheck order $r" >> $O/progress.txt
  if [ $((r % 2)) = 1 ]; then b="--build 1.4.1=$A --build candidate=$C"; else b="--build candidate=$C --build 1.4.1=$A"; fi
  python3 -I $D/long_answer.py $b --sizes 60000 >> $O/long-answer.txt 2>&1
done
echo AFTER2-DONE >> $O/progress.txt
