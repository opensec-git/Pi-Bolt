#!/usr/bin/env python3
"""Summarizes JavaScriptCore's GC log (BUN_JSC_logGC=1, as account.py --stderr keeps it): collections by kind, their pauses
(the mutator stopped: p=), cycle times, and the heap before and after each, with why they were requested.

Usage: gclog.py LOG [LOG...] [--json]"""

import json
import re
import sys

START = re.compile(r"START (\w) (\d+)kb => (\w+)Collection.*?=> (\d+)kb, p=([\d.]+)ms .*?cycle ([\d.]+)ms END", re.S)
REQUEST = re.compile(r"Requesting GC because (.*?)(?: exceed| \d|$)")


def summarize(text: str) -> dict:
    out = {"eden": 0, "full": 0, "pause_ms": 0.0, "max_pause_ms": 0.0, "cycle_ms": 0.0, "before_kb": [], "after_kb": [],
           "kinds": [], "reasons": {}}
    # (A collection's line can span several log lines when other output interleaves; GC END! ends one.)
    for block in text.split("GC END!"):
        m = START.search(block)
        if not m:
            continue
        kind = m.group(3)
        out["eden" if kind == "Eden" else "full"] += 1
        pause = float(m.group(5))
        out["pause_ms"] += pause
        out["max_pause_ms"] = max(out["max_pause_ms"], pause)
        out["cycle_ms"] += float(m.group(6))
        out["before_kb"].append(int(m.group(2)))
        out["after_kb"].append(int(m.group(4)))
        out["kinds"].append(kind[0])
        r = REQUEST.search(block)
        reason = r.group(1).strip() if r else "timer or embedder"
        out["reasons"][reason] = out["reasons"].get(reason, 0) + 1
    for k in ("pause_ms", "cycle_ms", "max_pause_ms"):
        out[k] = round(out[k], 2)
    return out


def main():
    paths = [a for a in sys.argv[1:] if not a.startswith("--")]
    for path in paths:
        s = summarize(open(path, errors="replace").read())
        if "--json" in sys.argv:
            print(json.dumps({"log": path, **s}))
            continue
        after = s["after_kb"]
        print(f"{path}: {s['eden']} eden, {s['full']} full; pauses {s['pause_ms']} ms (max {s['max_pause_ms']}), cycles "
              f"{s['cycle_ms']} ms; heap after: first {after[:1]}, last {after[-1:]}, max {max(after) if after else None} KB; "
              f"kinds {''.join(s['kinds'])}; reasons {s['reasons']}")


if __name__ == "__main__":
    main()
