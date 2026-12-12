#!/usr/bin/env python3
"""cmp.py N A B [...]: runs each micro executable N times, alternating, and prints the median of each row (ms) per executable."""
import re, statistics, subprocess, sys
n = int(sys.argv[1]); exes = sys.argv[2:]
rows = {}
for _ in range(n):
    for exe in exes:
        out = subprocess.run(["./" + exe], capture_output=True, text=True).stdout
        seen = {}
        for line in out.splitlines():
            m = re.match(r"(.*?)\s+([0-9.]+) ms", line)
            if not m: continue
            name = m.group(1).strip(); seen[name] = seen.get(name, 0) + 1
            if seen[name] == 1: continue  # first round is warm-up
            rows.setdefault(name, {}).setdefault(exe, []).append(float(m.group(2)))
print("row".ljust(32) + "".join(e.rjust(14) for e in exes))
for name, by in rows.items():
    print(name.ljust(32) + "".join(f"{statistics.median(by.get(e, [0])):14.1f}" for e in exes))
