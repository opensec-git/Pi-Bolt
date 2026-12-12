#!/usr/bin/env python3
"""prof_where.py DIR [--stubs BUILDLOG] [--symbols RUNTIME] [--functions N] [--runs N]: where the main thread was in the
samples prof-hook.js collected in DIR: in a function's own compiled code, in a stub (named from the "AOT: stub NAME OFFSET"
lines of a build made with BUN_JSC_verboseAOTCompilation=1), in the interpreter, or in other code (named from RUNTIME's symbols,
`nm` of the unstripped runtime, bun-profile; addresses outside it are JIT code). Prints the totals, then the same for the N
functions with the most samples."""
import argparse, bisect, collections, glob, json, re, subprocess

ap = argparse.ArgumentParser()
ap.add_argument("dir")
ap.add_argument("--stubs")
ap.add_argument("--symbols")
ap.add_argument("--functions", type=int, default=25)
ap.add_argument("--runs", type=float, default=1)
ap.add_argument("--only", help="a regular expression: only functions whose key matches")
a = ap.parse_args()

stubs = []
if a.stubs:
    seen = set()
    for line in open(a.stubs, errors="replace"):
        m = re.match(r"AOT: stub (\S+) (\d+)$", line.strip())
        if m and (m.group(1), m.group(2)) not in seen:
            seen.add((m.group(1), m.group(2)))
            stubs.append((int(m.group(2)), m.group(1)))
    stubs.sort()
stub_offsets = [o for o, _ in stubs]
syms, sym_addrs, text_end = [], [], 0
if a.symbols:
    out = subprocess.run(["nm", "-C", "--defined-only", "-n", a.symbols], capture_output=True, text=True).stdout
    for line in out.splitlines():
        parts = line.split(" ", 2)
        if len(parts) == 3 and parts[1] in "tTwW":
            syms.append((int(parts[0], 16), parts[2]))
    sym_addrs = [s[0] for s in syms]
    text_end = sym_addrs[-1] + 65536 if syms else 0


def short(name):
    name = re.sub(r"\(.*", "", name)
    name = re.sub(r"<[^<>]*>", "", name)
    return name[-70:]


def name_of(top):
    if top.startswith("stub:"):
        off = int(float(top[5:]))
        i = bisect.bisect_right(stub_offsets, off) - 1
        return "stub " + (stubs[i][1] if i >= 0 else "?")
    if top.startswith("pc:"):
        pc = int(top[3:], 16)
        if syms and sym_addrs[0] <= pc < text_end:
            i = bisect.bisect_right(sym_addrs, pc) - 1
            return "c++ " + short(syms[i][1])
        return "jit code" if syms else "other"
    return top


per = collections.defaultdict(collections.Counter)
totals = collections.Counter()
interval = 1000
for f in glob.glob(f"{a.dir}/prof-*.json"):
    j = json.load(open(f))
    interval = j["intervalUs"]
    for k, v in j.get("where", {}).items():
        fn, top = k.rsplit("\t", 1)
        if a.only and not re.search(a.only, fn):
            continue
        n = name_of(top)
        per[fn][n] += v
        totals[n] += v
ms = interval / 1000 / a.runs
all_ = sum(totals.values()) or 1


def family(n):
    return re.sub(r"(ThunksOf)?([A-Z][a-z]+[A-Za-z]*?)(\d+|ForCount\d+)?$", r"\2", n)


print(f"all: {all_ * ms:.0f} ms")
for n, c in totals.most_common(45):
    print(f"  {c * ms:8.1f} ms {100 * c / all_:5.1f}%  {n}")
fns = sorted(per, key=lambda k: -sum(per[k].values()))[: a.functions]
for fn in fns:
    c = per[fn]
    tot = sum(c.values())
    print(f"{tot * ms:8.1f} ms  {fn.replace(chr(9), ' @')}:  " + ", ".join(f"{n} {100 * v / tot:.0f}%" for n, v in c.most_common(6)))
