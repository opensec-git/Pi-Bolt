#!/bin/bash
# Attribution of the large-tree find row: the candidate with the kept-walk recording taken out (diagnostic build only,
# the recording line of native-search replaced by `recording = undefined` in the bundle and in dist/), against both builds.
W=/home/contactus_opensec_in/w142-final; D=$W/cand/bench/results/2026-12-10-1.4.1/drivers
export TMPDIR=$W/tmp
A=$W/rel141/pi-bolt-linux-x64/pi-start; C=$W/out/cand/pi-start; N=$W/out/nokept/pi-start
while pgrep -f after5.sh >/dev/null; do sleep 30; done
O=$W/res/recheck
echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) diagnostic build without kept-walk recording" >> $O/progress.txt
rm -rf $W/cand-nokept; cp -al $W/cand $W/cand-nokept
cd $W/cand-nokept
sed -i "s/let recording=key===void 0?void 0:{entries:\[\],batches:\[\],stamps:new Map,usedAt:0}/let recording=void 0/" packages/coding-agent/dist/bundle/chunks/chunk-OZJRHZH5.js
sed -i "s/let recording = key === undefined ? undefined : { entries: \[\], batches: \[\], stamps: new Map(), usedAt: 0 };/let recording = undefined;/" packages/coding-agent/dist/core/tools/native-search.js
grep -c "let recording=void 0" packages/coding-agent/dist/bundle/chunks/chunk-OZJRHZH5.js >> $O/nokept-build.log
grep -c "let recording = undefined;" packages/coding-agent/dist/core/tools/native-search.js >> $O/nokept-build.log
PIBOLT_WORK=$W/work-nokept PIBOLT_RUNTIME_STAMP=dd88f5bf0c075b8d PIBOLT_BUN=$W/rt/bun nice -n 10 scripts/build-pi.sh --out $W/out/nokept >> $O/nokept-build.log 2>&1
grep -c "let recording=void 0" $W/out/nokept/pi >> $O/nokept-build.log
echo "=== $(date "+%F %T") load $(cut -d" " -f1-3 /proc/loadavg) bigtree find, 1.4.1 / candidate / no kept-walk recording, 12 rounds" >> $O/progress.txt
python3 -I $D/big_tree.py --build 1.4.1=$A --build candidate=$C --build nokept=$N --tree $W/trees/big --tools find --rounds 12 >> $O/bigtree-nokept.jsonl
echo AFTER6-DONE >> $O/progress.txt
