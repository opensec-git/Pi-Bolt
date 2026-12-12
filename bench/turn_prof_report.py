#!/usr/bin/env python3
"""Summarizes profiles written by bench/turn_prof_hook.js (bench/turn_cost.py --prof): samples per function, self (leaf) and
inclusive, and the busy periods (event-loop stalls). With two files, the difference per function (B - A), the functions whose
cost grew.

Usage: turn_prof_report.py A.json [B.json] [--top N] [--match REGEX] [--per N]
  --per N   divide sample counts by N (e.g. the number of model turns the window covered) """

import argparse
import json
import re
from collections import Counter


def load(path):
    data = json.load(open(path))
    self_, incl = Counter(), Counter()
    total = 0
    for stack, n in data["folded"]:
        frames = stack.split(";")
        total += n
        self_[frames[-1]] += n
        for f in set(frames):
            incl[f] += n
    return data, total, self_, incl


def pct(values, p):
    values = sorted(values)
    return values[min(len(values) - 1, int(len(values) * p))] if values else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--top", type=int, default=30)
    ap.add_argument("--match")
    ap.add_argument("--per", type=float, default=1)
    ap.add_argument("--stalls", action="store_true")
    a = ap.parse_args()
    loaded = [load(f) for f in a.files]
    for f, (data, total, _, _) in zip(a.files, loaded):
        busy = data["busy_ms"]
        print(f"{f}: {total} samples ({data['interval'] * 1000:.2f} ms), busy periods {len(busy)}: p50 {pct(busy, .5):.1f} "
              f"p90 {pct(busy, .9):.1f} p99 {pct(busy, .99):.1f} max {max(busy) if busy else 0:.1f} ms, "
              f"over 16 ms: {sum(1 for b in busy if b > 16)}")
        if a.stalls:
            for s in sorted(data["stalls"], key=lambda s: -s["ms"])[:10]:
                print(f"  stall {s['ms']} ms")
                for stack, n in s["top"][:3]:
                    print(f"     {n:4d}  {' < '.join(stack.split(';')[::-1][:8])}")
    rx = re.compile(a.match) if a.match else None
    if len(loaded) == 1:
        _, total, self_, incl = loaded[0]
        for title, c in (("self", self_), ("inclusive", incl)):
            print(f"-- {title}")
            for name, n in c.most_common(a.top * 3 if rx else a.top):
                if rx and not rx.search(name):
                    continue
                print(f"  {n / a.per:9.1f}  {100 * n / total:5.1f}%  {name}")
        return
    (_, ta, sa, ia), (_, tb, sb, ib) = loaded[0], loaded[1]
    for title, ca, cb in (("self", sa, sb), ("inclusive", ia, ib)):
        print(f"-- {title}: B - A (samples{' / ' + str(a.per) if a.per != 1 else ''})")
        diff = Counter({k: cb[k] - ca[k] for k in set(ca) | set(cb)})
        for name, d in diff.most_common(a.top):
            if rx and not rx.search(name):
                continue
            print(f"  {d / a.per:+9.1f}  A {ca[name] / a.per:8.1f}  B {cb[name] / a.per:8.1f}  {name}")


if __name__ == "__main__":
    main()
