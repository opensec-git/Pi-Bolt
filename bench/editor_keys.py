#!/usr/bin/env python3
"""Typing into a long editor buffer: the TUI's editor is filled with N lines (pasted 9 lines at a time, each paste ending in a
newline: below the size that Pi collapses into a paste marker), then keys are typed one at a time at the end of the buffer and in its middle. Reports the
CPU each key costs Pi, the echo latency (key sent to the character on the screen) and, on macOS, the instructions per key;
also the CPU of an up arrow in the middle of the buffer.
The cost of a key must not grow with the length of the buffer.

Example: bench/editor_keys.py --build pi-bolt=./out/pi-bolt/pi --lines 0,200,1000 --rounds 3
"""

import argparse
import json
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import ANSI, MACOS, MODEL_ARGS, Tty, _rusage_macos, cpu_ms, fake_model, parse_builds, pi_env, pi_home, pinned, workdir

PASTE_START, PASTE_END = b"\x1b[200~", b"\x1b[201~"
LINE = "const value{n} = compute(alpha, beta, gamma); // a line of code typed into the editor"
KEYS = "qwertyuiopasdfghjklzxcvbnm"


def instructions(pid):
    ri = _rusage_macos(pid) if MACOS else None
    return ri[29] if ri else None


def type_keys(tty, pid, count, marker_prefix):
    """Types `count` distinct letters, each after the previous one shows; returns per-key echo ms, CPU ms and instructions."""
    echo, cpu, instr = [], [], []
    for i in range(count):
        key = KEYS[i % len(KEYS)]
        since = len(tty.buf)
        c0, i0, t0 = cpu_ms(pid), instructions(pid), time.perf_counter()
        tty.send(key.encode())
        # The key shows when the screen written after it holds the letter (rows are drawn whole, so look for it in the text).
        deadline = t0 + 5
        while time.perf_counter() < deadline:
            tty.pump(0.002)
            if key.encode() in ANSI.sub(b"", tty.buf[since:]):
                break
        else:
            raise RuntimeError(f"key {key!r} not echoed")
        echo.append((time.perf_counter() - t0) * 1000)
        tty.settle(0.05, time.perf_counter() + 2)
        cpu.append(cpu_ms(pid) - c0)
        i1 = instructions(pid)
        if i0 is not None and i1 is not None:
            instr.append((i1 - i0) / 1e6)
    return echo, cpu, instr


def run(build, lines, keys, cols, rows, cpus):
    with fake_model() as port, pi_home(port) as home, workdir() as cwd:
        tty = Tty(pinned(build.argv + MODEL_ARGS, cpus), pi_env(home), cwd, cols=cols, rows=rows)
        try:
            if not tty.wait_for("fake-model", 0, time.perf_counter() + 30):
                raise RuntimeError("Pi did not start")
            tty.settle(0.5, time.perf_counter() + 10)
            for start in range(0, lines, 9):
                chunk = "\n".join(LINE.format(n=n) for n in range(start, min(lines, start + 9)))
                if start + 9 < lines:
                    chunk += "\n"
                tty.send(PASTE_START + chunk.encode() + PASTE_END)
                tty.settle(0.02, time.perf_counter() + 5)
            tty.settle(0.5, time.perf_counter() + 30)
            out = {"build": build.name, "lines": lines}
            echo, cpu, instr = type_keys(tty, tty.pid, keys, "end")
            out.update(end_echo_ms=statistics.median(echo), end_cpu_ms=statistics.median(cpu),
                       end_minstr=statistics.median(instr) if instr else None)
            if lines > 2:
                # To the middle of the buffer: up arrow half of the lines.
                # (A few at a time, reading the screen in between: Pi blocks writing to a terminal that nobody reads, and
                # then stops reading what is typed.)
                for i in range(lines // 2):
                    tty.send(b"\x1b[A")
                    if i % 20 == 19:
                        tty.settle(0.01, time.perf_counter() + 5)
                tty.settle(0.3, time.perf_counter() + 300)
                # The CPU of an up arrow there (the cursor moves; nothing is typed).
                arrows = []
                for _ in range(keys):
                    c0 = cpu_ms(tty.pid)
                    tty.send(b"\x1b[A")
                    tty.settle(0.05, time.perf_counter() + 30)
                    arrows.append(cpu_ms(tty.pid) - c0)
                out.update(arrow_cpu_ms=statistics.median(arrows))
                echo, cpu, instr = type_keys(tty, tty.pid, keys, "mid")
                out.update(mid_echo_ms=statistics.median(echo), mid_cpu_ms=statistics.median(cpu),
                           mid_minstr=statistics.median(instr) if instr else None)
            return out
        finally:
            tty.send(b"\x03\x03")
            tty.quit()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", action="append", required=True, help="name=command (repeatable)")
    ap.add_argument("--lines", default="0,200,1000", help="buffer sizes, in lines")
    ap.add_argument("--keys", type=int, default=20, help="keys typed at each place")
    ap.add_argument("--rounds", type=int, default=1, help="rounds, builds interleaved")
    ap.add_argument("--cols", type=int, default=120)
    ap.add_argument("--rows", type=int, default=40)
    ap.add_argument("--cpus", help="pin Pi to these CPUs (taskset list)")
    ap.add_argument("--json", help="also append each row to this JSONL file")
    a = ap.parse_args()
    builds = parse_builds(a.build)
    rows = []
    for _ in range(a.rounds):
        for lines in (int(x) for x in a.lines.split(",")):
            for build in builds:
                row = run(build, lines, a.keys, a.cols, a.rows, a.cpus)
                rows.append(row)
                print(json.dumps(row), flush=True)
                if a.json:
                    with open(a.json, "a") as f:
                        f.write(json.dumps(row) + "\n")
    if a.rounds > 1:
        print("medians:")
        for lines in (int(x) for x in a.lines.split(",")):
            for build in builds:
                sel = [r for r in rows if r["build"] == build.name and r["lines"] == lines]
                med = {k: round(statistics.median(r[k] for r in sel), 3) for k in sel[0] if k not in ("build", "lines") and sel[0][k] is not None}
                print(json.dumps({"build": build.name, "lines": lines, **med}))


if __name__ == "__main__":
    main()
