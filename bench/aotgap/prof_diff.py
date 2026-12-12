#!/usr/bin/env python3
"""prof_diff.py AOT_DIR JIT_DIR [--view self|selfJS|physical|total] [--top N] [--runs-aot N --runs-jit N]: sums the prof-*.json
files prof-hook.js wrote for each build and ranks functions by the time the build compiled ahead of time spends in them beyond
what the JIT spends (milliseconds of main-thread samples, divided by the runs given). Also prints the share of samples by tier."""
import argparse
import glob
import json
import collections

ap = argparse.ArgumentParser()
ap.add_argument("aot")
ap.add_argument("jit")
ap.add_argument("--view", default="selfJS")
ap.add_argument("--top", type=int, default=40)
ap.add_argument("--runs-aot", type=float, default=1)
ap.add_argument("--runs-jit", type=float, default=1)
ap.add_argument("--markdown", action="store_true")
a = ap.parse_args()


def load(d, runs):
    acc = collections.Counter()
    tiers = collections.Counter()
    hosts = collections.defaultdict(collections.Counter)
    total = 0
    cpu = 0
    interval = None
    for f in glob.glob(f"{d}/prof-*.json"):
        j = json.load(open(f))
        interval = j["intervalUs"]
        total += j["samples"]
        cpu += j.get("mainThreadCpuMs") or 0
        for k, v in j[a.view].items():
            acc[k] += v
        for k, v in j["tiers"].items():
            tiers[k.rsplit("\t", 1)[1]] += v
        for k, v in j["hostUnder"].items():
            fn, host = k.rsplit("\t", 1)
            hosts[fn][host[1:]] += v
    ms = (interval or 1000) / 1000.0 / runs
    return {k: v * ms for k, v in acc.items()}, total * ms, tiers, hosts, ms, cpu / runs


A, at, atiers, ahosts, ams, acpu = load(a.aot, a.runs_aot)
J, jt, jtiers, jhosts, jms, jcpu = load(a.jit, a.runs_jit)
print(f"main-thread JS samples: AOT {at:.0f} ms, JIT {jt:.0f} ms per run (view {a.view}); main thread CPU: AOT {acpu:.0f} ms, JIT {jcpu:.0f} ms")
print("AOT tiers:", dict(atiers.most_common(6)))
print("JIT tiers:", dict(jtiers.most_common(6)))
rows = []
for k in set(A) | set(J):
    rows.append((A.get(k, 0) - J.get(k, 0), A.get(k, 0), J.get(k, 0), k))
rows.sort(reverse=True)
sep = " | " if a.markdown else "  "
print(sep.join(["extra ms", "AOT ms", "JIT ms", "ratio", "function", "top host calls under it (AOT)"]))
for d, x, y, k in rows[: a.top]:
    name, loc = k.split("\t")
    hs = ahosts.get(k, {})
    hostline = ", ".join(f"{h} {c * ams:.0f}" for h, c in sorted(hs.items(), key=lambda t: -t[1])[:3])
    ratio = f"{x / y:.1f}x" if y else "-"
    print(sep.join([f"{d:8.1f}", f"{x:7.1f}", f"{y:7.1f}", ratio, f"{name} @{loc}", hostline]))
print("... functions where the JIT spends more:")
for d, x, y, k in sorted(rows)[:8]:
    print(sep.join([f"{d:8.1f}", f"{x:7.1f}", f"{y:7.1f}", k.replace(chr(9), " @")]))
