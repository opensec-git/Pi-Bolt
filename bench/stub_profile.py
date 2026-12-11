#!/usr/bin/env python3
"""Where a Pi-Bolt process spends its CPU, by compiled function and by the shared stubs of the generic paths (macOS).

The ahead-of-time compiler sends what it cannot prove to shared machine-code routines, the stubs (property access, calls,
arithmetic on unknown types, ...), so the time of a generic path shows up as samples in a stub, with the compiled function
that called it one frame above. This tool takes macOS `sample` call trees of a Pi-Bolt process and attributes every busy
sample of a thread (default: the main thread):

- leaf in a stub: the stub, and the compiled JS function it was called from (the generic path itself);
- leaf in what a stub called (the runtime, the kernel, a regular expression's code): the stub and the caller (a host call,
  an operation such as RegExp exec, a write);
- leaf in a compiled function: its own code;
- the rest: runtime code that no compiled function called through a stub (event loop, collector).

It needs, from the same build:
- the image map: build with BUN_JSC_aotMapFilePath=FILE (scripts/build-pi.sh passes the environment on);
- the stub offsets: the build log with BUN_JSC_verboseAOTCompilation=1 and PIBOLT_BUILD_LOG=FILE (lines "AOT: stub NAME OFFSET");
- the executable (pi-bin), whose module graph names the functions (module ID = bytecode offset in the graph + 1);
- `vmmap PID` of a process of it, for the address of the code image (it is the same in every process of one build).

Example:
  BUN_JSC_verboseAOTCompilation=1 BUN_JSC_aotMapFilePath=$PWD/aot-map.txt PIBOLT_BUILD_LOG=$PWD/build.log \\
      scripts/build-pi.sh --out out/prof
  python3 bench/long_answer.py --build p=out/prof/pi --sizes 60000 &   # any workload
  sample PID 20 1 -file la.sample.txt; vmmap PID > la.vmmap.txt
  bench/stub_profile.py la.sample.txt la.vmmap.txt aot-map.txt build.log out/prof/pi-bin
"""

import argparse
import bisect
import collections
import re
import struct

IDLE = ("kevent", "__psynch", "mach_msg", "__semwait", "__ulock", "__workq", "swtch_pri")


def load_code_range(vmmap_path):
    for line in open(vmmap_path):
        m = re.match(r"mapped file\s+([0-9a-f]+)-([0-9a-f]+)\s+\[.*\] r-x/", line)
        if m and "pi-bin" in line:
            return int(m.group(1), 16), int(m.group(2), 16)
    raise SystemExit(f"{vmmap_path}: no executable mapping of pi-bin (the code image)")


def load_stubs(build_log):
    stubs = sorted((int(m.group(2)), m.group(1)) for m in
                   (re.match(r"AOT: stub (\S+) (\d+)$", line.strip()) for line in open(build_log, errors="replace")) if m)
    if not stubs:
        raise SystemExit(f"{build_log}: no 'AOT: stub' lines (build with BUN_JSC_verboseAOTCompilation=1)")
    return stubs


def load_functions(aot_map):
    funcs = []
    for line in open(aot_map):
        p = line.rstrip("\n").split("\t")
        if p[0] == "F":
            funcs.append((int(p[2]), int(p[3]), int(p[4]), int(p[5])))  # offset, size, module, start
    return sorted(funcs)


def load_modules(pibin):
    """Module ID -> (chunk name, source), from the executable's standalone module graph."""
    data = open(pibin, "rb").read()
    trailer = [m.start() for m in re.finditer(re.escape(b"\n---- Bun! ----\n"), data)][-1]
    offsets = trailer - 32
    byte_count, modules_offset, modules_length = struct.unpack_from("<QII", data, offsets)
    base = offsets - byte_count
    with_bytecode = []
    for i in range(modules_length // 52):
        f = struct.unpack_from("<12I4B", data, base + modules_offset + i * 52)
        name = data[base + f[0]: base + f[0] + f[1]].decode().replace("/$bunfs/root/", "")
        if f[6]:
            with_bytecode.append((f[6], name, data[base + f[2]: base + f[2] + f[3]]))
    first = min(b for b, _, _ in with_bytecode)
    return {b - first + 1: (name, src) for b, name, src in with_bytecode}


def function_name(modules, module, start):
    if module not in modules:
        return f"(engine module {module})"
    name, src = modules[module]
    if start == 0xFFFFFFFF:
        return f"(top level) {name}"
    line = src.count(b"\n", 0, start) + 1
    before = src[max(0, start - 80):start].decode("utf-8", "replace")
    after = src[start:start + 40].decode("utf-8", "replace")
    m = re.search(r"([\w$#]+)\s*$", before)
    ident = m.group(1) if m and m.group(1) not in ("function", "async", "return", "get", "set", "static") else ""
    if not ident:
        m = re.search(r"([\w$#]+)\s*[:=]\s*(?:async\s*)?(?:function\s*)?$", before.rstrip())
        ident = m.group(1) + "=" if m else ""
    if not ident:
        ident = "class " + after[6:].split()[0] if after.startswith("class ") else "(anon: " + after[:20].replace("\n", " ") + ")"
    return f"{ident} @{name}:{line}"


def parse_trees(paths, thread):
    """The call trees of the matching thread in each sample file: nodes {count, desc, addr, children}."""
    frame = re.compile(r"^([ +!:|]*)(\d+) (.*?)\s+\[0x([0-9a-f]+)\]")
    roots = []
    for path in paths:
        stack, inside = [], False
        for line in open(path, errors="replace"):
            if line.startswith("Total number in stack"):
                break
            if re.match(r"\s+\d+ Thread_", line):
                inside, stack = re.search(thread, line) is not None, []
                continue
            m = inside and frame.match(line[4:])
            if not m:
                continue
            depth = len(m.group(1))
            node = {"count": int(m.group(2)), "desc": m.group(3), "addr": int(m.group(4), 16), "children": []}
            while stack and stack[-1][0] >= depth:
                stack.pop()
            (stack[-1][1]["children"] if stack else roots).append(node)
            stack.append((depth, node))
    return roots


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("sample", help="`sample` output file(s), comma-separated (one build)")
    ap.add_argument("vmmap")
    ap.add_argument("aot_map")
    ap.add_argument("build_log")
    ap.add_argument("pibin")
    ap.add_argument("--top", type=int, default=25)
    ap.add_argument("--thread", default="main-thread|Main Thread", help="regular expression for the thread's line")
    a = ap.parse_args()

    code_start, code_end = load_code_range(a.vmmap)
    stubs = load_stubs(a.build_log)
    stub_offsets = [s[0] for s in stubs]
    stubs_end = stubs[-1][0]
    funcs = load_functions(a.aot_map)
    func_offsets = [f[0] for f in funcs]
    modules = load_modules(a.pibin)
    names = {}

    def label(node):
        addr = node["addr"]
        if code_start <= addr < code_end:
            offset = addr - code_start
            if offset < stubs_end:
                return "stub", stubs[bisect.bisect_right(stub_offsets, offset) - 1][1]
            i = bisect.bisect_right(func_offsets, offset) - 1
            if i >= 0 and offset < funcs[i][0] + funcs[i][1]:
                key = (funcs[i][2], funcs[i][3])
                if key not in names:
                    names[key] = function_name(modules, *key)
                return "js", names[key]
            return "image", "code image (regular expressions)"
        m = re.match(r"(\S+)\s+\(in ([^)]+)\)", node["desc"])
        if "(in pi-bin)" in node["desc"]:
            return "runtime", "runtime"
        return ("lib", f"{m.group(1)} ({m.group(2)})") if m else ("lib", node["desc"])

    kinds = collections.Counter()
    stub_leaf = collections.defaultdict(collections.Counter)
    stub_called = collections.defaultdict(collections.Counter)
    stub_called_leaf = collections.defaultdict(collections.Counter)
    js_leaf = collections.Counter()
    js_inclusive = collections.Counter()

    def walk(node, path):
        kind, name = label(node)
        path = path + [(kind, name)]
        own = node["count"] - sum(c["count"] for c in node["children"])
        if own > 0 and not name.startswith(IDLE):
            js = next((n for k, n in reversed(path) if k == "js"), "(no compiled function)")
            js_at = max((i for i, (k, _) in enumerate(path) if k == "js"), default=-1)
            stub_at = max((i for i, (k, _) in enumerate(path) if k == "stub"), default=-1)
            for fn in {n for k, n in path if k == "js"}:
                js_inclusive[fn] += own
            if kind == "stub":
                kinds["leaf in a stub"] += own
                stub_leaf[name][js] += own
            elif kind == "js":
                kinds["leaf in compiled code"] += own
                js_leaf[name] += own
            elif stub_at > js_at:
                kinds["in what a stub called"] += own
                stub_called[path[stub_at][1]][js] += own
                stub_called_leaf[path[stub_at][1]][name] += own
            else:
                kinds["runtime, not through a stub"] += own
        for child in node["children"]:
            walk(child, path)

    for root in parse_trees(a.sample.split(","), a.thread):
        walk(root, [])
    busy = sum(kinds.values())
    pct = lambda v: f"{100 * v / max(busy, 1):5.1f}%"  # noqa: E731
    print(f"busy samples of the thread: {busy}")
    for k, v in kinds.most_common():
        print(f"  {k:30s} {v:7d} {pct(v)}")
    family = lambda s: re.sub(r"(Of(X|Pair)\d+.*|\d+.*|#.*)$", "", s)  # noqa: E731
    fam_leaf, fam_called = collections.Counter(), collections.Counter()
    for s, c in stub_leaf.items():
        fam_leaf[family(s)] += sum(c.values())
    for s, c in stub_called.items():
        fam_called[family(s)] += sum(c.values())
    print("\n== stub families: samples in the stub, and in what it called")
    for f, _ in (fam_leaf + fam_called).most_common(a.top):
        print(f"{fam_leaf[f]:7d} {pct(fam_leaf[f])}  {fam_called[f]:7d} {pct(fam_called[f])}  {f}")
    print("\n== leaf in a stub, with the functions it was called from")
    for s, c in sorted(stub_leaf.items(), key=lambda x: -sum(x[1].values()))[:a.top]:
        v = sum(c.values())
        print(f"{v:7d} {pct(v)}  {s:32s} <- " + "; ".join(f"{fn} {n}" for fn, n in c.most_common(3)))
    print("\n== in what a stub called: where it ended, and the callers")
    for s, c in sorted(stub_called.items(), key=lambda x: -sum(x[1].values()))[:12]:
        v = sum(c.values())
        print(f"{v:7d} {pct(v)}  {s:32s} ends in " + ", ".join(f"{k} {n}" for k, n in stub_called_leaf[s].most_common(3)))
        print(f"{'':16s}{'':32s} <- " + "; ".join(f"{fn} {n}" for fn, n in c.most_common(3)))
    print("\n== compiled functions by samples in the stubs they called")
    by_function = collections.Counter()
    for c in stub_leaf.values():
        by_function.update(c)
    for fn, v in by_function.most_common(a.top):
        top = collections.Counter({s: c[fn] for s, c in stub_leaf.items() if c[fn]})
        print(f"{v:7d} {pct(v)}  {fn}  [" + ", ".join(f"{s} {n}" for s, n in top.most_common(4)) + "]")
    print("\n== leaf in compiled code")
    for fn, v in js_leaf.most_common(a.top):
        print(f"{v:7d} {pct(v)}  {fn}")
    print("\n== compiled functions, inclusive")
    for fn, v in js_inclusive.most_common(a.top):
        print(f"{v:7d} {pct(v)}  {fn}")


if __name__ == "__main__":
    main()
