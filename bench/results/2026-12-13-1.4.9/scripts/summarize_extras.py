#!/usr/bin/env python3
"""Tables of the rows the w142 rounds added (run-extras.sh / run-extras-mac.sh output folders): editor keys in long
prompts, /quit, per-turn cost against session length, the long 100-prompt session's memory, the search corpus and the
memory of the search workers and kept walks. Each cell is BASE / **CANDIDATE** (change, p): medians, two-sided
Mann-Whitney U (search: Wilcoxon signed-rank over the corpus steps, paired by step); * = p < 0.05.

The 1.4.2 round's script with two more tables (this round): `opensec-pi-todo` undeclared and declared read-only over 50
prompts (`long_session.py --package`, build names BUILD/VARIANT), and the extensions' 1st, 2nd and 3rd start in a new home
(`ext_starts.py`). Run it once per pair of builds (--base, --cand); --rg names a third build shown for reference in the search
table (none in this round's Linux runs: pass a name that is not there).

Usage: summarize_extras.py DIR [--base 1.4.1] [--cand candidate] [--rg rg] [--mac] [--todo-extra FILE]
"""
import argparse
import collections
import json
import math
from pathlib import Path
from statistics import median

worse = []


def mann_whitney_p(a, b):
    n1, n2 = len(a), len(b)
    if n1 < 3 or n2 < 3:
        return None
    ranked = sorted([(v, 0) for v in a] + [(v, 1) for v in b])
    ranks, i, ties = [0.0] * len(ranked), 0, 0.0
    while i < len(ranked):
        j = i
        while j + 1 < len(ranked) and ranked[j + 1][0] == ranked[i][0]:
            j += 1
        for k in range(i, j + 1):
            ranks[k] = (i + j) / 2 + 1
        t = j - i + 1
        ties += t ** 3 - t
        i = j + 1
    r1 = sum(r for r, (_, g) in zip(ranks, ranked) if g == 0)
    u = r1 - n1 * (n1 + 1) / 2
    n = n1 + n2
    sigma = math.sqrt(n1 * n2 / 12 * ((n + 1) - ties / (n * (n - 1))))
    if sigma == 0:
        return 1.0
    z = (abs(u - n1 * n2 / 2) - 0.5) / sigma
    return math.erfc(max(z, 0) / math.sqrt(2))


def wilcoxon_p(diffs):
    """Two-sided Wilcoxon signed-rank p, normal approximation with tie correction (zeros dropped)."""
    d = [x for x in diffs if x != 0]
    n = len(d)
    if n < 6:
        return None
    ranked = sorted(d, key=abs)
    ranks, i, ties = [0.0] * n, 0, 0.0
    while i < n:
        j = i
        while j + 1 < n and abs(ranked[j + 1]) == abs(ranked[i]):
            j += 1
        for k in range(i, j + 1):
            ranks[k] = (i + j) / 2 + 1
        t = j - i + 1
        ties += t ** 3 - t
        i = j + 1
    w = sum(r for r, x in zip(ranks, ranked) if x > 0)
    mean = n * (n + 1) / 4
    sigma = math.sqrt(n * (n + 1) * (2 * n + 1) / 24 - ties / 48)
    z = (abs(w - mean) - 0.5) / sigma if sigma else 0
    return math.erfc(max(z, 0) / math.sqrt(2))


def fmt_p(p):
    return "-" if p is None else ("<0.001" if p < 0.001 else f"{p:.3f}")


def num(v, digits):
    if v is None:
        return "-"
    if abs(v) >= 1000:
        return f"{v:,.0f}"
    return f"{v:.{digits}f}"


def cell(a, b, digits=2, label=""):
    """BASE / **CAND** (change, p) from two lists of runs."""
    a = [x for x in a if x is not None]
    b = [x for x in b if x is not None]
    if not a or not b:
        return "-", None
    ma, mb = median(a), median(b)
    ch = (mb / ma - 1) * 100 if ma else 0.0
    p = mann_whitney_p(a, b)
    star = "*" if p is not None and p < 0.05 else ""
    if label and ch > 3 and p is not None and p < 0.05:
        worse.append(f"{label}: {num(ma, digits)} -> {num(mb, digits)} ({ch:+.1f}%, n={len(a)}/{len(b)}, p={fmt_p(p)})")
    return f"{num(ma, digits)} / **{num(mb, digits)}** ({ch:+.1f}%{star}, p {fmt_p(p)})", min(len(a), len(b))


def jsonl(path):
    if not path.exists():
        return []
    return [json.loads(l) for l in path.read_text().splitlines() if l.strip().startswith("{")]


def table(title, rows):
    rows = [r for r in rows if r[1] != "-"]
    if not rows:
        return
    print(f"\n### {title}\n\n| Measurement | n | {A} / **{C}** |\n|---|---:|---|")
    for label, (text, n) in [(r[0], r[1:]) for r in rows]:
        print(f"| {label} | {n} | {text} |")


def editor(d, mac):
    rows = jsonl(d / "editor-keys.jsonl")
    out = []
    for lines in sorted({r["lines"] for r in rows}):
        sel = lambda b, k: [r.get(k) for r in rows if r["build"] == b and r["lines"] == lines]
        for key, what, dg in (("end_cpu_ms", "key at the end, CPU ms", 3), ("mid_cpu_ms", "key in the middle, CPU ms", 3),
                              ("arrow_cpu_ms", "up arrow in the middle, CPU ms", 3), ("end_echo_ms", "echo at the end, ms", 3),
                              ("end_minstr", "key at the end, instructions M", 2), ("mid_minstr", "key in the middle, instructions M", 2)):
            if mac and key.endswith("_ms") and key != "end_echo_ms":
                continue
            label = f"{lines:,}-line prompt: {what}"
            out.append((label, *cell(sel(A, key), sel(C, key), dg, f"{HOST} {label}")))
    table("Editor keys in long prompts (`editor_keys.py`, median of the keys of each run)", out)


def quit_rows(d, mac):
    path = d / "quit.txt"
    if not path.exists():
        return
    runs = collections.defaultdict(list)
    for line in path.read_text().splitlines():
        name, _, js = line.partition(" ")
        if js.startswith("{"):
            r = json.loads(js)
            runs[(name, r["entries"])].append(r)
    out = []
    for entries, what in ((0, "new session"), (2292, "after resuming 2,292 entries")):
        for key, unit, dg in (("quit_ms", "keypress to exit, ms", 1), ("quit_cpu_ms", "CPU ms", 1), ("quit_instr_m", "instructions M", 0)):
            if mac and key != "quit_instr_m" and key != "quit_ms":
                continue
            label = f"`/quit` {what} (fullscreen), {unit}"
            out.append((label, *cell([r.get(key) for r in runs[(A, entries)]], [r.get(key) for r in runs[(C, entries)]], dg,
                                     f"{HOST} {label}")))
    table("Exit (`resume_quit.py`)", out)


def turn(d, mac):
    rows = jsonl(d / "turn.jsonl")
    out = []
    key = "minstr" if mac else "cpu_ms"
    for mode in ("rpc", "tui", "fullscreen"):
        for turns in sorted({r["turns"] for r in rows}):
            sel = lambda b: [p[key] / 5 for r in rows if r["build"] == b and r["mode"] == mode and r["turns"] == turns
                             for p in r["prompts"] if p.get(key) is not None]
            label = f"{mode}, {turns:,} turns in the session: {'instructions M' if mac else 'CPU ms'} per model turn"
            out.append((label, *cell(sel(A), sel(C), 2, f"{HOST} {label}")))
    for turns in sorted({r["turns"] for r in rows}):
        q = "quit_minstr" if mac else "quit_cpu_ms"
        sel = lambda b: [r.get(q) for r in rows if r["build"] == b and r["mode"] == "fullscreen" and r["turns"] == turns]
        label = f"fullscreen `/quit` after {turns:,} turns, {'instructions M' if mac else 'CPU ms'}"
        out.append((label, *cell(sel(A), sel(C), 1, f"{HOST} {label}")))
    table("Per-turn cost against session length (`turn_cost.py`, paced 2 ms, per measured prompt / 5 model turns)", out)


def long(d, mac):
    rows = jsonl(d / "long.jsonl")
    out = []
    for lab in ("prompt20", "prompt60", "prompt100", "prompt100+12s"):
        sel = lambda b: [r["mem"]["own"] for r in rows if r["build"] == b and r["label"] == lab]
        label = f"long session, own memory MB at {lab.replace('prompt', 'prompt ').replace('+', ', ')}"
        out.append((label, *cell(sel(A), sel(C), 1, f"{HOST} {label}")))
    sel = lambda b: [r["cpu_ms"] for r in rows if r["build"] == b and r["label"] == "prompt100"]
    out.append(("long session, CPU ms at prompt 100", *cell(sel(A), sel(C), 0, f"{HOST} long session CPU")))
    table("Long session: 100 prompts, 500 model turns (`memory/account.py --scenario long`)", out)


def search(d, mac):
    metric = "turn_ms"
    printed = False
    for path in sorted(d.glob("search-*.jsonl")):
        if path.name == "search-memory.jsonl":
            continue
        rows = jsonl(path)
        cond = path.stem.split("-", 2)[2]
        tree = path.stem.split("-")[1]
        firsts = cond in ("cold", "fresh")
        per = collections.defaultdict(lambda: collections.defaultdict(list))
        hashes = collections.defaultdict(dict)
        for r in rows:
            if r.get(metric) is None or r.get("build", "").endswith("-alone"):
                continue
            if r["rep"] == 0:
                # (Before the warm rows' first calls are left out below: the 1.4.2 round's script recorded no result for
                # them, so its warm "same results" column compared nothing.)
                hashes[r["step"]].setdefault(r["build"], r["sorted_hash"])
            if cond == "warm" and r["rep"] == 0:
                continue  # repeated calls only (as the search round's tables)
            if cond == "cold" and r["rep"] != 0:
                continue  # the call after the eviction
            per[r["build"]][r["step"]].append(r[metric])
            per[r["build"] + "#cpu"][r["step"]].append(r["instr_m"] if mac and r.get("instr_m") else r["cpu_ms"])
        steps = sorted(set(per[A]) & set(per[C]))
        if not steps:
            continue
        if not printed:
            print(f"\n### Search corpus (`search_bench.py`; `{metric}`: tool call sent to Pi's next request)\n")
            print(f"| tree, condition | steps | median ms {A} / **{C}**" + (f" / {RG}" if not mac else "") +
                  f" | geometric mean {C} / {A} (p) | {'instructions' if mac else 'CPU'} {C} / {A} (p)" + (f" | {C} / {RG} | {A} / {RG}" if not mac else "") +
                  " | same results |")
            print("|---|---:|---|---|---|" + ("---|---|" if not mac else "") + "---|")
            printed = True
        def gm(x, y):
            logs = [math.log(median(per[x][s]) / median(per[y][s])) for s in steps if per[x][s] and per[y][s] and median(per[y][s]) > 0 and median(per[x][s]) > 0]
            return math.exp(sum(logs) / len(logs)), wilcoxon_p(logs)
        g, p = gm(C, A)
        gc, pc = gm(C + "#cpu", A + "#cpu")
        allmed = lambda b: median(v for s in steps for v in per[b][s]) if per[b] else None
        same = sum(1 for s in steps if hashes[s].get(A) == hashes[s].get(C))
        star = "*" if p is not None and p < 0.05 else ""
        label = f"{tree}, {cond}"
        if g > 1.03 and p is not None and p < 0.05:
            worse.append(f"{HOST} search {label}: geometric mean {g:.2f}x of {A} (p={fmt_p(p)})")
        line = f"| {label} | {len(steps)} | {num(allmed(A), 1)} / **{num(allmed(C), 1)}**"
        if not mac:
            line += f" / {num(allmed(RG), 1)}" if per[RG] else " / -"
        line += f" | **{g:.2f}**{star} (p {fmt_p(p)}) | {gc:.2f}{'*' if pc is not None and pc < 0.05 else ''} (p {fmt_p(pc)})"
        if not mac:
            if per[RG]:
                line += f" | {gm(C, RG)[0]:.2f} | {gm(A, RG)[0]:.2f}"
            else:
                line += " | - | -"
        line += f" | {same} of {len(steps)} |"
        print(line)


def search_memory(d):
    rows = jsonl(d / "search-memory.jsonl")
    if not rows:
        return
    out = []
    for tree in sorted({r["tree"] for r in rows}):
        for key, what in (("start_mb", "started, before the first call"), ("peak_mb", "peak during the calls"),
                          ("last_call_mb", "at the request after the last call"), ("after1s_mb", "1 s after the last call"),
                          ("after12s_mb", "12 s after"), ("after35s_mb", "35 s after (workers idle-ended)"),
                          ("max_threads", "threads, most during the calls"), ("after35s_threads", "threads 35 s after"),
                          ("calls_s", "seconds for all calls")):
            sel = lambda b: [r.get(key) for r in rows if r["build"] == b and r["tree"] == tree and r["calls"] == r["expected_calls"]]
            label = f"{tree}: {what}" + ("" if "threads" in key or key == "calls_s" else ", private MiB")
            out.append((label, *cell(sel(A), sel(C), 1 if key != "max_threads" else 0,
                                     f"{HOST} search memory {label}" if key.endswith("_mb") else "")))
    table("Memory with the search workers and kept walks (`scripts/search_memory.py`, Private_Dirty)", out)


def ext_todo(d, mac, more=()):
    rows = [r for r in jsonl(d / "ext-todo.jsonl") if "error" not in r]
    for path in more:
        rows += [r for r in jsonl(Path(path)) if "error" not in r]
    if not rows:
        return
    variants = [f"{A}/todo", f"{C}/todo", f"{C}/todo-ro", f"{C}/none"]
    ro_base = any(r["build"] == f"{A}/todo-ro" for r in rows)
    if ro_base:
        variants.insert(1, f"{A}/todo-ro")
    key = "instr_m_per_prompt" if mac else "cpu_ms_per_prompt"
    unit = "instructions M per prompt" if mac else "CPU ms per prompt"
    print(f"\n### `opensec-pi-todo` over 50 prompts (`long_session.py --prompts 50 --every 10 --package`), medians (range)\n")
    extra = f" | {C}/todo-ro vs {A}/todo-ro" if ro_base else ""
    print("| prompts | what | " + " | ".join(variants) + f" | {C}/todo vs {A}/todo | {C}/todo-ro vs {C}/todo{extra} |")
    print("|---:|---|" + "---:|" * len(variants) + "---|---|" + ("---|" if ro_base else ""))
    for prompt in sorted({r["prompt"] for r in rows}):
        for k, what in ((key, unit), ("own_mb", "own memory MB"), ("rss_mb", "RSS MB")):
            if prompt != 50 and k != key:
                continue
            sel = lambda v: [r[k] for r in rows if r["build"] == v and r["prompt"] == prompt and r.get(k) is not None]
            cells = []
            for v in variants:
                x = sel(v)
                cells.append(f"{median(x):.1f} ({min(x):.1f}-{max(x):.1f}), n {len(x)}" if x else "-")
            c1, _ = cell(sel(f"{A}/todo"), sel(f"{C}/todo"), 1, f"{HOST} todo undeclared at {prompt} prompts, {what}")
            c2, _ = cell(sel(f"{C}/todo"), sel(f"{C}/todo-ro"), 1)
            c3 = f" | {cell(sel(f'{A}/todo-ro'), sel(f'{C}/todo-ro'), 1, f'{HOST} todo declared at {prompt} prompts, {what}')[0]}" if ro_base else ""
            print(f"| {prompt} | {what} | " + " | ".join(cells) + f" | {c1} | {c2}{c3} |")


def ext_starts(d, mac):
    rows = [r for r in jsonl(d / "ext-starts.jsonl") if r.get("ok")]
    if not rows:
        return
    out = []
    for mode in sorted({r["mode"] for r in rows}):
        n = mode.replace("start", "")
        for k, what, dg in (("instr_m", "instructions M", 0), ("cpu_ms", "CPU ms", 1), ("wall_ms", "wall ms", 1),
                            ("peak_fp_mb", "peak footprint MB", 1), ("peak_own_mb", "peak private MB", 1)):
            if mac and k in ("cpu_ms", "wall_ms", "peak_own_mb") or not mac and k in ("instr_m", "peak_fp_mb"):
                continue
            sel = lambda b: [r.get(k) for r in rows if r["build"] == b and r["mode"] == mode]
            label = f"start {n} in a new home: {what}"
            out.append((label, *cell(sel(A), sel(C), dg, f"{HOST} extensions {label}" if n != "2" else "")))
    table("`pi -p` with `opensec-pi-subagents` and `opensec-pi-todo`, starts in a new home (`ext_starts.py`)", out)


A, C, RG, HOST = "1.4.1", "candidate", "rg", "Linux"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir", type=Path)
    ap.add_argument("--base", default="1.4.1")
    ap.add_argument("--cand", default="candidate")
    ap.add_argument("--rg", default="rg")
    ap.add_argument("--mac", action="store_true")
    ap.add_argument("--todo-extra", action="append", default=[], help="more ext-todo.jsonl files (the rechecks' 1.4.1 runs)")
    a = ap.parse_args()
    global A, C, RG, HOST
    A, C, RG = a.base, a.cand, a.rg
    HOST = "macOS" if a.mac else "Linux"
    editor(a.dir, a.mac)
    quit_rows(a.dir, a.mac)
    turn(a.dir, a.mac)
    long(a.dir, a.mac)
    ext_todo(a.dir, a.mac, a.todo_extra)
    ext_starts(a.dir, a.mac)
    search(a.dir, a.mac)
    if not a.mac:
        search_memory(a.dir)
    print("\n### Worse beyond noise (> 3%, p < 0.05)\n")
    for w in worse or ["none"]:
        print(f"- {w}")


if __name__ == "__main__":
    main()
