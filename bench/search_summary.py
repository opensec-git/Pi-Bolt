#!/usr/bin/env python3
"""Tables from search_bench.py rows: per step, the median of each build's calls (first call of a step, and the repeated
calls), and per kind of step and over all of them the geometric mean of each build's ratio to a reference build. Also
checks that the builds' results agree (sorted lines: ripgrep's order is not fixed).

Example: bench/search_summary.py results.jsonl --corpus bench/search-corpus/pibolt.json --reference rg --metric wall_ms
"""

import argparse
import collections
import json
import math
import statistics
from pathlib import Path


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("rows", nargs="+", type=Path)
    ap.add_argument("--corpus", type=Path, required=True)
    ap.add_argument("--reference", default="rg", help="build the ratios are to")
    ap.add_argument("--metric", default="wall_ms", help="wall_ms, cpu_ms or instr_m")
    ap.add_argument("--calls", default="repeat", choices=["first", "repeat", "all"], help="which calls of a step")
    ap.add_argument("--steps", action="store_true", help="print every step")
    ap.add_argument("--rename", action="append", default=[], help="old=new build name (e.g. rg-direct rows are 'rg')")
    a = ap.parse_args()
    corpus = {s["id"]: s for s in json.loads(a.corpus.read_text())}
    rename = dict(r.split("=", 1) for r in a.rename)
    values = collections.defaultdict(list)
    hashes = collections.defaultdict(set)
    for path in a.rows:
        for line in path.open():
            r = json.loads(line)
            build = rename.get(r["build"], r["build"])
            if r["step"] not in corpus or a.metric not in r or r[a.metric] is None:
                continue
            if (a.calls == "first" and r["rep"] != 0) or (a.calls == "repeat" and r["rep"] == 0):
                continue
            values[(build, r["step"])].append(r[a.metric])
            if "sorted_hash" in r:
                hashes[(r["step"], build)].add(r["sorted_hash"])
    builds = sorted({b for b, _ in values}, key=lambda b: (b != a.reference, b))
    steps = [s for s in corpus if any((b, s) in values for b in builds)]
    med = {k: statistics.median(v) for k, v in values.items()}
    if a.steps:
        print(f"| step | kind | {' | '.join(builds)} |")
        print(f"|---|---|{'---:|' * len(builds)}")
        for s in steps:
            cells = [f"{med[(b, s)]:.1f}" if (b, s) in med else "" for b in builds]
            print(f"| {s} | {corpus[s]['kind']} | {' | '.join(cells)} |")
        print()
    kinds = collections.defaultdict(list)
    for s in steps:
        kinds[corpus[s]["kind"]].append(s)
    kinds["all"] = steps
    print(f"{a.metric}, {a.calls} calls: geometric mean of the ratio to {a.reference} (below 1: faster), and median {a.metric}")
    print(f"| kind | steps | {' | '.join(b for b in builds if b != a.reference)} | {' | '.join(f'median {b}' for b in builds)} |")
    print(f"|---|---:|{'---:|' * (2 * len(builds) - 1)}")
    for kind, ss in kinds.items():
        ratios = []
        for b in builds:
            if b == a.reference:
                continue
            rs = [med[(b, s)] / med[(a.reference, s)] for s in ss if (b, s) in med and (a.reference, s) in med and med[(a.reference, s)] > 0 and med[(b, s)] > 0]
            ratios.append(f"{math.exp(sum(map(math.log, rs)) / len(rs)):.2f}" if rs else "")
        meds = [f"{statistics.median([med[(b, s)] for s in ss if (b, s) in med]):.1f}" if any((b, s) in med for s in ss) else "" for b in builds]
        print(f"| {kind} | {len(ss)} | {' | '.join(ratios)} | {' | '.join(meds)} |")
    differ = collections.defaultdict(list)
    for s in steps:
        seen = {b: hashes[(s, b)] for b in builds if hashes.get((s, b))}
        if len({frozenset(h) for h in seen.values()}) > 1:
            differ[s] = {b: sorted(h) for b, h in seen.items()}
    if differ:
        print(f"\nresults differ (sorted lines) in {len(differ)} steps: {', '.join(differ)}")


if __name__ == "__main__":
    main()
