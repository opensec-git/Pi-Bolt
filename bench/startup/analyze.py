"""Summarizes probe files (pm.node output): per run, the pre-JS cost, module-evaluation cost (exclusive, by module and
package) and the cost between trace events. Several runs in one file (split on '# pid'): medians."""
import sys, re, statistics, collections
def runs(path):
    cur = None
    for line in open(path):
        if line.startswith("# pid"):
            if cur: yield cur
            cur = {"total": int(line.split()[-1]), "recs": []}
        else:
            k, i, t, ident = line.rstrip("\n").split("\t", 3)
            cur["recs"].append((int(k), int(i), float(t), ident))
    if cur: yield cur
OVERHEAD = 0  # instructions per mark, subtracted (set with --overhead)
def pkg(ident):
    m = re.search(r"node_modules/((?:@[^/]+/)?[^/]+)", ident)
    if m: return m.group(1)
    m = re.match(r"packages/([^/]+)/", ident)
    return "pi-" + m.group(1) if m else ident
def analyze(run):
    recs = run["recs"]; first = recs[0][1]
    excl = collections.Counter(); stack = []  # (ident, start, child)
    events = []; prev_ev = None
    mod_total = 0; counts = collections.Counter(); seen = collections.Counter()
    for k, i, t, ident in recs:
        if k == 1:
            stack.append([ident, i, 0, 0])
        elif k == 2:
            while stack and stack[-1][0] != ident: stack.pop()  # (an end that was skipped: a throw)
            if not stack: continue
            name, s, child, nmarks = stack.pop()
            incl = i - s
            e = incl - child - OVERHEAD * (2 + nmarks)
            excl[name] += e; counts[name] += 1
            if stack: stack[-1][2] += incl; stack[-1][3] += 2 + nmarks
            else: mod_total += incl
        elif k == 3 or k == 9 or k == 0:
            seen[ident] += 1
            events.append((ident if seen[ident] == 1 else f"{ident} #{seen[ident]}", i, t))
    return first, excl, events, mod_total
def main():
    global OVERHEAD
    args = sys.argv[1:]
    if args and args[0] == "--overhead": OVERHEAD = int(args[1]); args = args[2:]
    path = args[0]; top = int(args[1]) if len(args) > 1 else 40
    all_runs = list(runs(path)); n = len(all_runs)
    firsts = []; excls = collections.defaultdict(list); evs = collections.defaultdict(list); totals = []; modt = []
    for r in all_runs:
        f, ex, ev, mt = analyze(r)
        firsts.append(f); totals.append(r["total"]); modt.append(mt)
        for k, v in ex.items(): excls[k].append(v)
        last = None
        for name, i, t in ev:
            evs[name].append(i)
    med = lambda xs: statistics.median(xs)
    print(f"runs {n}; process instructions {med(totals)/1e6:.1f} M; at first mark (thread) {med(firsts)/1e6:.1f} M; "
          f"top-level module evaluation (sum of outermost) {med(modt)/1e6:.1f} M")
    print("\nevents (thread instructions, median, M; delta from previous):")
    prev = None
    for name in sorted(evs, key=lambda k: med(evs[k])):
        v = med(evs[name]); print(f"  {v/1e6:8.2f}  +{(v-prev)/1e6 if prev else 0:7.2f}  {name} (n={len(evs[name])})"); prev = v
    per = {k: sum(v)/n for k, v in excls.items()}
    bypkg = collections.Counter()
    for k, v in per.items(): bypkg[pkg(k)] += v
    print(f"\nmodule evaluation, exclusive, by package (mean per run, M), total {sum(per.values())/1e6:.1f} M over {len(per)} modules:")
    for k, v in bypkg.most_common(top): print(f"  {v/1e6:7.2f}  {k}")
    print("\nby module:")
    for k, v in sorted(per.items(), key=lambda kv: -kv[1])[:top]: print(f"  {v/1e6:7.3f}  {k}")
main()
