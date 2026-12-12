#!/usr/bin/env python3
"""What Pi's grep and find tools cost, call by call, as an agent uses them: a fake model (fake_model_search.py) replays a
corpus of tool calls in one session of each build (`pi -p --mode json`), each call `--repeat` times in a row; the driver
times each call from its tool_execution_start to its tool_execution_end event and reads the process's CPU time (and, on
macOS, instructions retired) at both. ripgrep and fd, where a build runs them, are measured through child_counter.c, which
stands in for them on PATH: their CPU time (and instructions) count to the call. `--direct` also runs rg and fd on their own
for each call, with the arguments Pi gives them (spawn included, output read to its end). `--cold` (Linux) drops the tree's
file pages from the page cache before the first call of each step (posix_fadvise DONTNEED: no root needed; folders and
inodes stay cached).

Each result's text is kept (hashed, and its lines sorted: ripgrep's order is not fixed), so that builds can be checked
against each other.

Example: bench/search_bench.py --build base=out/base/pi --build rg=out/rgpath/pi --tree .work/trees/pibolt \\
           --corpus bench/search-corpus/pibolt.json --repeat 3 --rounds 3 --direct --out results.jsonl
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import select
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import MACOS, MODEL_ARGS, _rusage_macos, cpu_ms, free_port, parse_builds, pi_env, pi_home

HERE = Path(__file__).resolve().parent


def counters(pid: int) -> tuple[float, float | None]:
    """CPU ms and (macOS) instructions retired of a live process."""
    if MACOS:
        ri = _rusage_macos(pid)
        from harness import _ticks_ns  # (set by _rusage_macos)
        return ((ri[0] + ri[1]) * _ticks_ns / 1e6, float(ri[29])) if ri else (0.0, None)
    return cpu_ms(pid), None


def main_thread_ms(pid: int) -> float | None:
    """Linux: CPU time of a process's main thread (schedstat, in ns), to tell what a search costs the thread that renders."""
    try:
        with open(f"/proc/{pid}/task/{pid}/schedstat") as f:
            return int(f.read().split()[0]) / 1e6
    except (OSError, ValueError, IndexError):
        return None


def counted_tools(dir: Path) -> dict:
    """A folder with child_counter stand-ins for rg and fd, and the environment that points them at the real ones."""
    dir.mkdir(parents=True, exist_ok=True)
    binary = dir / "child_counter"
    subprocess.run(["cc", "-O2", "-o", str(binary), str(HERE / "child_counter.c")], check=True)
    env = {"COUNTED_LOG": str(dir / "counted.log")}
    for tool in ("rg", "fd"):
        real = shutil.which(tool)
        if not real:
            raise SystemExit(f"{tool} is not on PATH")
        shutil.copy(binary, dir / tool)
        env[f"COUNTED_{tool}"] = real
    env["PATH"] = f"{dir}:{os.environ['PATH']}"
    return env


def read_counted(log: Path, since: int) -> tuple[int, float, float]:
    """New lines of the child log since byte `since`: (end offset, CPU ms, instructions)."""
    if not log.exists():
        return since, 0.0, 0.0
    data = log.read_bytes()
    cpu = instr = 0.0
    for line in data[since:].decode().splitlines():
        _, _, us, ins = line.split()
        cpu += int(us) / 1000
        instr += int(ins)
    return len(data), cpu, instr


def evict(tree: Path) -> None:
    """Linux: drops the tree's file pages from the page cache (each file's, with posix_fadvise; .git too)."""
    for dirpath, _, files in os.walk(tree):
        for name in files:
            try:
                fd = os.open(os.path.join(dirpath, name), os.O_RDONLY | os.O_NOFOLLOW)
            except OSError:
                continue
            try:
                os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
            finally:
                os.close(fd)


def result_text(event: dict) -> str:
    content = (event.get("result") or {}).get("content") or []
    return "".join(c.get("text", "") for c in content if isinstance(c, dict))


def digest(text: str) -> dict:
    lines = text.split("\n")
    return {"hash": hashlib.sha1(text.encode()).hexdigest()[:12],
            "sorted_hash": hashlib.sha1("\n".join(sorted(lines)).encode()).hexdigest()[:12], "lines": len(lines)}


def start_model(steps_file: Path, evict_every: tuple[Path, int] | None, turns_log: Path):
    port = free_port()
    extra = [str(evict_every[0]) if evict_every else "-", str(evict_every[1] if evict_every else 1), str(turns_log)]
    proc = subprocess.Popen([sys.executable, str(HERE / "fake_model_search.py"), str(port), str(steps_file), *extra],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.time() + 30
    while True:
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.5).close()
            return port, proc
        except OSError:
            if proc.poll() is not None or time.time() > deadline:
                raise RuntimeError("the fake model server did not start")
            time.sleep(0.05)


def session(build, tree: Path, corpus: list[dict], repeat: int, tool_env: dict, cold: bool, texts: dict | None) -> list[dict]:
    """Runs one session of `build` over the corpus; one row per call."""
    steps = [{"tool": s["tool"], "args": s["args"]} for s in corpus for _ in range(repeat)]
    rows = []
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(steps, f)
        steps_file = Path(f.name)
    turns_log = steps_file.with_suffix(".turns")
    port, model = start_model(steps_file, (tree, repeat) if cold else None, turns_log)
    log = Path(tool_env["COUNTED_LOG"])
    try:
        with pi_home(port) as home:
            env = pi_env(home, {**tool_env, "TERM": "dumb"})
            proc = subprocess.Popen([*build.argv, "-p", "--no-session", "--mode", "json", *MODEL_ARGS, "--tools", "grep,find",
                                     "Replay the searches"], cwd=tree, env=env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            call = 0
            start = None
            for raw in proc.stdout:
                try:
                    event = json.loads(raw)
                except ValueError:
                    continue
                kind = event.get("type")
                if kind == "tool_execution_start":
                    step = corpus[call // repeat]
                    offset = log.stat().st_size if log.exists() else 0
                    cpu, instr = counters(proc.pid)
                    start = (time.perf_counter(), cpu, instr, offset, main_thread_ms(proc.pid))
                elif kind == "tool_execution_end" and start is not None:
                    t1 = time.perf_counter()
                    cpu, instr = counters(proc.pid)
                    _, child_cpu, child_instr = read_counted(log, start[3])
                    step = corpus[call // repeat]
                    text = result_text(event)
                    row = {"build": build.name, "step": step["id"], "rep": call % repeat, "wall_ms": round((t1 - start[0]) * 1e3, 3),
                           "cpu_ms": round(cpu - start[1] + child_cpu, 3), "child_cpu_ms": round(child_cpu, 3),
                           **digest(text), "error": bool(event.get("isError"))}
                    main = main_thread_ms(proc.pid)
                    if main is not None and start[4] is not None:
                        row["main_ms"] = round(main - start[4], 3)
                    if instr is not None:
                        row["instr_m"] = round((instr - start[2] + child_instr) / 1e6, 3)
                        row["child_instr_m"] = round(child_instr / 1e6, 3)
                    if texts is not None and call % repeat == 0:
                        texts[(build.name, step["id"])] = text
                    rows.append(row)
                    call += 1
                    start = None
            proc.wait(timeout=60)
    finally:
        model.terminate()
        model.wait()
        steps_file.unlink(missing_ok=True)
    # The call's whole cost as the model sees it: from its tool call sent to the next request (Pi writes a tool's start and
    # end events together when the tool does its work without giving the event loop a turn).
    sent, arrived = {}, {}
    if turns_log.exists():
        for line in turns_log.read_text().splitlines():
            kind, turn, at = line.split()
            (sent if kind == "sent" else arrived)[int(turn)] = float(at)
        turns_log.unlink()
    for k, row in enumerate(rows):
        if k in sent and k + 1 in arrived:
            row["turn_ms"] = round((arrived[k + 1] - sent[k]) * 1e3, 3)
    if len(rows) != len(steps):
        print(f"warning: {build.name}: {len(rows)} of {len(steps)} calls completed", file=sys.stderr)
    return rows


def direct_args(step: dict, tree: Path) -> tuple[list[str], Path]:
    """What Pi runs for a step (grep.ts / find.ts), and the folder it runs it in."""
    a = step["args"]
    target = (tree / a.get("path", ".")).resolve()
    if step["tool"] == "grep":
        args = ["rg", "--no-config", "--json", "--line-number", "--color=never", "--hidden"]
        if a.get("ignoreCase"):
            args.append("--ignore-case")
        if a.get("literal"):
            args.append("--fixed-strings")
        if a.get("glob"):
            args += ["--glob", a["glob"].removeprefix("./")]
        if a.get("context"):
            args += ["--context", str(a["context"])]
        if target.is_dir():
            return [*args, "--", a["pattern"], "."], target
        return [*args, "--", a["pattern"], str(target)], tree
    pattern = a["pattern"]
    args = ["fd", "--color=never", "--hidden", "--glob", "--max-results", str(a.get("limit", 1000) + 1)]
    if "/" in pattern:
        args.append("--full-path")
    if pattern == pattern.lower() and pattern != pattern.upper():
        args.append("--ignore-case")
    return [*args, "--", pattern, str(target)], tree


def run_direct(step: dict, tree: Path, rounds: int, cold: bool) -> list[dict]:
    """rg or fd on its own for a step: wall from spawn to exit with all output read; CPU and (macOS) instructions."""
    rows = []
    argv, cwd = direct_args(step, tree)
    for rep in range(rounds):
        if cold and rep == 0:
            evict(tree)
        t0 = time.perf_counter()
        proc = subprocess.Popen(argv, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        out = proc.stdout.read()
        instr = None
        if MACOS:
            from harness import last_exit_counters, peak_footprint_mb
            peak_footprint_mb(proc.pid)
            from harness import last_exit_counters  # noqa: F811 (rebound by the call)
            instr = last_exit_counters.get("instr_m")
        _, status, ru = os.wait4(proc.pid, 0)
        t1 = time.perf_counter()
        row = {"build": f"{argv[0]}-alone", "step": step["id"], "rep": rep, "wall_ms": round((t1 - t0) * 1e3, 3),
               "cpu_ms": round((ru.ru_utime + ru.ru_stime) * 1e3, 3), "out_bytes": len(out)}
        if instr is not None:
            row["instr_m"] = instr
        rows.append(row)
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", action="append", required=True, help="name=command (repeatable)")
    ap.add_argument("--tree", required=True, type=Path, help="the folder Pi runs in (the paths of the corpus are below it)")
    ap.add_argument("--corpus", required=True, type=Path, help="JSON list of {id, tool, args}")
    ap.add_argument("--only", help="comma-separated step ids")
    ap.add_argument("--repeat", type=int, default=3, help="calls of each step in a row in a session")
    ap.add_argument("--rounds", type=int, default=1, help="sessions of each build, interleaved")
    ap.add_argument("--session-calls", type=int, default=60,
                    help="most calls in one session (the results fill the model's context: past about 160 calls Pi stops)")
    ap.add_argument("--direct", action="store_true", help="also run rg/fd alone, `--repeat` times per step")
    ap.add_argument("--cold", action="store_true", help="Linux: drop the tree's file pages before each step")
    ap.add_argument("--limit", type=int, help="the limit of every call (a high one compares builds' whole results)")
    ap.add_argument("--texts", type=Path, help="write each build's first result of each step here (JSON)")
    ap.add_argument("--out", type=Path, required=True, help="JSONL rows (appended)")
    a = ap.parse_args()
    if a.cold and MACOS:
        raise SystemExit("--cold needs Linux (posix_fadvise)")
    corpus = json.loads(a.corpus.read_text())
    if a.only:
        wanted = set(a.only.split(","))
        corpus = [s for s in corpus if s["id"] in wanted]
    if a.limit:
        corpus = [{**s, "args": {**s["args"], "limit": a.limit}} for s in corpus]
    tree = a.tree.resolve()
    tools_dir = Path(tempfile.mkdtemp(prefix="pibolt-counted-"))
    tool_env = counted_tools(tools_dir)
    texts = {} if a.texts else None
    texts_path = a.texts.resolve() if a.texts else None
    with a.out.open("a") as out:
        for r in range(a.rounds):
            per_session = max(1, a.session_calls // a.repeat)
            for start in range(0, len(corpus), per_session):
                part = corpus[start:start + per_session]
                for build in parse_builds(a.build):
                    for row in session(build, tree, part, a.repeat, tool_env, a.cold, texts if r == 0 else None):
                        out.write(json.dumps({"round": r, "tree": tree.name, **row}) + "\n")
                    out.flush()
            if a.direct:
                for step in corpus:
                    for row in run_direct(step, tree, a.repeat, a.cold):
                        out.write(json.dumps({"round": r, "tree": tree.name, **row}) + "\n")
                out.flush()
    if texts is not None:
        texts_path.write_text(json.dumps({f"{b}\t{s}": t for (b, s), t in texts.items()}, indent=0))
    shutil.rmtree(tools_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
