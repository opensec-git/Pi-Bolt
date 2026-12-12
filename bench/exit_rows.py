#!/usr/bin/env python3
"""The exit transcript with a row budget (`fullscreenExitRows`): Pi continues (`-c`) a session of N entries (long_transcript.py's:
thinking, Markdown with code blocks, bash calls and their results, user messages), settles, and quits with `/quit`. Reports
the CPU of the quit (Linux and macOS) and the instructions retired (macOS), and the bytes written from `/quit` to the exit.

With --save DIR every exit's output is kept (DIR/<build>.<mode>.<entries>.<rows>.<round>.bin). --compare then checks, for each
budget N, that what the exit writes is the dim notice line and then exactly the last rows of what it writes with "all": the
exit frame (from the first synchronized-output start after the alternate screen is left to its end) is split into rows, and
the capped frame must be [notice] + the last (N + rows below the transcript) rows of the uncapped one, byte for byte. A
budget that covers the whole transcript must write the same bytes as "all", without a notice. --reference NAME also requires
each build's "all" output to equal NAME's.

Example: bench/exit_rows.py --build base=./out/base/pi --build new=./out/new/pi --entries 10,2292 --rows default,all \\
           --rounds 3 --out quit.jsonl
         bench/exit_rows.py --build new=./out/new/pi --entries 600 --rows all,1,200,5000 --save /tmp/x --compare
"""

import argparse
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import harness
import long_transcript
from harness import MODEL_ARGS, Tty, parse_builds, pi_env, pi_home, fake_model, workdir

ALT_SCREEN_LEAVE = b"\x1b[?1049l"
SYNC_START = b"\x1b[?2026h"
SYNC_END = b"\x1b[?2026l"
NOTICE = re.compile(rb"(earlier entr(y|ies)|Earlier output) not shown")


def run(build, entries, mode, rows, cols, term_rows, save):
    with fake_model() as port, pi_home(port) as home, workdir() as cwd:
        settings = json.loads((home / "settings.json").read_text())
        settings["tuiMode"] = mode
        if rows != "default":
            settings["fullscreenExitRows"] = rows if rows == "all" else int(rows)
        (home / "settings.json").write_text(json.dumps(settings))
        real = str(Path(cwd).resolve())
        for folder in {str(cwd), real}:
            safe = "--" + re.sub(r"[/\\:]", "-", re.sub(r"^[/\\]", "", folder)) + "--"
            long_transcript.write_session(home / "sessions" / safe / "2026-01-01T00-00-00-000Z_t.jsonl", real, entries)
        tty = Tty([build.argv[0], *build.argv[1:], *MODEL_ARGS, "-c"], pi_env(home), cwd, cols=cols, rows=term_rows)
        if not tty.wait_for("fake-model", 0, time.perf_counter() + 120):
            sys.exit(f"{build.name}: the TUI did not start")
        tty.settle(1.0, time.perf_counter() + 60)
        cpu0 = harness.cpu_ms(tty.pid)
        counters0 = harness._rusage_macos(tty.pid) if harness.MACOS else None
        tty.buf = b""
        t0 = time.perf_counter()
        status, ru = tty.quit(timeout=120)
        record = dict(build=build.name, entries=entries, mode=mode, rows=rows, exit_status=status,
                      quit_ms=round((time.perf_counter() - t0) * 1000, 1),
                      quit_cpu_ms=round((ru.ru_utime + ru.ru_stime) * 1000 - cpu0, 1),
                      kb_written=round(len(tty.buf) / 1024, 1))
        if counters0 is not None and getattr(tty, "exit_counters", None):
            record["quit_instr_m"] = round(tty.exit_counters["instr_m"] - counters0[29] / 1e6, 1)
        frame = exit_frame(tty.buf)
        if frame is not None:
            record["frame_rows"] = len(frame)
            record["notice"] = bool(frame and NOTICE.search(frame[0]))
        if save:
            save.mkdir(parents=True, exist_ok=True)
            (save / f"{build.name}.{mode}.{entries}.{rows}.{RUN[0]}.bin").write_bytes(tty.buf)
        return record


def exit_frame(output):
    """The rows of the frame the regular renderer writes on exit, as bytes, or None if there is none."""
    start = output.find(ALT_SCREEN_LEAVE)
    start = output.find(SYNC_START, 0 if start < 0 else start)
    if start < 0:
        return None
    end = output.find(SYNC_END, start)
    return output[start + len(SYNC_START):end].split(b"\r\n")


def normalized(rows):
    # (Kitty image IDs are random, and the footer shows the run's temporary working directory. The pseudo-terminal's output
    # processing turns the "\n" of "\r\n" into "\r\n", and on macOS now and then into "\r\r\n": carriage returns at the
    # end of a row are not the program's.)
    return [re.sub(rb"pibolt-work-[\w-]+", b"pibolt-work-X", re.sub(rb"([,_G])i=\d+", rb"\1i=N", row)).rstrip(b"\r")
            for row in rows]


def compare(save, builds, entries_list, mode, budgets, reference):
    failures = 0
    for build in builds:
        for entries in entries_list:
            whole_file = next(iter(sorted(save.glob(f"{build.name}.{mode}.{entries}.all.*.bin"))), None)
            if whole_file is None:
                print(f"{build.name} {entries}: no 'all' output to compare with")
                continue
            whole = whole_file.read_bytes()
            if reference and build.name != reference:
                ref = next(iter(sorted(save.glob(f"{reference}.{mode}.{entries}.all.*.bin"))), None)
                same = ref is not None and normalized(exit_frame(ref.read_bytes())) == normalized(exit_frame(whole))
                print(f"{build.name} {entries} all: {'same frame as ' + reference if same else 'DIFFERENT from ' + reference}")
                failures += not same
            whole_rows = normalized(exit_frame(whole))
            # (A capped frame is the notice, N transcript rows and the rows below the transcript: editor and footer.)
            for budget in budgets:
                if budget in ("all", "default"):
                    continue
                for path in sorted(save.glob(f"{build.name}.{mode}.{entries}.{budget}.*.bin")):
                    rows = normalized(exit_frame(path.read_bytes()))
                    n = int(budget)
                    if rows == whole_rows:
                        ok = not NOTICE.search(rows[0])
                        what = "all of it, no notice" if ok else "all of it, but with a notice"
                    else:
                        below = len(rows) - 1 - n
                        ok = bool(NOTICE.search(rows[0])) and below >= 0 and rows[1:] == whole_rows[-(n + below):]
                        what = (f"notice + last {n} transcript rows + {below} below, byte for byte" if ok
                                else f"MISMATCH ({len(rows)} rows, whole {len(whole_rows)})")
                    print(f"{build.name} {entries} rows={budget}: {what}")
                    failures += not ok
    return failures


RUN = [0]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", action="append", required=True, help="name=command (repeatable)")
    ap.add_argument("--entries", default="10,2292")
    ap.add_argument("--mode", default="fullscreen")
    ap.add_argument("--rows", default="default", help="fullscreenExitRows values, comma-separated (default: not set)")
    ap.add_argument("--rounds", type=int, default=1, help="0 with --compare: compare what --save already holds")
    ap.add_argument("--cols", type=int, default=160)
    ap.add_argument("--term-rows", type=int, default=48)
    ap.add_argument("--save", type=Path)
    ap.add_argument("--compare", action="store_true")
    ap.add_argument("--reference")
    ap.add_argument("--out")
    a = ap.parse_args()
    builds = parse_builds(a.build)
    entries_list = [int(e) for e in a.entries.split(",")]
    budgets = a.rows.split(",")
    for rnd in range(a.rounds):
        RUN[0] = rnd
        for entries in entries_list:
            for mode in a.mode.split(","):
                for rows in budgets:
                    for build in (builds if rnd % 2 == 0 else builds[::-1]):
                        record = run(build, entries, mode, rows, a.cols, a.term_rows, a.save)
                        record["round"] = rnd
                        print(json.dumps(record), flush=True)
                        if a.out:
                            with open(a.out, "a") as f:
                                f.write(json.dumps(record) + "\n")
    if a.compare:
        failures = sum(compare(a.save, builds, entries_list, mode, budgets, a.reference) for mode in a.mode.split(","))
        sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
