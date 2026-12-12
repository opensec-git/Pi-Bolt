#!/usr/bin/env python3
"""The search corpus rows (search_bench.py) of 1.4.1, base and new: per tree and condition, the geometric mean over the
steps of each build's ratio to another (turn_ms: tool call sent to Pi's next request; and CPU, or instructions on macOS),
a Wilcoxon signed-rank p over the steps, and whether the three builds' results are the same (sorted lines).
warm: the repeated calls of a step; cold: the call after the page cache was dropped; fresh: each call in a new process.

Usage: search_corpus.py DIR [--mac]   (DIR holds search-<tree>-<condition>.jsonl)"""
import collections
import json
import math
import statistics
import sys
from pathlib import Path


def wilcoxon_p(d):
    d = [x for x in d if x != 0]
    n = len(d)
    if n == 0:
        return 1.0
    ranked = sorted(range(n), key=lambda i: abs(d[i]))
    ranks = [0.0] * n
    k = 0
    while k < n:
        j = k
        while j + 1 < n and abs(d[ranked[j + 1]]) == abs(d[ranked[k]]):
            j += 1
        for m in range(k, j + 1):
            ranks[ranked[m]] = (k + j) / 2 + 1
        k = j + 1
    w = sum(r for r, x in zip(ranks, d) if x > 0)
    mean = n * (n + 1) / 4
    sd = math.sqrt(n * (n + 1) * (2 * n + 1) / 24)
    return math.erfc(abs(w - mean) / sd / math.sqrt(2))


d = Path(sys.argv[1])
mac = "--mac" in sys.argv
builds = ["1.4.1", "base", "new"]
what = "instructions" if mac else "CPU"
print("| tree, condition | steps | median turn ms 1.4.1 / base / new | base / 1.4.1 | new / 1.4.1 | new / base (p) | "
      f"{what} base / 1.4.1 | {what} new / 1.4.1 | {what} new / base (p) | same results |")
print("|---|---:|---|---:|---:|---|---:|---:|---|---|")
for path in sorted(d.glob("search-*-*.jsonl")):
    _, tree, cond = path.stem.split("-", 2)
    if tree == "memory":
        continue
    per = collections.defaultdict(lambda: collections.defaultdict(list))
    hashes = collections.defaultdict(dict)
    for line in path.open():
        r = json.loads(line)
        if r.get("turn_ms") is None:
            continue
        if cond == "warm" and r["rep"] == 0:
            continue
        if cond == "cold" and r["rep"] != 0:
            continue
        per[r["build"]][r["step"]].append(r["turn_ms"])
        per[r["build"] + "#c"][r["step"]].append(r["instr_m"] if mac and r.get("instr_m") else r["cpu_ms"])
        if r["rep"] == 0:
            hashes[r["step"]].setdefault(r["build"], r["sorted_hash"])
    steps = sorted(set.intersection(*(set(per[b]) for b in builds)))

    def gm(x, y):
        logs = [math.log(statistics.median(per[x][s]) / statistics.median(per[y][s])) for s in steps
                if statistics.median(per[x][s]) > 0 and statistics.median(per[y][s]) > 0]
        return math.exp(sum(logs) / len(logs)), wilcoxon_p(logs)

    med = lambda b: statistics.median(v for s in steps for v in per[b][s])
    same = sum(1 for s in steps if len({hashes[s].get(b) for b in builds}) == 1)
    nb, pnb = gm("new", "base")
    cb, pcb = gm("new#c", "base#c")
    print(f"| {tree}, {cond} | {len(steps)} | {med('1.4.1'):.1f} / {med('base'):.1f} / {med('new'):.1f} | "
          f"{gm('base', '1.4.1')[0]:.2f}x | {gm('new', '1.4.1')[0]:.2f}x | {nb:.2f}x (p {pnb:.2g}) | "
          f"{gm('base#c', '1.4.1#c')[0]:.2f}x | {gm('new#c', '1.4.1#c')[0]:.2f}x | {cb:.2f}x (p {pcb:.2g}) | "
          f"{same} of {len(steps)} |")
