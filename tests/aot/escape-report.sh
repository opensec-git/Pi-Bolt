#!/usr/bin/env bash
# The compiler's allocation report and counts (docs/BUILDING.md, "Working on the engine"): escape-report.mjs compiled ahead of
# time with BUN_JSC_aotEscapeReportPath and BUN_JSC_aotCountAllocations=1 must print what a stock Bun prints, its report must say
# that the read-only literal was done away with and why the kept one escapes, and the counts must have the kept one 1,000 times.
#
# Usage: tests/aot/escape-report.sh       Environment: PIBOLT_BUN, PIBOLT_STABLE_BUN (as tests/aot/run.sh)
source "$(dirname "$0")/../../scripts/lib/common.sh"
set +e

BUN="$(runtime_bun)"
STABLE="${PIBOLT_STABLE_BUN:-bun}"
need "$STABLE"
cd "$(dirname "$0")" || exit 1
OUT="$PIBOLT_WORK/tests/aot"
mkdir -p "$OUT"
rm -f "$OUT/escape-report.sites" "$OUT"/escape-report.counts-*

"$STABLE" escape-report.mjs >"$OUT/escape-report.expected" 2>&1
# The order functions are first called in, from a plain bytecode build, as tests/aot/run.sh records it.
"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" escape-report.mjs --outfile "$OUT/escape-report-bytecode" >/dev/null 2>&1
rm -f "$OUT/escape-report.order"
BUN_BYTECODE_ORDER_OUT="$OUT/escape-report.order" "$OUT/escape-report-bytecode" >/dev/null 2>&1
env BUN_JSC_aotEscapeReportPath="$OUT/escape-report.sites" BUN_JSC_aotCountAllocations=1 BUN_JSC_useAOTLoopSplitting=1 \
	BUN_JSC_aotLoopSplittingPolicy=5 BUN_JSC_useImmutableIntrinsics=1 BUN_AOT_JIT=0 BUN_JSC_useJIT=0 BUN_STATIC_HEAP=1 BUN_AOT=1 \
	BUN_JSC_omitBytecodeFromStaticHeap=1 "$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" \
	--bytecode-order="$OUT/escape-report.order" escape-report.mjs --outfile "$OUT/escape-report" >"$OUT/escape-report.build" 2>&1
BUN_JSC_aotAllocationCountsPath="$OUT/escape-report.counts-%pid" BUN_STATIC_HEAP_VERBOSE=1 "$OUT/escape-report" \
	>"$OUT/escape-report.actual" 2>"$OUT/escape-report.err"

status=0
if grep -q "image registered: true" "$OUT/escape-report.err" && cmp -s "$OUT/escape-report.expected" "$OUT/escape-report.actual"; then
	echo "PASS escape-report (output)"
else
	echo "FAIL escape-report (output)"; tail -n 3 "$OUT/escape-report.build" "$OUT/escape-report.err"; status=1
fi
python3 -I - "$OUT/escape-report.sites" "$OUT" <<'PY' || status=1
import glob, sys
sites = {}
for line in open(sys.argv[1]):
    f = line.rstrip("\n").split("\t")
    if f[0] == "site":
        sites[int(f[1])] = f
counts = {}
for path in glob.glob(sys.argv[2] + "/escape-report.counts-*"):
    for line in open(path):
        f = line.split("\t")
        if f[0] == "count":
            counts[int(f[1])] = counts.get(int(f[1]), 0) + int(f[2])
pair = [s for s in sites.values() if "const pair = { a, b }" in s[12] and s[4] == "op_new_object"]
kept = [s for s in sites.values() if "kept.push({ x })" in s[12] and s[4] == "op_new_object"]
ok = True
def check(what, good, detail):
    global ok
    print(("PASS" if good else "FAIL") + " escape-report (" + what + ")" + ("" if good else ": " + detail))
    ok &= good
check("the read-only literal is elided", bool(pair) and all(s[2] == "elided" for s in pair), repr(pair))
check("the kept literal escapes", bool(kept) and all(s[2] == "made" and s[5] != "-" and not s[5].startswith("STAYS") for s in kept), repr(kept))
made = sum(counts.get(int(s[1]), 0) for s in kept)
check("the kept literal is counted 1000 times", made == 1000, str(made))
sys.exit(0 if ok else 1)
PY
exit $status
