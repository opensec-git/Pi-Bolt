#!/usr/bin/env python3
"""The recheck table (linux-recheck/): rows slower than 1.4.1 in the first pass, measured again with more runs or pinned
to one CPU. Usage: summarize_rechecks.py DIR"""
import json
import re
import sys
from pathlib import Path
from statistics import median

sys.path.insert(0, str(Path(__file__).resolve().parent))
from summarize_extras import cell  # noqa: E402  (the same medians and Mann-Whitney test)

d = Path(sys.argv[1])
A, C = "1.4.1", "candidate"
rows = []


def jsonl(name):
    p = d / name
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip().startswith("{")] if p.exists() else []


for name, how in (("bigtree.jsonl", "24 runs"), ("bigtree-1cpu.jsonl", "pinned to one CPU: no search workers, 12 runs")):
    rs = jsonl(name)
    for tool, what in (("grep", "grep `function`"), ("find", "find `readme*`")):
        for key, unit, dg in (("cpu_ms", "client CPU ms", 1), ("wall_ms", "elapsed ms", 1), ("peak_own_mb", "peak private MiB", 1)):
            sel = lambda b: [r[key] for r in rs if r["build"] == b and r["tool"] == tool and r["ok"]]
            rows.append((f"Large tree, {what} in `pi -p`, {unit} ({how})", *cell(sel(A), sel(C), dg)))

rs = jsonl("bigtree-nokept.jsonl")
for key, unit, dg in (("cpu_ms", "client CPU ms", 1), ("wall_ms", "elapsed ms", 1)):
    sel = lambda b: [r[key] for r in rs if r["build"] == b and r["ok"]]
    if rs:
        rows.append((f"Large tree, find `readme*`, {unit}: 1.4.1 / **diagnostic build without kept-walk recording** (12 runs)",
                     *cell(sel(A), sel("nokept"), dg)))
        rows.append((f"Large tree, find `readme*`, {unit}: diagnostic build without kept-walk recording / **candidate** (12 runs)",
                     *cell(sel("nokept"), sel(C), dg)))

p = d / "long-answer.txt"
if p.exists():
    vals = {A: [], C: []}
    for line in p.read_text().splitlines():
        f = line.split()
        if f and f[0] in vals and len(f) > 7 and f[7] != "frames":
            vals[f[0]].append(float(f[4]) * 1000 / float(f[7]))
    rows.append(("60,000-character answer, CPU ms per frame (12 more orders)", *cell(vals[A], vals[C], 3)))

p = d / "quit-pinned.txt"
if p.exists():
    runs = {A: [], C: []}
    for line in p.read_text().splitlines():
        n, _, js = line.partition(" ")
        if js.startswith("{"):
            runs[n].append(json.loads(js))
    for key, unit in (("quit_ms", "keypress to exit, ms"), ("quit_cpu_ms", "CPU ms")):
        rows.append((f"`/quit` after resuming 2,292 entries, {unit} (pinned to one CPU, 12 runs)",
                     *cell([r[key] for r in runs[A]], [r[key] for r in runs[C]], 1)))

rs = jsonl("turn-quit4000.jsonl")
if rs:
    rows.append(("fullscreen `/quit` after 4,000 turns, CPU ms (10 runs)",
                 *cell([r["quit_cpu_ms"] for r in rs if r["build"] == A], [r["quit_cpu_ms"] for r in rs if r["build"] == C], 1)))

for name, how in (("search-memory-long-hold.jsonl", "kernel corpus, holds to 120 s"),
                  ("search-memory-1cpu.jsonl", "kernel corpus, pinned to one CPU: no search workers")):
    rs = [r for r in jsonl(name) if r["calls"] == r["expected_calls"]]
    if not rs:
        continue
    keys = [k for k in rs[0] if re.fullmatch(r"(start|peak|last_call|after[\d.]+s)_mb|max_threads|after[\d.]+s_threads|calls_s", k)]
    for key in keys:
        rows.append((f"search memory, {how}: {key}", *cell([r[key] for r in rs if r["build"] == A],
                                                         [r[key] for r in rs if r["build"] == C], 1)))

print(f"| Recheck | n | {A} / **{C}** |\n|---|---:|---|")
for label, text, n in rows:
    if text != "-":
        print(f"| {label} | {n} | {text} |")
