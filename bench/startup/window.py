"""Module evaluation inside a window between two events (first run): window.py FILE EVENT_A EVENT_B [TOP]"""
import sys, collections, re
path, ea, eb = sys.argv[1:4]; top = int(sys.argv[4]) if len(sys.argv) > 4 else 25
runs = []
for line in open(path):
    if line.startswith("# pid"): runs.append([]); continue
    k, i, t, ident = line.rstrip("\n").split("\t", 3); runs[-1].append((int(k), int(i), ident))
recs = runs[-1]
def find(pat, after):
    name, _, occ = pat.partition("#"); occ = int(occ or 1)
    for j, r in enumerate(recs):
        if j > after and r[0] in (0, 3) and r[2].startswith(name):
            occ -= 1
            if occ == 0: return j
a = find(ea, -1); b = find(eb, a)
excl = collections.Counter(); stack = []; marks = 0
for k, i, ident in recs[a:b + 1]:
    if k == 1: stack.append([ident, i, 0]); marks += 1
    elif k == 2 and stack:
        while stack and stack[-1][0] != ident: stack.pop()
        if not stack: continue
        name, s, child = stack.pop(); incl = i - s
        excl[name] += incl - child - 3000
        if stack: stack[-1][2] += incl
def pkg(ident):
    m = re.search(r"node_modules/((?:@[^/]+/)?[^/]+)", ident)
    return m.group(1) if m else (re.match(r"packages/([^/]+)/", ident) or [None, ident])[1]
tot = recs[b][1] - recs[a][1]
print(f"window {tot/1e6:.2f} M; modules evaluated {marks}, their exclusive sum {sum(excl.values())/1e6:.2f} M")
bp = collections.Counter()
for k, v in excl.items(): bp[pkg(k)] += v
for k, v in bp.most_common(12): print(f"  {v/1e6:7.2f}  {k}")
for k, v in excl.most_common(top): print(f"  {v/1e6:7.3f}  {k}")
