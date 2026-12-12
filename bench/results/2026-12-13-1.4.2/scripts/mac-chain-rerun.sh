#!/bin/bash
# macOS again with the candidate built with its libsystem shim (out/cand2): every measure.sh step; special with the patient tree driver.
F=/private/tmp/claude-501/fb/ssd; R=/Users/kushalkhemka/Downloads/Pi-Bolt/w142/rel/bench/results
cd $F
./run-measure-mac.sh mac startup modes session restored idle grep bigtree >> $F/measure-mac.log 2>&1
unset TERM_PROGRAM TERM_PROGRAM_VERSION
export TMPDIR=/private/tmp/claude-501/fb/tmp
A=$F/141/pi-bolt-darwin-arm64/pi; C=$F/out/cand2/pi; O=$F/res/mac
note() { echo "=== $(date '+%Y-%m-%d %H:%M:%S') $*" >> $O/progress.txt; }
rot=("1.4.1=$A candidate-ts=$C" "candidate-ts=$C 1.4.1=$A" "1.4.1=$A candidate-ts=$C")
note "special: get_entries / get_session_stats on 12,000 entries, 2 rounds per rotation"
for r in "${rot[@]}"; do b=(); for x in $r; do b+=(--build $x); done; python3 -I $R/2026-12-10-1.4.1/drivers/rpc.py "${b[@]}" --rounds 2 >> $O/special-rpc.jsonl; done
note "special: tree search (scripts/tree_filter.py, exit waited up to 120 s), 2 rounds per rotation"
for r in "${rot[@]}"; do b=(); for x in $r; do b+=(--build $x); done; python3 -I $R/2026-12-13-1.4.2/scripts/tree_filter.py "${b[@]}" --rounds 2 >> $O/special-tree.jsonl 2>> $O/special-tree-exit.txt; done
note "special: 8 Mi and 32 Mi nested edit preview, 6 pairs per rotation"
for r in "${rot[@]}"; do b=(); for x in $r; do b+=(--build $x); done; python3 -I $R/2026-12-10-1.4.1/drivers/nested.py "${b[@]}" >> $O/special-preview.jsonl; done
./run-measure-mac.sh mac codemode standard >> $F/measure-mac.log 2>&1
echo CHAIN-MAC5-DONE >> $F/measure-mac.log
