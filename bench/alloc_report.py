#!/usr/bin/env python3
"""Joins the compiler's allocation report (BUN_JSC_aotEscapeReportPath, one "site" line per allocation the compiled code makes)
with the counts a build compiled with BUN_JSC_aotCountAllocations=1 writes at exit (BUN_JSC_aotAllocationCountsPath, one file
per process), and says what share of what Pi allocates could do without the heap, by what the escape analysis found.

Usage: bench/alloc_report.py SITES.tsv COUNTS_DIR [--top N] [--json OUT]
       bench/alloc_report.py SITES.tsv --functions [NAME...]
  COUNTS_DIR: a folder of counts-*.txt files, or a folder of such folders (one per workload: each is reported, then all).
  --functions: no counts; per function (as compiled, with what is inlined into it), each allocation and why it escapes.

Classes of a site, from every reason the analysis found (not only the first; past a merge, what becomes of the merged value):
  stays          nothing but the function (and what is inlined into it) sees it, or it is only lent to known functions that
                 keep nothing: it could live in the frame today.
  stays-past-phi it is merged with other values (a phi) and the merged value stays: a phi-aware analysis would keep it.
  calls-only     it escapes only by being passed in calls whose callee is not proven (a method, a variable, a parameter, a
                 built-in) or keeps it: the ceiling of interprocedural summaries ("the callee keeps nothing").
  returned       returned (perhaps also passed in calls): only inlining into the caller, or the caller's analysis, helps.
  homed          in a frame slot an exception handler reads (a function with try/catch), otherwise as above.
  stored         stored in a property, an element, a literal or a closure's environment that is itself on the heap.
  other          thrown, iterated, converted, suspended, constructed, or something not reckoned with.
  not-analyzed   strings, regular expressions, promises, generators, arguments objects: the analysis does not look at them.
  elided         the compiler already makes no object (read-only literal replaced by its values, values returned in
                 registers, an argument list passed on).
  promoted       an environment whose variables became locals.
"""
import collections
import json
import sys
from pathlib import Path

CALLS = {
    "passed to what was read from a property", "receiver of a call of what was read from it or another",
    "passed to one of the language's own functions", "passed to a closure that is made here",
    "passed to a function that was itself passed in", "passed to what was read from a variable, not proven",
    "passed to something else", "passed to a known function that lets it out", "passed in a call that takes a list, or constructs",
    "passed in a tail call",
}
LENT = "STAYS: lent to what gives it back"
RETURNED = "returned"
PHI = "one of several things a variable may hold (phi)"
HOMED = "in a variable that a handler reads"
STORED = {"stored in a property or an element", "part of an object or an array that is made", "stored in a variable of an environment",
          "scope of a closure or environment that escapes", "scope of a closure whose code may let its scope out"}


def classify(status, first, reasons):
    if status != "made":
        return status
    if first == "-":
        return "not-analyzed"
    rs = set(r for r in reasons.split(";") if r and r != "-") - {LENT}
    if not rs:
        return "stays"
    if rs == {PHI}:
        return "stays-past-phi"
    rs.discard(PHI)
    if rs <= CALLS:
        return "calls-only"
    if rs <= CALLS | {RETURNED}:
        return "returned"
    if HOMED in rs and rs <= CALLS | {RETURNED, HOMED}:
        return "homed"
    if rs & STORED and rs <= CALLS | STORED | {RETURNED, HOMED}:
        return "stored"
    return "other"


def read_sites(path):
    sites = {}
    for line in open(path, encoding="utf-8", errors="replace"):
        f = line.rstrip("\n").split("\t")
        if len(f) < 13 or f[0] != "site":
            continue
        sites[int(f[1])] = dict(status=f[2], kind=f[3], opcode=f[4], first=f[5], reasons=f[6], where=f[7], props=int(f[8] or 0),
                                code=f[9], offset=int(f[10]), outer=f[11], text=f[12], unreckoned=f[13] if len(f) > 13 else "-")
    return sites


def read_counts(folder):
    counts = collections.Counter()
    nbytes = collections.Counter()
    heap = 0
    processes = 0
    for f in sorted(Path(folder).glob("counts-*.txt")):
        for line in open(f):
            p = line.rstrip("\n").split("\t")
            if p[0] == "process":
                processes += 1
                heap += int(p[3])
            elif p[0] == "count":
                counts[int(p[1])] += int(p[2])
                nbytes[int(p[1])] += int(p[3])
    return dict(counts=counts, bytes=nbytes, heap=heap, processes=processes)


def summarize(sites, data, top):
    counts, nbytes = data["counts"], data["bytes"]
    by_class = collections.Counter()
    by_class_bytes = collections.Counter()
    by_kind = collections.Counter()
    by_kind_bytes = collections.Counter()
    by_first = collections.Counter()
    stack_ok = 0
    stack_ok_bytes = 0
    unknown = 0
    loop_bounds = collections.Counter()
    for site, n in counts.items():
        s = sites.get(site)
        if not s:
            unknown += n
            continue
        if s["status"] == "loop-bound":
            # Not an allocation: how often a loop with a narrowed bound was entered (narrowLoopBounds()).
            loop_bounds[site] += n
            continue
        c = classify(s["status"], s["first"], s["reasons"])
        by_class[c] += n
        by_class_bytes[c] += nbytes[site]
        by_kind[s["kind"]] += n
        by_kind_bytes[s["kind"]] += nbytes[site]
        by_first[s["first"] if s["first"] != "-" else "(not analyzed: " + s["kind"] + ")"] += n
        # A frame can hold it today: it stays and its size is known when the code is compiled.
        if c in ("stays", "stays-past-phi") and s["opcode"] in ("op_new_object", "op_create_this", "op_new_array", "op_new_func", "op_new_func_exp", "op_create_lexical_environment"):
            stack_ok += n
            stack_ok_bytes += nbytes[site]
    total = sum(counts.values())
    total_bytes = sum(nbytes.values())
    ranked = sorted(counts.items(), key=lambda kv: -kv[1])[:top]
    top_rows = []
    for site, n in ranked:
        s = sites.get(site, {})
        top_rows.append(dict(site=site, count=n, bytes=nbytes[site], kind=s.get("kind"), opcode=s.get("opcode"),
                             cls=classify(s["status"], s["first"], s["reasons"]) if s else "?", reasons=s.get("reasons"),
                             where=s.get("where"), code=s.get("code"), outer=s.get("outer"), text=s.get("text", "")[:70]))
    bound_rows = [dict(site=site, count=n, code=sites[site]["code"], text=sites[site]["text"][:90]) for site, n in loop_bounds.most_common(top)]
    return dict(loop_bound_sites=sum(1 for s in sites.values() if s["status"] == "loop-bound"), loop_bound_entries=sum(loop_bounds.values()),
                loop_bounds_entered=len(loop_bounds), loop_bounds_top=bound_rows, processes=data["processes"], heap_bytes=data["heap"], counted=total, counted_bytes=total_bytes, unknown_sites=unknown,
                by_class=dict(by_class), by_class_bytes=dict(by_class_bytes), by_kind=dict(by_kind), by_kind_bytes=dict(by_kind_bytes),
                by_first=dict(by_first.most_common(30)), stack_ok=stack_ok, stack_ok_bytes=stack_ok_bytes, top=top_rows)


def pct(a, b):
    return f"{100 * a / b:.1f}%" if b else "-"


def print_summary(name, r):
    print(f"## {name}\n")
    print(f"processes {r['processes']}; heap bytes allocated (first VM of each process, cells and extra memory) {r['heap_bytes']:,}; "
          f"allocations made by compiled code {r['counted']:,} ({r['counted_bytes']:,} bytes, "
          f"{pct(r['counted_bytes'], r['heap_bytes'])} of the heap's bytes)\n")
    print("| class | allocations | share | bytes | share |")
    print("|---|---:|---:|---:|---:|")
    for c in ("stays", "stays-past-phi", "calls-only", "returned", "homed", "stored", "other", "not-analyzed", "elided", "promoted"):
        print(f"| {c} | {r['by_class'].get(c, 0):,} | {pct(r['by_class'].get(c, 0), r['counted'])} | {r['by_class_bytes'].get(c, 0):,} | {pct(r['by_class_bytes'].get(c, 0), r['counted_bytes'])} |")
    print(f"\nframe-allocatable (stays or stays past a phi, size known when compiled): {r['stack_ok']:,} ({pct(r['stack_ok'], r['counted'])}), {r['stack_ok_bytes']:,} bytes\n")
    print("| kind | allocations | share | bytes | share |")
    print("|---|---:|---:|---:|---:|")
    for k, n in sorted(r["by_kind"].items(), key=lambda kv: -kv[1]):
        print(f"| {k} | {n:,} | {pct(n, r['counted'])} | {r['by_kind_bytes'][k]:,} | {pct(r['by_kind_bytes'][k], r['counted_bytes'])} |")
    print("\n| first reason | allocations | share |")
    print("|---|---:|---:|")
    for k, n in r["by_first"].items():
        print(f"| {k} | {n:,} | {pct(n, r['counted'])} |")
    if r["loop_bound_sites"]:
        print(f"Loops with a narrowed bound or start: {r['loop_bound_sites']:,} narrowings compiled, {r['loop_bounds_entered']:,} of them entered, "
              f"{r['loop_bound_entries']:,} entries in all\n")
        print("| site | entries | code | text |")
        print("|---:|---:|---|---|")
        for t in r["loop_bounds_top"]:
            text = (t["text"] or "").replace("|", "\\|")
            print(f"| {t['site']} | {t['count']:,} | {t['code']} | `{text}` |")
        print()
    print("\n| site | count | bytes | kind | class | reasons | in | code | text |")
    print("|---:|---:|---:|---|---|---|---|---|---|")
    for t in r["top"]:
        text = (t["text"] or "").replace("|", "\\|")
        print(f"| {t['site']} | {t['count']:,} | {t['bytes']:,} | {t['kind']} | {t['cls']} | {t['reasons']} | {t['where']} | {t['code']} | `{text}` |")
    print()


def print_functions(sites, names):
    by_function = collections.defaultdict(list)
    for number, s in sorted(sites.items()):
        by_function[s["outer"]].append((number, s))
    for outer, rows in by_function.items():
        if names and not any(outer.startswith(n + "@") for n in names):
            continue
        made = sum(1 for _, s in rows if s["status"] == "made")
        staying = sum(1 for _, s in rows if classify(s["status"], s["first"], s["reasons"]) in ("stays", "stays-past-phi", "elided", "promoted"))
        print(f"{outer}: {len(rows)} allocations, {made} made, {staying} without the heap or could be")
        for number, s in rows:
            why = s["reasons"] if s["reasons"] != "-" else s["first"]
            extra = f" [not reckoned with: {s['unreckoned']}]" if s["unreckoned"] != "-" else ""
            print(f"  site {number} {s['status']} {s['kind']} ({s['opcode']}, {s['code']}+{s['offset']}{', ' + s['where'] if s['where'] != '-' else ''}): "
                  f"{classify(s['status'], s['first'], s['reasons'])}: {why}{extra}")
            if s["text"]:
                print(f"      {s['text'][:120]}")


def main():
    args = sys.argv[1:]
    if len(args) >= 2 and args[1] == "--functions":
        print_functions(read_sites(args[0]), args[2:])
        return
    top = 25
    if "--top" in args:
        i = args.index("--top"); top = int(args[i + 1]); del args[i:i + 2]
    out = None
    if "--json" in args:
        i = args.index("--json"); out = args[i + 1]; del args[i:i + 2]
    sites = read_sites(args[0])
    folder = Path(args[1])
    groups = [folder] if list(folder.glob("counts-*.txt")) else sorted(p for p in folder.iterdir() if p.is_dir())
    results = {}
    merged = dict(counts=collections.Counter(), bytes=collections.Counter(), heap=0, processes=0)
    for g in groups:
        data = read_counts(g)
        results[g.name] = summarize(sites, data, top)
        merged["counts"].update(data["counts"]); merged["bytes"].update(data["bytes"])
        merged["heap"] += data["heap"]; merged["processes"] += data["processes"]
        print_summary(g.name, results[g.name])
    if len(groups) > 1:
        results["all"] = summarize(sites, merged, top)
        print_summary("all workloads", results["all"])
    if out:
        Path(out).write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
