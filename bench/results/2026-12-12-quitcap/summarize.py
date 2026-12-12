#!/usr/bin/env python3
"""Medians of the /quit measurements: resume-quit.jsonl (../../exit_rows.py) and turn-quit.jsonl (../../turn_cost.py).

usage: summarize.py DIR [DIR...]   (each DIR holds either file or both)
"""
import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path


def med(values):
    values = [v for v in values if v is not None]
    return (round(statistics.median(values), 1), round(min(values), 1), round(max(values), 1), len(values)) if values else None


def fmt(m):
    return "-" if m is None else f"{m[0]} ({m[1]}-{m[2]}, n={m[3]})"


for folder in map(Path, sys.argv[1:]):
    print(f"## {folder}")
    rows = defaultdict(lambda: defaultdict(list))
    path = folder / "resume-quit.jsonl"
    if path.exists():
        for line in path.read_text().splitlines():
            r = json.loads(line)
            key = ("resume", r["entries"], r["mode"])
            rows[key][r["build"]].append(r)
    path = folder / "turn-quit.jsonl"
    if path.exists():
        for line in path.read_text().splitlines():
            r = json.loads(line)
            key = ("turns", r["turns"], "fullscreen" if r["mode"] == "fullscreen" else "regular")
            rows[key][r["build"]].append(r)
    print("| session | mode | build | /quit CPU ms | /quit M instructions | KB written |")
    print("|---|---|---|---:|---:|---:|")
    for key in sorted(rows):
        kind, size, mode = key
        for build, records in sorted(rows[key].items()):
            cpu = med([r.get("quit_cpu_ms") for r in records])
            instr = med([r.get("quit_instr_m", r.get("quit_minstr")) for r in records])
            kb = med([r.get("kb_written") for r in records]) if kind == "resume" else None
            label = f"{size} entries resumed" if kind == "resume" else f"{size} turns"
            print(f"| {label} | {mode} | {build} | {fmt(cpu)} | {fmt(instr)} | {fmt(kb)} |")
