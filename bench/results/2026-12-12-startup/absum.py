"""absum.py DIR [col...]: per home file and scenario, medians of base and cand (n), change, Mann-Whitney p (two-sided)."""
import json, sys, glob, os, statistics, math
def mwu(a, b):
    # normal approximation with tie correction
    allv = sorted([(v, 0) for v in a] + [(v, 1) for v in b]); n1, n2 = len(a), len(b); ranks = {}
    i = 0; r = [0.0] * len(allv)
    while i < len(allv):
        j = i
        while j + 1 < len(allv) and allv[j + 1][0] == allv[i][0]: j += 1
        for k in range(i, j + 1): r[k] = (i + j) / 2 + 1
        i = j + 1
    R1 = sum(r[k] for k in range(len(allv)) if allv[k][1] == 0)
    U = R1 - n1 * (n1 + 1) / 2; mu = n1 * n2 / 2
    sd = math.sqrt(n1 * n2 * (n1 + n2 + 1) / 12) or 1
    z = (U - mu) / sd
    return math.erfc(abs(z) / math.sqrt(2))
d = sys.argv[1]; cols = sys.argv[2:] or ["instr_m", "cpu_ms", "peak_fp_mb", "tti_ms"]
for f in sorted(glob.glob(os.path.join(d, "*.jsonl"))):
    rows = [json.loads(l) for l in open(f)]
    for sc in dict.fromkeys(r["scenario"] for r in rows):
        for c in cols:
            a = [r[c] for r in rows if r["scenario"] == sc and r["build"] == "base" and r.get("ok") and r.get(c) is not None]
            b = [r[c] for r in rows if r["scenario"] == sc and r["build"] == "cand" and r.get("ok") and r.get(c) is not None]
            if not a or not b: continue
            ma, mb = statistics.median(a), statistics.median(b)
            print(f"{os.path.basename(f)[:-6]:11s} {sc:12s} {c:10s} n={len(a)}/{len(b)} base {ma:8.2f} cand {mb:8.2f} {100*(mb/ma-1):+6.2f}%  p={mwu(a,b):.3f}")
