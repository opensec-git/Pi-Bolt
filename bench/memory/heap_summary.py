#!/usr/bin/env python3
"""Summarizes a heap snapshot in V8's format (Bun.generateHeapSnapshot("v8"), as memprobe.ts writes it): bytes and counts by
kind of object, the largest strings and the strings held more than once, and the objects that retain the most (dominator tree:
an object's retained size is what would be freed with it). With two snapshots, what grew between them.

Usage: heap_summary.py SNAPSHOT [--top N] [--retainers N] [--path NODE_NAME]
       heap_summary.py --diff OLD NEW [--top N]
"""

from __future__ import annotations

import argparse
import collections
import json
import sys


class Snapshot:
    def __init__(self, path: str):
        with open(path) as f:
            data = json.load(f)
        meta = data["snapshot"]["meta"]
        self.node_fields = meta["node_fields"]
        self.edge_fields = meta["edge_fields"]
        self.node_types = meta["node_types"][0]
        self.edge_types = meta["edge_types"][0]
        self.strings = data["strings"]
        nodes, edges = data["nodes"], data["edges"]
        nf, ef = len(self.node_fields), len(self.edge_fields)
        fi = {f: i for i, f in enumerate(self.node_fields)}
        ei = {f: i for i, f in enumerate(self.edge_fields)}
        n = len(nodes) // nf
        self.n = n
        self.type = [self.node_types[nodes[i * nf + fi["type"]]] for i in range(n)]
        self.name = [nodes[i * nf + fi["name"]] for i in range(n)]
        self.size = [nodes[i * nf + fi["self_size"]] for i in range(n)]
        self.id = [nodes[i * nf + fi["id"]] for i in range(n)]
        counts = [nodes[i * nf + fi["edge_count"]] for i in range(n)]
        self.out: list[list[tuple[int, int, int]]] = []
        e = 0
        for i in range(n):
            lst = []
            for _ in range(counts[i]):
                t = edges[e + ei["type"]]
                name = edges[e + ei["name_or_index"]]
                to = edges[e + ei["to_node"]] // nf
                lst.append((t, name, to))
                e += ef
            self.out.append(lst)

    def label(self, i: int) -> str:
        t = self.type[i]
        name = self.strings[self.name[i]]
        if t == "string" or t == "concatenated string" or t == "sliced string":
            return t
        if t == "object":
            return name or "Object"
        return f"({t}) {name}" if name else f"({t})"

    def by_kind(self):
        agg = collections.defaultdict(lambda: [0, 0])
        for i in range(self.n):
            a = agg[self.label(i)]
            a[0] += 1
            a[1] += self.size[i]
        return agg

    def dominators(self):
        """Retained sizes by the Cooper-Harvey-Kennedy iterative algorithm, from node 0 (the root)."""
        n = self.n
        # Bun's snapshot leaves out the static heap's cells and their edges: what they hold has no incoming edge. Such
        # nodes hang off the root, so that what they retain is still counted.
        has_incoming = [False] * n
        for lst in self.out:
            for _, _, w in lst:
                has_incoming[w] = True
        extra = [(self.edge_types.index("hidden"), 0, v) for v in range(1, n) if not has_incoming[v]]
        self.out[0] = self.out[0] + extra
        order = []
        seen = [False] * n
        stack = [(0, 0)]
        seen[0] = True
        # (Weak edges do not keep anything alive.)
        weak = self.edge_types.index("weak") if "weak" in self.edge_types else -1
        while stack:
            v, k = stack[-1]
            out = self.out[v]
            while k < len(out) and (seen[out[k][2]] or out[k][0] == weak):
                k += 1
            if k < len(out):
                stack[-1] = (v, k + 1)
                w = out[k][2]
                seen[w] = True
                stack.append((w, 0))
            else:
                stack.pop()
                order.append(v)
        po = [-1] * n
        for i, v in enumerate(order):
            po[v] = i
        preds = [[] for _ in range(n)]
        for v in range(n):
            if po[v] < 0:
                continue
            for t, _, w in self.out[v]:
                if t != weak and po[w] >= 0:
                    preds[w].append(v)
        idom = [-1] * n
        idom[0] = 0
        rpo = list(reversed(order))
        changed = True
        while changed:
            changed = False
            for v in rpo[1:]:
                new = -1
                for p in preds[v]:
                    if idom[p] < 0:
                        continue
                    if new < 0:
                        new = p
                        continue
                    a, b = p, new
                    while a != b:
                        while po[a] < po[b]:
                            a = idom[a]
                        while po[b] < po[a]:
                            b = idom[b]
                    new = a
                if new >= 0 and idom[v] != new:
                    idom[v] = new
                    changed = True
        retained = list(self.size)
        for v in order:
            if v != 0 and idom[v] >= 0:
                retained[idom[v]] += retained[v]
        self.idom = idom
        self.retained = retained
        return retained

    def string_value(self, i: int) -> str:
        return self.strings[self.name[i]]


def print_kinds(s: Snapshot, top: int):
    agg = s.by_kind()
    total = sum(v[1] for v in agg.values())
    print(f"{s.n} nodes, {total / 1e6:.2f} MB self size")
    print(f"{'kind':50} {'count':>9} {'MB':>8}")
    for k, (c, b) in sorted(agg.items(), key=lambda x: -x[1][1])[:top]:
        print(f"{k[:50]:50} {c:9} {b / 1e6:8.3f}")


def print_strings(s: Snapshot, top: int):
    by_value = collections.defaultdict(lambda: [0, 0])
    for i in range(s.n):
        if s.type[i] == "string":
            v = by_value[s.name[i]]
            v[0] += 1
            v[1] += s.size[i]
    dup = sorted(((c, b, k) for k, (c, b) in by_value.items() if c > 1), key=lambda x: -(x[1] - x[1] / x[0]))
    wasted = sum(b - b / c for c, b, _ in dup)
    print(f"\nstrings held more than once: {len(dup)} values, {wasted / 1e6:.2f} MB in the extra copies")
    for c, b, k in dup[:top]:
        print(f"  {c:6} x {b / c / 1e3:9.1f} KB  {s.strings[k][:80]!r}")
    big = sorted((i for i in range(s.n) if s.type[i] == "string"), key=lambda i: -s.size[i])[:top]
    print("\nlargest strings:")
    for i in big:
        print(f"  {s.size[i] / 1e3:9.1f} KB  {s.string_value(i)[:90]!r}")


def print_retainers(s: Snapshot, top: int):
    retained = s.dominators()
    print(f"\nlargest retained sizes (root retains {retained[0] / 1e6:.2f} MB):")
    rows = sorted(range(1, s.n), key=lambda i: -retained[i])
    shown = 0
    for i in rows:
        if s.type[i] in ("synthetic",):
            continue
        # The path to it through its dominators, by the edge names that lead there.
        chain = []
        v = i
        while v not in (0, -1) and len(chain) < 6:
            p = s.idom[v]
            edge = next((s.strings[nm] if t != s.edge_types.index("element") and isinstance(nm, int) and nm < len(s.strings) else f"[{nm}]"
                         for t, nm, w in s.out[p] if w == v), "?") if p >= 0 else "?"
            chain.append(f"{s.label(p)[:30]}.{str(edge)[:30]}")
            v = p
        print(f"  {retained[i] / 1e6:8.3f} MB  {s.label(i)[:40]:40} <- {' <- '.join(chain)}")
        shown += 1
        if shown >= top:
            break


def diff(old: Snapshot, new: Snapshot, top: int):
    a, b = old.by_kind(), new.by_kind()
    rows = []
    for k in set(a) | set(b):
        ca, ba = a.get(k, [0, 0])
        cb, bb = b.get(k, [0, 0])
        rows.append((bb - ba, cb - ca, k, ba, bb))
    print(f"{'kind':50} {'d count':>9} {'d MB':>8} {'old MB':>8} {'new MB':>8}")
    for d, dc, k, ba, bb in sorted(rows, key=lambda r: -abs(r[0]))[:top]:
        print(f"{k[:50]:50} {dc:9} {d / 1e6:8.3f} {ba / 1e6:8.3f} {bb / 1e6:8.3f}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("snapshot", nargs="?")
    ap.add_argument("--diff", nargs=2)
    ap.add_argument("--top", type=int, default=40)
    ap.add_argument("--retainers", type=int, default=40)
    a = ap.parse_args()
    if a.diff:
        diff(Snapshot(a.diff[0]), Snapshot(a.diff[1]), a.top)
        return
    s = Snapshot(a.snapshot)
    print_kinds(s, a.top)
    print_strings(s, 20)
    if a.retainers:
        print_retainers(s, a.retainers)


if __name__ == "__main__":
    sys.setrecursionlimit(10000)
    main()
