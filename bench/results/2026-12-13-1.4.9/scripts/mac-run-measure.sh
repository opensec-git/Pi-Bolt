#!/bin/bash
# measure.sh (three builds) on macOS: published 1.0.0 and 1.4.1 darwin-arm64 archives against 1.4.9 (release/1.4.9 4331bd2ee on the
# CI runtime 3154ff030b7855d8). F is a link to the external disk's folder (measure.sh takes no path with spaces). TERM_PROGRAM
# unset (Apple Terminal's first-Enter cost left out, as in the 1.4.1 and 1.4.2 rounds).
F=/private/tmp/claude-501/b149
unset TERM_PROGRAM TERM_PROGRAM_VERSION
export TMPDIR=${MAC_TMP:?set MAC_TMP to an empty folder}
cd "$(dirname "$0")/.."
NAMES=1.0.0,1.4.1,1.4.9 EXT=$F/trees/ext/opensec-pi-subagents,$F/trees/ext/opensec-pi-todo GREP_TREE=$F/trees/grep BIG_TREE=$F/trees/big \
	./measure.sh $F/100/pi-bolt-darwin-arm64 $F/141/pi-bolt-darwin-arm64 $F/out/149/pi $F/res/$1 "${@:2}"
echo MEASURE-DONE
