#!/usr/bin/env python3
"""prof_rank.py PROFDIR WORKLOAD:RUNS... [--stubs BUILDLOG] [--symbols RUNTIME] [--top N]: the functions where code compiled
ahead of time spends the most time beyond the JIT, summed over the workloads (PROFDIR/WORKLOAD-aot and -jit, as run-prof.sh
leaves them; RUNS: the runs of each build). For each: the milliseconds per run of each build (selfJS view), where the AOT
build's samples were (its own code, which stub, which C++ function: prof_where.py) and the JIT's tiers. Markdown."""
import argparse, collections, glob, json, os, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ap = argparse.ArgumentParser()
ap.add_argument("dir")
ap.add_argument("workloads", nargs="+")
ap.add_argument("--stubs")
ap.add_argument("--symbols")
ap.add_argument("--top", type=int, default=40)
ap.add_argument("--cpu", action="append", default=[], help="WORKLOAD=AOT_MS/JIT_MS: main-thread CPU per run measured without sampling (run-cpu.sh); each build's samples are then scaled to it")
a = ap.parse_args()

import bisect, re
stubs = []
if a.stubs:
    seen = set()
    for line in open(a.stubs, errors="replace"):
        m = re.match(r"AOT: stub (\S+) (\d+)$", line.strip())
        if m and m.groups() not in seen:
            seen.add(m.groups()); stubs.append((int(m.group(2)), m.group(1)))
    stubs.sort()
offs = [o for o, _ in stubs]
syms, addrs = [], []
if a.symbols:
    out = subprocess.run(["nm", "-C", "--defined-only", "-n", a.symbols], capture_output=True, text=True).stdout
    for line in out.splitlines():
        p = line.split(" ", 2)
        if len(p) == 3 and p[1] in "tTwW":
            syms.append((int(p[0], 16), p[2]))
    addrs = [s[0] for s in syms]


def name_of(top):
    if top.startswith("stub:"):
        i = bisect.bisect_right(offs, int(float(top[5:]))) - 1
        return "stub " + (stubs[i][1] if i >= 0 else "?")
    if top.startswith("pc:"):
        pc = int(top[3:], 16)
        if syms and addrs[0] <= pc < addrs[-1] + 65536:
            n = syms[bisect.bisect_right(addrs, pc) - 1][1]
            n = re.sub(r"\(.*", "", n)
            return "c++ " + n[-48:]
        return "regexp/jit code"
    return top


def load(d, runs):
    self_ = collections.Counter(); where = collections.defaultdict(collections.Counter); tiers = collections.defaultdict(collections.Counter)
    samples = 0; cpu = 0; interval = 500
    for f in glob.glob(f"{d}/prof-*.json"):
        j = json.load(open(f)); interval = j["intervalUs"]; samples += j["samples"]; cpu += j.get("mainThreadCpuMs") or 0
        for k, v in j["selfJS"].items(): self_[k] += v
        for k, v in j.get("where", {}).items():
            fn, top = k.rsplit("\t", 1); where[fn][name_of(top)] += v
        for k, v in j["tiers"].items():
            fn, t = k.rsplit("\t", 1); tiers[fn][t] += v
    ms = interval / 1000 / runs
    return self_, where, tiers, samples * ms, cpu / runs, ms


cpu_of = {}
for spec in a.cpu:
    w, v = spec.split("="); x, y = v.split("/"); cpu_of[w] = (float(x), float(y))
rows = collections.defaultdict(lambda: {"aot": 0.0, "jit": 0.0, "by": collections.Counter(), "where": collections.Counter(), "tiers": collections.Counter()})
print("| Workload | JS samples AOT ms | JIT ms | main thread CPU, no sampling: AOT ms | JIT ms | scale AOT | scale JIT |")
print("|---|---:|---:|---:|---:|---:|---:|")
for spec in a.workloads:
    w, runs = spec.split(":"); runs = float(runs)
    A = load(f"{a.dir}/{w}-aot", runs); J = load(f"{a.dir}/{w}-jit", runs)
    # Sampling costs each build differently (a walk of AOT frames costs more): scaled, a function's share of its build's samples
    # times the build's main-thread CPU measured without sampling.
    sa = cpu_of[w][0] / A[3] if w in cpu_of and A[3] else 1.0
    sj = cpu_of[w][1] / J[3] if w in cpu_of and J[3] else 1.0
    print(f"| {w} | {A[3]:.0f} | {J[3]:.0f} | {cpu_of.get(w, ('-', '-'))[0]} | {cpu_of.get(w, ('-', '-'))[1]} | {sa:.2f} | {sj:.2f} |")
    for k in set(A[0]) | set(J[0]):
        r = rows[k]; x = A[0].get(k, 0) * A[5] * sa; y = J[0].get(k, 0) * J[5] * sj
        r["aot"] += x; r["jit"] += y; r["by"][w] += x - y
        for n, c in A[1].get(k, {}).items(): r["where"][n] += c * A[5] * sa
        for n, c in J[2].get(k, {}).items(): r["tiers"][n] += c * J[5]
print()
print("| # | function (name @line:column of its bundle chunk) | AOT ms | JIT ms | extra ms | workloads (extra ms) | where the AOT build was | JIT tiers |")
print("|---:|---|---:|---:|---:|---|---|---|")
ranked = sorted(rows.items(), key=lambda kv: -(kv[1]["aot"] - kv[1]["jit"]))
for i, (k, r) in enumerate(ranked[: a.top], 1):
    name, loc = k.split("\t")
    tot = sum(r["where"].values()) or 1
    wh = ", ".join(f"{n} {100 * v / tot:.0f}%" for n, v in r["where"].most_common(4))
    tt = sum(r["tiers"].values()) or 1
    ti = ", ".join(f"{n} {100 * v / tt:.0f}%" for n, v in r["tiers"].most_common(2))
    by = ", ".join(f"{w} {v:.0f}" for w, v in r["by"].most_common(3) if v > 0.5)
    print(f"| {i} | `{name}` @{loc} | {r['aot']:.1f} | {r['jit']:.1f} | {r['aot'] - r['jit']:.1f} | {by} | {wh} | {ti} |")
