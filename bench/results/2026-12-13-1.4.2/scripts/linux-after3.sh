#!/bin/bash
# Recheck of /quit after 2,292 entries (bimodal in the extras pass): 12 rounds, both builds pinned to the same CPU.
W=/home/contactus_opensec_in/w142-final; B=$W/cand/bench
export TMPDIR=$W/tmp
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/cand/pi-start
while pgrep -f after2.sh >/dev/null; do sleep 30; done
O=$W/res/recheck
for r in $(seq 0 11); do
  echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) quit recheck pinned, round $r" >> $O/progress.txt
  if [ $((r % 2)) = 0 ]; then order="1.4.1=$A candidate=$C"; else order="candidate=$C 1.4.1=$A"; fi
  for b in $order; do
    taskset -c 33 python3 $B/results/2026-12-12-cpu/drivers/resume_quit.py ${b#*=} 2292 fullscreen 1 | sed "s/^/${b%%=*} /" >> $O/quit-pinned.txt
  done
done
echo AFTER3-DONE >> $O/progress.txt
