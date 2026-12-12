"""phases2.py PM_INSTR PM_SAMPLED PROF [TOP] [FILTER]: per phase, instructions from PM_INSTR (medians, a run without the
sampler) and the share of samples (from the sampled runs) of the most common frames, as estimated instructions."""
import json, sys, collections, statistics
pmi, pms, prof = sys.argv[1:4]; top = int(sys.argv[4]) if len(sys.argv) > 4 else 8; flt = sys.argv[5] if len(sys.argv) > 5 else None
def load(pm):
    runs = []
    for line in open(pm):
        if line.startswith("# pid"): runs.append([]); continue
        k, i, t, ident = line.rstrip("\n").split("\t", 3)
        if k in ("0", "3", "9"): runs[-1].append((ident, int(i), float(t) / 1e3))
    out = []
    for evs in runs[1:]:
        seen = collections.Counter(); named = []
        for name, i, t in evs:
            seen[name] += 1; named.append((name if seen[name] == 1 else f"{name} #{seen[name]}", i, t))
        out.append(named)
    return out
I = load(pmi); S = load(pms); P = [json.loads(l) for l in open(prof)][1:]
instr = collections.defaultdict(list); order = []
for named in I:
    for a, b in zip(named, named[1:]):
        k = f"{a[0]} -> {b[0]}"
        if k not in instr: order.append(k)
        instr[k].append(b[1] - a[1])
n = collections.Counter(); inc = collections.defaultdict(collections.Counter); slf = collections.defaultdict(collections.Counter)
for named, pr in zip(S, P):
    for ts, frames in pr["rows"]:
        for a, b in zip(named, named[1:]):
            if a[2] <= ts < b[2]:
                k = f"{a[0]} -> {b[0]}"; n[k] += 1
                if frames: slf[k][frames[0]] += 1
                for f in set(frames): inc[k][f] += 1
                break
for k in order:
    if flt and flt not in k: continue
    v = statistics.median(instr[k])
    if v < 0.8e6: continue
    print(f"\n{v/1e6:7.2f} M  {k}  ({n[k]} samples)")
    if not n[k]: continue
    print("   inclusive (est. M):  " + "; ".join(f"{f} {v*c/n[k]/1e6:.2f}" for f, c in inc[k].most_common(top)))
    print("   self (est. M):       " + "; ".join(f"{f} {v*c/n[k]/1e6:.2f}" for f, c in slf[k].most_common(top)))
