#!/usr/bin/env python3
"""Medians per build of the fields of JSON-lines records, grouped by other fields, with each build's change against the
first and a two-sided Mann-Whitney U p (normal approximation, ties corrected).

Usage: summarize.py FILE.jsonl --group tool --fields wall_ms,cpu_ms,peak_own_mb [--builds 1.4.1,base,new] [--where ok=true]"""
import argparse
import json
import math
import statistics
from collections import defaultdict


def mann_whitney_p(a, b):
    n1, n2 = len(a), len(b)
    if n1 == 0 or n2 == 0:
        return float("nan")
    ranked = sorted([(v, 0) for v in a] + [(v, 1) for v in b])
    ranks = [0.0] * len(ranked)
    ties = 0.0
    k = 0
    while k < len(ranked):
        j = k
        while j + 1 < len(ranked) and ranked[j + 1][0] == ranked[k][0]:
            j += 1
        for m in range(k, j + 1):
            ranks[m] = (k + j) / 2 + 1
        t = j - k + 1
        ties += t ** 3 - t
        k = j + 1
    r1 = sum(r for r, (_, g) in zip(ranks, ranked) if g == 0)
    u = r1 - n1 * (n1 + 1) / 2
    n = n1 + n2
    sigma = math.sqrt(n1 * n2 / 12 * ((n + 1) - ties / (n * (n - 1))))
    if sigma == 0:
        return 1.0
    z = (abs(u - n1 * n2 / 2) - 0.5) / sigma
    return math.erfc(max(z, 0) / math.sqrt(2))


ap = argparse.ArgumentParser()
ap.add_argument("files", nargs="+")
ap.add_argument("--group", default="")
ap.add_argument("--fields", required=True)
ap.add_argument("--builds")
ap.add_argument("--where", action="append", default=[])
args = ap.parse_args()
rows = []
for f in args.files:
    for line in open(f):
        line = line.strip()
        if line.startswith("{"):
            rows.append(json.loads(line))
for cond in args.where:
    k, v = cond.split("=", 1)
    rows = [r for r in rows if str(r.get(k)).lower() == v.lower()]
groups = [g for g in args.group.split(",") if g]
data = defaultdict(lambda: defaultdict(list))
for r in rows:
    key = tuple(r.get(g) for g in groups)
    data[key][r["build"]].append(r)
builds = args.builds.split(",") if args.builds else sorted({r["build"] for r in rows})
for key in sorted(data, key=str):
    for field in args.fields.split(","):
        first = [r[field] for r in data[key].get(builds[0], []) if r.get(field) is not None]
        cells = []
        for b in builds:
            vals = [r[field] for r in data[key].get(b, []) if r.get(field) is not None]
            if not vals:
                cells.append(f"{b}: -")
                continue
            med = statistics.median(vals)
            cell = f"{b}: {med:.4g} (n {len(vals)})"
            if b != builds[0] and first:
                base = statistics.median(first)
                change = f"{100 * (med / base - 1):+.1f}%" if base else "-"
                cell += f" {change} p {mann_whitney_p(first, vals):.3g}"
            cells.append(cell)
        print(f"{'/'.join(map(str, key)) or 'all'} {field}: " + " | ".join(cells))
