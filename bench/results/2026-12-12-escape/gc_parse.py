#!/usr/bin/env python3
"""Summarizes the GC logs gc_workloads.sh keeps (BUN_JSC_logGC=1, one file per process, OUT/<workload>/gc-<pid>.txt).

Per workload: processes, eden and full collections, the sum of pauses (the mutator stopped) and of whole cycles (pause plus
concurrent marking), the largest heap after a collection, the largest heap a collection started from, and an estimate of
what eden collections found alive: the growth of the heap across each eden collection (what was promoted) against what had
been allocated since the previous one (the engine's own count where the log has it, "bytes allocated this cycle", else the
heap's size at the start less its size after the previous collection).

Usage: gc_parse.py OUT [--json]
"""
import json
import re
import sys
from pathlib import Path

START = re.compile(r"\[GC<(0x[0-9a-f]+)>: START \S+ (\d+)kb => (EdenCollection|FullCollection)")
END = re.compile(r"=> (\d+)kb, p=([0-9.e+-]+)ms \(max [^)]*\), cycle ([0-9.e+-]+)ms END\]")
REQ = re.compile(r"bytes allocated this cycle: (\d+)")


def parse_file(path):
    heaps = {}
    pending_alloc = None
    current = None
    for line in path.read_text(errors="replace").splitlines():
        m = REQ.search(line)
        if m:
            pending_alloc = int(m.group(1))
        m = START.search(line)
        if m:
            heap = heaps.setdefault(m.group(1), dict(eden=0, full=0, pause_ms=0.0, cycle_ms=0.0, max_after_kb=0, max_start_kb=0,
                                                     allocated_kb=0.0, promoted_kb=0.0, last_after_kb=0, pauses=[]))
            current = (heap, m.group(3), int(m.group(2)), pending_alloc)
            pending_alloc = None
        m = END.search(line)
        if m and current:
            heap, kind, start_kb, alloc = current
            after, pause, cycle = int(m.group(1)), float(m.group(2)), float(m.group(3))
            heap["eden" if kind == "EdenCollection" else "full"] += 1
            heap["pause_ms"] += pause
            heap["cycle_ms"] += cycle
            heap["pauses"].append(pause)
            heap["max_after_kb"] = max(heap["max_after_kb"], after)
            heap["max_start_kb"] = max(heap["max_start_kb"], start_kb)
            if kind == "EdenCollection":
                allocated = alloc / 1024 if alloc is not None else max(0, start_kb - heap["last_after_kb"])
                heap["allocated_kb"] += allocated
                heap["promoted_kb"] += max(0, after - heap["last_after_kb"])
            heap["last_after_kb"] = after
            current = None
    return heaps


def summarize(folder):
    rows = {}
    for workload in sorted(p for p in Path(folder).iterdir() if p.is_dir()):
        files = sorted(workload.glob("gc-*.txt"))
        total = dict(processes=len(files), heaps=0, eden=0, full=0, pause_ms=0.0, cycle_ms=0.0, max_after_kb=0, max_start_kb=0,
                     allocated_kb=0.0, promoted_kb=0.0, max_pause_ms=0.0)
        for f in files:
            for heap in parse_file(f).values():
                total["heaps"] += 1
                for k in ("eden", "full", "pause_ms", "cycle_ms", "allocated_kb", "promoted_kb"):
                    total[k] += heap[k]
                total["max_after_kb"] = max(total["max_after_kb"], heap["max_after_kb"])
                total["max_start_kb"] = max(total["max_start_kb"], heap["max_start_kb"])
                total["max_pause_ms"] = max([total["max_pause_ms"], *heap["pauses"]])
        total["eden_survival"] = round(total["promoted_kb"] / total["allocated_kb"], 3) if total["allocated_kb"] else None
        for k in ("pause_ms", "cycle_ms", "allocated_kb", "promoted_kb", "max_pause_ms"):
            total[k] = round(total[k], 2)
        rows[workload.name] = total
    return rows


def main():
    rows = summarize(sys.argv[1])
    if "--json" in sys.argv:
        print(json.dumps(rows, indent=1))
        return
    cols = ["processes", "heaps", "eden", "full", "pause_ms", "cycle_ms", "max_pause_ms", "max_start_kb", "max_after_kb",
            "allocated_kb", "promoted_kb", "eden_survival"]
    print("| workload | " + " | ".join(cols) + " |")
    print("|---|" + "---:|" * len(cols))
    for name, row in rows.items():
        print(f"| {name} | " + " | ".join(str(row[c]) for c in cols) + " |")


if __name__ == "__main__":
    main()
