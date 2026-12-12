#!/usr/bin/env python3
"""Medians of account.py's JSONL: for each checkpoint, each build's own memory (macOS physical footprint, Linux private dirty),
its JavaScript and malloc arena (malloc_gc), and the process's CPU so far, with the run count and the range; the change of each
build from the first one named (or --baseline). A change marked * has p < 0.05 in a two-sided Mann-Whitney U test.

Usage: summarize.py FILE.jsonl [--baseline NAME] [--kinds]"""

import argparse
import collections
import json
import math
import statistics


def mann_whitney_p(a, b):
    """Two-sided p of the Mann-Whitney U test, normal approximation with tie correction (enough for n >= 4)."""
    n1, n2 = len(a), len(b)
    if n1 < 2 or n2 < 2:
        return 1.0
    ranked = sorted([(v, 0) for v in a] + [(v, 1) for v in b])
    ranks = [0.0] * len(ranked)
    i = 0
    ties = 0.0
    while i < len(ranked):
        j = i
        while j + 1 < len(ranked) and ranked[j + 1][0] == ranked[i][0]:
            j += 1
        for k in range(i, j + 1):
            ranks[k] = (i + j) / 2 + 1
        t = j - i + 1
        ties += t ** 3 - t
        i = j + 1
    r1 = sum(r for r, (_, g) in zip(ranks, ranked) if g == 0)
    u = r1 - n1 * (n1 + 1) / 2
    n = n1 + n2
    sigma = math.sqrt(n1 * n2 / 12 * ((n + 1) - ties / (n * (n - 1))))
    if sigma == 0:
        return 1.0
    z = (u - n1 * n2 / 2) / sigma
    return math.erfc(abs(z) / math.sqrt(2))


def own_mb(r):
    if r.get("footprint_kb") is not None:
        return r["footprint_kb"] / 1024
    return r["mem"].get("own")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--baseline")
    ap.add_argument("--kinds", action="store_true", help="also each kind's own memory")
    a = ap.parse_args()
    rows = [json.loads(line) for line in open(a.file) if line.strip()]
    builds = list(dict.fromkeys(r["build"] for r in rows))
    base = a.baseline or builds[0]
    labels = list(dict.fromkeys(r["label"] for r in rows))
    metrics = [("own MB", own_mb), ("malloc_gc MB", lambda r: r["kinds"]["malloc_gc"]["own"] / 1024), ("CPU ms", lambda r: r["cpu_ms"])]
    if a.kinds:
        for k in rows[0]["kinds"]:
            metrics.append((f"{k} KB", lambda r, k=k: r["kinds"][k]["own"]))
    for label in labels:
        print(f"\n{label}")
        print(f"  {'metric':16} {'build':10} {'n':>3} {'median':>10} {'min':>9} {'max':>9} {'vs ' + base:>12}")
        for name, f in metrics:
            values = {b: [f(r) for r in rows if r["build"] == b and r["label"] == label] for b in builds}
            for b in builds:
                v = values[b]
                if not v:
                    continue
                med = statistics.median(v)
                change = ""
                if b != base and values.get(base):
                    bm = statistics.median(values[base])
                    p = mann_whitney_p(values[base], v)
                    change = f"{(med - bm) / bm * 100:+.1f}%{'*' if p < 0.05 else ''}" if bm else ""
                print(f"  {name:16} {b:10} {len(v):3} {med:10.1f} {min(v):9.1f} {max(v):9.1f} {change:>12}")


if __name__ == "__main__":
    main()
