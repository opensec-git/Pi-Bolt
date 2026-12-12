#!/bin/bash
# The 1.4.1 round measure.sh: published 1.4.1 linux-x64 archive against the candidate (release/1.4.2 645f29fcb on runtime dd88f5bf0c075b8d).
W=/home/contactus_opensec_in/w142-final
export TMPDIR=$W/tmp
cd $W/cand/bench/results/2026-12-13-1.4.2
NAMES=1.4.1,candidate EXT=$W/ext/opensec-pi-subagents,$W/ext/opensec-pi-todo GREP_TREE=$W/trees/grep BIG_TREE=$W/trees/big ./measure.sh $W/rel141/pi-bolt-linux-x64 $W/out/cand/pi-start $W/res/$1 "${@:2}"
echo MEASURE-DONE
