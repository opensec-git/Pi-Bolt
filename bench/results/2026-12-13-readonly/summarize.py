#!/usr/bin/env python3
"""Prints this round's tables: macOS long session (instructions, CPU and memory per prompt) and Linux per-turn CPU.

Usage: summarize.py [RESULTS_DIR]   (default: this file's folder)
"""

import json
import statistics
import sys
from pathlib import Path

ROOT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent


def rows(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def spread(values):
    values = sorted(values)
    return f"{statistics.median(values):.1f} ({values[0]:.1f}-{values[-1]:.1f}, n {len(values)})"


def long_session():
    runs = {name: rows(ROOT / "mac-long-session" / f"{name}.jsonl") for name in ("noext", "todo-undeclared", "todo-declared")}
    print("macOS long session: instructions per prompt, M (median, range, sessions)")
    print("| prompts | tokens | no extension | todo, undeclared | todo, declared | declared vs undeclared |")
    print("|---:|---:|---:|---:|---:|---:|")
    for prompt in (10, 20, 30, 40, 50):
        at = {name: [r for r in runs[name] if r.get("prompt") == prompt and "instr_m_per_prompt" in r] for name in runs}
        med = {name: statistics.median(r["instr_m_per_prompt"] for r in at[name]) for name in at}
        print(f"| {prompt} | {at['noext'][0]['tokens_m']:.2f} M | "
              + " | ".join(spread([r["instr_m_per_prompt"] for r in at[name]]) for name in runs)
              + f" | {(med['todo-declared'] / med['todo-undeclared'] - 1) * 100:+.0f}% |")
    print()
    print("macOS long session at 50 prompts: CPU ms per prompt, memory (RSS / own) MB (medians)")
    for name in runs:
        at = [r for r in runs[name] if r.get("prompt") == 50]
        print(f"  {name}: cpu {statistics.median(r['cpu_ms_per_prompt'] for r in at):.1f}, "
              f"rss {statistics.median(r['rss_mb'] for r in at):.1f}, own {statistics.median(r['own_mb'] for r in at):.1f}")
    print()


def linux_turns():
    folder = ROOT / "linux-turn"
    if not folder.exists():
        return
    print("Linux per-turn CPU, RPC, ms per model turn (median of rounds, range)")
    names = ["none", "empty", "empty-declared", "context", "context-declared"]
    print("| turns | " + " | ".join(names) + " |")
    print("|---:|" + "---:|" * len(names))
    data = {name: rows(folder / f"turn-{name}.jsonl") for name in names if (folder / f"turn-{name}.jsonl").exists()}
    for turns in (1000, 4000):
        cells = []
        for name in names:
            values = [r["cpu_ms_per_turn"] for r in data.get(name, []) if r["turns"] == turns]
            cells.append(spread(values) if values else "-")
        print(f"| {turns} | " + " | ".join(cells) + " |")


long_session()
linux_turns()
