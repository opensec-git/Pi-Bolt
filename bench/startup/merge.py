"""Merges the last run's pm marks (events only, or all with --mods) and syscall log (main thread) by instruction count.
merge.py PM SYSL [FROM_EVENT] [TO_EVENT] [--mods]"""
import sys
pm, sl = sys.argv[1], sys.argv[2]; a = sys.argv[3] if len(sys.argv) > 3 and not sys.argv[3].startswith("--") else None
b = sys.argv[4] if len(sys.argv) > 4 and not sys.argv[4].startswith("--") else None; mods = "--mods" in sys.argv
def last_run(path, parse):
    runs = []
    for line in open(path):
        if line.startswith("#"): runs.append([]); continue
        r = parse(line.rstrip("\n").split("\t"))
        if r: runs[-1].append(r)
    return runs[-1]
P = last_run(pm, lambda f: (int(f[1]), ("EV " if f[0] in "039" else ("BEGIN " if f[0] == "1" else "END ")) + f[3]) if (f[0] in "039" or mods) else None)
S = last_run(sl, lambda f: (int(f[0]), "  sys " + f[2]) if f[1] == "1" else None)
allr = sorted(P + S)
on = a is None; prev = None
for i, s in allr:
    if not on and s.startswith("EV " + a): on = True
    if on:
        print(f"{i/1e6:9.2f} {((i - prev)/1e6 if prev else 0):+7.2f}  {s[:150]}"); prev = i
    if on and b and s.startswith("EV " + b): break
