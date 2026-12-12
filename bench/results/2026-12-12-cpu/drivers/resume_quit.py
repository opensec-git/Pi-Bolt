#!/usr/bin/env python3
"""Resume (-c) of an N-entry session in the TUI, then /quit: the time and CPU of the start (until the TUI shows the model name
and settles) and of the quit (from /quit to the exit, with everything the TUI prints on its way out read at once). On macOS
also the instructions retired in each phase. Prints one JSON record per run.

usage: resume_quit.py PI ENTRIES MODE(fullscreen|regular) [RUNS]
"""
import json
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent.parent))  # bench/
import harness
import long_transcript
from harness import MODEL_ARGS, Tty, fake_model, pi_env, pi_home, workdir


def run(binary, entries, mode):
    with fake_model() as port, pi_home(port) as home, workdir() as cwd:
        settings = json.loads((home / "settings.json").read_text())
        settings["tuiMode"] = mode
        (home / "settings.json").write_text(json.dumps(settings))
        real = str(Path(cwd).resolve())
        for folder in {str(cwd), real}:
            safe = "--" + re.sub(r"[/\\:]", "-", re.sub(r"^[/\\]", "", folder)) + "--"
            long_transcript.write_session(home / "sessions" / safe / "2026-01-01T00-00-00-000Z_t.jsonl", real, entries)
        began = time.perf_counter()
        tty = Tty([binary, *MODEL_ARGS, "-c"], pi_env(home), cwd, cols=160, rows=48)
        if not tty.wait_for("fake-model", 0, time.perf_counter() + 120):
            sys.exit("the TUI did not start")
        record = dict(entries=entries, mode=mode, first_frame_ms=round((time.perf_counter() - began) * 1000, 1))
        tty.settle(1.0, time.perf_counter() + 30)
        cpu0 = harness.cpu_ms(tty.pid)
        counters0 = harness._rusage_macos(tty.pid) if harness.MACOS else None
        instr0 = counters0[29] if counters0 else None
        record["cpu_settled_ms"] = round(cpu0, 1)
        if instr0 is not None:
            record["instr_settled_m"] = round(instr0 / 1e6, 1)
        before = len(tty.buf)
        t0 = time.perf_counter()
        status, ru = tty.quit(timeout=60, keep_tail=1 << 16)
        record["quit_ms"] = round((time.perf_counter() - t0) * 1000, 1)
        record["exit_status"] = status
        record["quit_cpu_ms"] = round((ru.ru_utime + ru.ru_stime) * 1000 - cpu0, 1)
        if instr0 is not None and getattr(tty, "exit_counters", None):
            record["quit_instr_m"] = round(tty.exit_counters["instr_m"] - instr0 / 1e6, 1)
            record["quit_cycles_m"] = round(tty.exit_counters["cycles_m"] - counters0[30] / 1e6, 1)
        return record


binary, entries, mode = sys.argv[1], int(sys.argv[2]), sys.argv[3]
for _ in range(int(sys.argv[4]) if len(sys.argv) > 4 else 1):
    print(json.dumps(run(binary, entries, mode)), flush=True)
