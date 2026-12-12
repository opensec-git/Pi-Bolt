#!/bin/bash
# The 1.4.1 round's measure.sh on macOS: published 1.4.1 darwin-arm64 archive against the candidate's TypeScript built on the
# released 1.4.1 runtime (710691eb0ea6cd84). TERM_PROGRAM unset (Apple Terminal's first-Enter cost left out, as in the 1.4.1 round).
F=/private/tmp/claude-501/fb/ssd
unset TERM_PROGRAM TERM_PROGRAM_VERSION
export TMPDIR=/private/tmp/claude-501/fb/tmp
cd /Users/kushalkhemka/Downloads/Pi-Bolt/w142/rel/bench/results/2026-12-13-1.4.2
NAMES=1.4.1,candidate-ts EXT=$F/ext/opensec-pi-subagents,$F/ext/opensec-pi-todo GREP_TREE=$F/trees/grep BIG_TREE=$F/trees/big ./measure.sh $F/141/pi-bolt-darwin-arm64 $F/out/cand $F/res/$1 "${@:2}"
echo MEASURE-DONE
