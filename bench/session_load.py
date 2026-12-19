#!/usr/bin/env python3
"""What resuming a long session costs: Pi opens a session file of N model turns (written as bench/turn_cost.py writes them)
in RPC mode, and the CPU and memory it has used when it answers its first command (get_state) are reported, then the first
prompt's. Reading the session is mostly JSON.parse of its lines; the first prompt builds a request from all of it.

Usage: session_load.py --build name=command [--build ...] [--turns 300,1000,3000] [--runs 5] [--cpus LIST] [--out FILE]"""

import argparse
import json
import statistics
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import MODEL_ARGS, cpu_ms, fake_model, memory_mb, parse_builds, pi_env, pi_home, pinned, workdir  # noqa: E402
from turn_cost import big_window, done_text, prompt_text, rpc_records, write_session  # noqa: E402


def run(build, turns, a):
    with fake_model() as port, pi_home(port) as home, workdir() as cwd:
        big_window(home)
        session = Path(cwd) / "session.jsonl"
        prior = write_session(session, str(Path(cwd).resolve()), turns, a.tool_kb)
        argv = pinned([*build.argv, "--mode", "rpc", "--session", str(session), *MODEL_ARGS], a.cpus)
        with subprocess.Popen(argv, cwd=cwd, env=pi_env(home), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as proc:
            records = rpc_records(proc, 600)
            try:
                proc.stdin.write(b'{"id":"ready","type":"get_state"}\n')
                proc.stdin.flush()
                next(r for r in records if r.get("id") == "ready")
                loaded = cpu_ms(proc.pid)
                own = memory_mb(proc.pid).get("own")
                proc.stdin.write((json.dumps({"type": "prompt", "message": prompt_text(a, cwd)}) + "\n").encode())
                proc.stdin.flush()
                want, matched = done_text(a, prior + 1), False
                for record in records:
                    if record.get("type") == "message_end" and record["message"]["role"] == "assistant":
                        text = "".join(p.get("text", "") for p in record["message"]["content"] if isinstance(p, dict))
                        matched = matched or want in text
                    if record.get("type") == "agent_end":
                        break
                if not matched:
                    raise RuntimeError(f"{build.name}: no answer")
                first = cpu_ms(proc.pid) - loaded
                return {"session_mb": round(session.stat().st_size / 1e6, 2), "load_cpu_ms": loaded, "own_mb": own,
                        "first_prompt_cpu_ms": first}
            finally:
                proc.stdin.close()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", action="append", required=True)
    ap.add_argument("--turns", default="300,1000,3000")
    ap.add_argument("--tool-kb", type=int, default=8)
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--cpus")
    ap.add_argument("--out")
    ap.add_argument("--scenario", default=None)
    a = ap.parse_args()
    builds = parse_builds(a.build)
    rows = {}
    for r in range(a.runs):
        for turns in [int(t) for t in a.turns.split(",")]:
            for build in builds if r % 2 == 0 else builds[::-1]:
                row = run(build, turns, a)
                row.update(build=build.name, turns=turns, run=r)
                rows.setdefault((build.name, turns), []).append(row)
                if a.out:
                    with open(a.out, "a") as f:
                        f.write(json.dumps(row) + "\n")
    print(f"{'build':10s} {'turns':>6s} {'MB':>6s} {'load cpu ms':>12s} {'own MB':>7s} {'1st prompt ms':>14s}   (medians of {a.runs})")
    for (name, turns), rs in rows.items():
        med = lambda k: statistics.median(x[k] for x in rs if x[k] is not None)  # noqa: E731
        print(f"{name:10s} {turns:6d} {rs[0]['session_mb']:6.1f} {med('load_cpu_ms'):12.1f} {med('own_mb'):7.1f} {med('first_prompt_cpu_ms'):14.1f}")


if __name__ == "__main__":
    main()
