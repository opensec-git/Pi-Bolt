#!/usr/bin/env python3
"""cmp.py N EXE [EXE...]: runs each micro executable N times, alternating, and prints the median time of each row (ms) per
executable; the first of the two rounds a program makes is a warm-up and is dropped. Env per executable: NAME=EXE:VAR=VALUE,...
A row whose result ("= N") differs between executables is marked DIFFERENT."""
import os, re, statistics, subprocess, sys
n = int(sys.argv[1]); specs = sys.argv[2:]
exes = []
for spec in specs:
    exe, _, env = spec.partition(":")
    e = dict(os.environ)
    for kv in filter(None, env.split(",")):
        k, _, v = kv.partition("=")
        e[k] = v
    exes.append((spec, exe, e))
rows, results = {}, {}
for _ in range(n):
    for spec, exe, env in exes:
        out = subprocess.run([os.path.abspath(exe)], capture_output=True, text=True, env=env).stdout
        seen = {}
        for line in out.splitlines():
            m = re.match(r"(.*?)\s+([0-9.]+) ms(?:\s+= (\S+))?", line)
            if not m:
                if line.startswith("WRONG"): print(spec, line)
                continue
            name = m.group(1).strip(); seen[name] = seen.get(name, 0) + 1
            results.setdefault(name, set()).add(m.group(3))
            if seen[name] == 1: continue
            rows.setdefault(name, {}).setdefault(spec, []).append(float(m.group(2)))
w = max(14, max(len(s) for s in specs) + 2)
print("row".ljust(36) + "".join(s.rjust(w) for s in specs))
for name, by in rows.items():
    mark = "  DIFFERENT" if len(results[name]) > 1 else ""
    print(name.ljust(36) + "".join(f"{statistics.median(by.get(s, [0])):{w}.1f}" for s in specs) + mark)
