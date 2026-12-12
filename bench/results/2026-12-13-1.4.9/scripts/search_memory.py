#!/usr/bin/env python3
"""Linux: a process's own memory (Private_Dirty, /proc/PID/smaps_rollup) while Pi's grep and find tools replay a search
corpus, and after. One `pi -p --mode json` session per build and round replays the whole corpus (each call `--repeat`
times in a row) against a local fake model; a sampler reads the process's private dirty memory and thread count every
`--every-ms` ms. Reported per run: memory when Pi sends its first request (started, before any call), the peak during the
calls (first request to the request after the last call), at the request after the last call, and while the fake model holds its final answer: --hold-at seconds after the last call (the search workers end
after 30 s idle; kept walks stay for 10 min). Builds interleaved, the order reversed every other round.

Example: search_memory.py --build 1.4.1=rel/pi-start --build candidate=cand/pi-start --tree trees/linux \\
           --corpus bench/search-corpus/linux.json --repeat 3 --rounds 4 --out mem.jsonl
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def own_kb(pid: int) -> tuple[int | None, int | None]:
    """Private_Dirty in kB and the number of threads, or None when the process is gone."""
    try:
        with open(f"/proc/{pid}/smaps_rollup") as f:
            dirty = sum(int(line.split()[1]) for line in f if line.startswith("Private_Dirty:"))
        with open(f"/proc/{pid}/status") as f:
            threads = next(int(line.split()[1]) for line in f if line.startswith("Threads:"))
        return dirty, threads
    except (OSError, StopIteration, ValueError):
        return None, None


class Model:
    """A fake OpenAI-compatible model replaying `steps` as one tool call per turn; the final answer is held `hold` seconds."""

    def __init__(self, steps: list[dict], hold: float):
        self.steps, self.hold = steps, hold
        self.last_call_done = threading.Event()  # set when the request after the last tool call arrives
        self.pid = None
        self.t0 = 0.0
        self.at_first: tuple[float, int | None] | None = None  # (time, kB) when the first request arrived: Pi started
        self.at_last: tuple[float, int | None] | None = None   # (time, kB) when the request after the last call arrived
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                body = json.dumps({"object": "list", "data": [{"id": "fake-model", "object": "model"}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                turn = sum(1 for m in req.get("messages", []) if m.get("role") == "tool")
                if outer.pid is not None:
                    if turn == 0 and outer.at_first is None:
                        outer.at_first = (time.monotonic() - outer.t0, own_kb(outer.pid)[0])
                    elif turn >= len(outer.steps) and outer.at_last is None:
                        outer.at_last = (time.monotonic() - outer.t0, own_kb(outer.pid)[0])
                def chunk(delta=None, finish=None):
                    return b"data: " + json.dumps({"id": "fake", "object": "chat.completion.chunk", "model": "fake-model",
                                                   "choices": [{"index": 0, "delta": delta or {}, "finish_reason": finish}]}).encode() + b"\n\n"
                out = [chunk({"role": "assistant", "content": ""})]
                if turn < len(outer.steps):
                    s = outer.steps[turn]
                    out.append(chunk({"tool_calls": [{"index": 0, "id": f"call_{turn}", "type": "function",
                                                       "function": {"name": s["tool"], "arguments": json.dumps(s["args"])}}]}))
                    out.append(chunk(finish="tool_calls"))
                else:
                    outer.last_call_done.set()
                    time.sleep(outer.hold)
                    out.append(chunk({"content": "Done: searches replayed."}))
                    out.append(chunk(finish="stop"))
                out.append(b"data: [DONE]\n\n")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                for piece in out:
                    self.wfile.write(f"{len(piece):x}\r\n".encode() + piece + b"\r\n")
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def run(build, tree: Path, steps: list[dict], every_ms: float, hold_at: list[float]) -> dict:
    from harness import MODEL_ARGS, pi_env, pi_home
    hold = max(hold_at) + 3
    model = Model(steps, hold)
    samples: list[tuple[float, int, int]] = []
    marks: dict[str, float] = {}
    try:
        with pi_home(model.port) as home:
            env = pi_env(home, {"TERM": "dumb"})
            t0 = model.t0 = time.monotonic()
            proc = subprocess.Popen([*build.argv, "-p", "--no-session", "--mode", "json", *MODEL_ARGS, "--tools", "grep,find",
                                     "Replay the searches"], cwd=tree, env=env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            model.pid = proc.pid
            stop = threading.Event()

            def sampler():
                while not stop.is_set():
                    kb, th = own_kb(proc.pid)
                    if kb is not None:
                        samples.append((time.monotonic() - t0, kb, th))
                    time.sleep(every_ms / 1000)

            threading.Thread(target=sampler, daemon=True).start()
            calls = 0
            for raw in proc.stdout:
                try:
                    event = json.loads(raw)
                except ValueError:
                    continue
                kind = event.get("type")
                if kind == "tool_execution_start" and "first_call" not in marks:
                    marks["first_call"] = time.monotonic() - t0
                elif kind == "tool_execution_end":
                    calls += 1
                    if calls == len(steps):
                        model.last_call_done.wait(60)
                        marks["last_call"] = time.monotonic() - t0
                        for at in hold_at:
                            time.sleep(max(0.0, marks["last_call"] + at - (time.monotonic() - t0)))
                            kb, th = own_kb(proc.pid)
                            marks[f"after{at:g}s_kb"] = kb
                            marks[f"after{at:g}s_threads"] = th
                            if THREAD_NAMES:
                                marks[f"after{at:g}s_thread_names"] = thread_names(proc.pid)
            proc.wait(timeout=hold + 60)
            stop.set()
    finally:
        model.close()
    first, start_kb = model.at_first or (0.0, None)
    last, last_kb = model.at_last or (1e9, None)
    during = [(kb, th) for t, kb, th in samples if first <= t <= last]
    if start_kb:
        during.append((start_kb, 0))
    if last_kb:
        during.append((last_kb, 0))
    row = {"build": build.name, "tree": tree.name, "calls": calls, "expected_calls": len(steps), "status": proc.returncode,
           "start_mb": round(start_kb / 1024, 2) if start_kb else None,
           "peak_mb": round(max(kb for kb, _ in during) / 1024, 2) if during else None,
           "max_threads": max(th for _, th in during) if during else None,
           "last_call_mb": round(last_kb / 1024, 2) if last_kb else None,
           "calls_s": round(last - first, 2), "samples": len([1 for t, _, _ in samples if first <= t <= last])}
    for at in hold_at:
        kb = marks.get(f"after{at:g}s_kb")
        row[f"after{at:g}s_mb"] = round(kb / 1024, 2) if kb else None
        row[f"after{at:g}s_threads"] = marks.get(f"after{at:g}s_threads")
        if THREAD_NAMES:
            row[f"after{at:g}s_thread_names"] = marks.get(f"after{at:g}s_thread_names")
    return row


THREAD_NAMES = False


def thread_names(pid):
    """--thread-names (this round): the process's threads by name (/proc/PID/task/*/comm), counted."""
    names = {}
    for task in Path(f"/proc/{pid}/task").glob("*"):
        try:
            name = (task / "comm").read_text().strip()
        except OSError:
            continue
        names[name] = names.get(name, 0) + 1
    return dict(sorted(names.items()))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bench", type=Path, required=True, help="the bench/ folder (harness.py)")
    ap.add_argument("--build", action="append", required=True, help="name=command (repeatable)")
    ap.add_argument("--tree", required=True, type=Path)
    ap.add_argument("--corpus", required=True, type=Path)
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--thread-names", action="store_true", help="also record the threads by name at each hold mark")
    ap.add_argument("--rounds", type=int, default=4)
    ap.add_argument("--every-ms", type=float, default=5)
    ap.add_argument("--hold-at", default="1,12,35", help="seconds after the last call to read memory (comma-separated)")
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    global THREAD_NAMES
    THREAD_NAMES = a.thread_names
    sys.path.insert(0, str(a.bench.resolve()))
    from harness import parse_builds
    builds = parse_builds(a.build)
    corpus = json.loads(a.corpus.read_text())
    steps = [{"tool": s["tool"], "args": s["args"]} for s in corpus for _ in range(a.repeat)]
    hold_at = [float(x) for x in a.hold_at.split(",")]
    with a.out.open("a") as out:
        for r in range(a.rounds):
            order = builds if r % 2 == 0 else list(reversed(builds))
            for b in order:
                row = {"round": r, **run(b, a.tree.resolve(), steps, a.every_ms, hold_at)}
                print(json.dumps(row), flush=True)
                out.write(json.dumps(row) + "\n")
                out.flush()


if __name__ == "__main__":
    main()
