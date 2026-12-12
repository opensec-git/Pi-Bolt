#!/bin/bash
# build.sh OUT: builds Pi from ~/w142-prerelease/tree (JIT off, native) on the released 1.4.1 runtime into out/OUT.
W=/home/contactus_opensec_in/w142-prerelease
cd $W/tree
export TMPDIR=$W/tmp; mkdir -p $TMPDIR
PIBOLT_BUN=$W/runtime/pi-bolt-runtime-linux-x64/bun nice -n 10 scripts/build-pi.sh --out $W/out/$1
