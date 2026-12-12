#!/bin/bash
cd ~/w142-prerelease
until grep -q " done" res/full/progress.txt; do sleep 20; done
mv out/new out/new-nogc && rm -rf out/newgc && mv out/newfinal out/new
mv res/full/search-memory.jsonl res/full/search-memory-nogc.jsonl
./run.sh final searchmem bigtree smoke > run-final.log 2>&1
