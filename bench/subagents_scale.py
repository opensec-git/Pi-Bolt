#!/usr/bin/env python3
"""Pi with N background subagents at once: the main agent, in RPC mode with the opensec-pi-subagents extension
(`--no-extensions -e DIR`, so no other extension loads), asks for N `Agent` calls in one message; every subagent runs in
Pi's process, talks to the same scripted model (fake_model_subagents.py) for four turns (read a small file, bash echo, grep,
an answer), and its completion is delivered back to the main agent, which answers each notification briefly.

Measured per build and N, from the prompt on (startup is not counted):

  children_done_s    until the model sent the last subagent its answer (the model's clock is the harness's: time.monotonic())
  results_s          until the main agent had a completion notification for every one of the N subagents (RPC events;
                     the extension waits about 200 ms after a completion for others to send with it to an idle parent)
  settled_s          until the main agent's last turn ended (agent_settled after the last notification)
  spawn_burst_ms     from the end of the spawn turn (N tool calls) to the first request of the Nth subagent: all N running
  rtt_ms             round trips of `get_state` on the main agent's RPC channel, one every --ping-ms while the run lasts
                     (p50/p95/max; idle_rtt_ms is the same before the prompt): how responsive Pi stays under the load.
                     A run that ends in under a second has only a few of them; --pace-ms makes the run last longer
  cpu_ms             CPU (user + system) of the process tree: Pi, its live descendants, and the children it has reaped
                     (macOS ri_child_*_time, Linux cutime/cstime), from the prompt to settled_s; settle_cpu_ms over the
                     --settle seconds after it; instr_m (macOS) the instructions Pi's own process retired over the same span
  peak_rss_mb        largest sum of the tree's resident memory, sampled every --sample-ms (peak_own_mb: macOS physical
                     footprint, Linux RssAnon; a spike shorter than a sample can be missed); parent_peak_own_mb is
                     macOS's exact lifetime peak footprint of Pi itself
  settled_rss_mb     the tree's resident memory (and own) --settle seconds after settled_s
  requests           model requests (main agent, subagents); every subagent must make exactly 4

A run is ok only if all N subagents made their 4 requests with the expected tool results, every completion reached the
main agent as a `completed` notification, and Pi wrote no crash or extension error; otherwise its problems are listed.

Builds are interleaved in every round (reversed on odd rounds) after --warmup rounds at the smallest N, which are not kept.
Each run gets a fresh model server, Pi home (with `maxConcurrent` in subagents.json set to --concurrency, default N: all
at once) and project folder. Medians go to a Markdown table on stdout, each run to --out (JSONL).

Example:
  bench/subagents_scale.py --build pi-bolt=~/.pi-bolt/pi-bolt-darwin-arm64/pi --agents 10,50,100 --runs 3 --out sub.jsonl
"""

import argparse
import contextlib
import ctypes
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_model_subagents import child_steps
from harness import (
    MACOS, MODEL_ARGS, WINDOWS, _rusage_macos, cpu_ms, fake_model, mach_ticks_ms, median, parse_builds, pi_env, pi_home,
    pinned, workdir,
)

CRASH = re.compile(rb"panic|has crashed|Segmentation fault|SIGSEGV|SIGILL|SIGBUS|Illegal instruction|core dumped|ASSERTION FAILED")
TICK_MS = 1000 / os.sysconf("SC_CLK_TCK") if not (MACOS or WINDOWS) else None


# ---- The process tree: descendants, CPU and memory, without psutil ----

def children(pid):
    if MACOS:
        global _libproc_children
        if "_libproc_children" not in globals():
            _libproc_children = ctypes.CDLL("/usr/lib/libproc.dylib").proc_listchildpids
        buf = (ctypes.c_int * 4096)()
        n = _libproc_children(pid, buf, ctypes.sizeof(buf))
        return [p for p in buf[:max(n, 0)] if p > 0]
    # (Linux and Android: the kernel's list of each thread's children, or a scan of /proc where that file is missing.)
    try:
        out = []
        for tid in os.listdir(f"/proc/{pid}/task"):
            with open(f"/proc/{pid}/task/{tid}/children") as f:
                out += [int(p) for p in f.read().split()]
        return out
    except OSError:
        pass
    out = []
    for name in os.listdir("/proc"):
        if name.isdigit():
            with contextlib.suppress(OSError, IndexError, ValueError):
                with open(f"/proc/{name}/stat") as f:
                    if int(f.read().rsplit(")", 1)[1].split()[1]) == pid:
                        out.append(int(name))
    return out


def descendants(pid):
    out, todo = [], [pid]
    while todo:
        kids = children(todo.pop())
        out += kids
        todo += kids
    return out


def proc_stat(pid):
    """Linux: (utime + stime, cutime + cstime) in ms from /proc/<pid>/stat."""
    with open(f"/proc/{pid}/stat") as f:
        fields = f.read().rsplit(")", 1)[1].split()
    return (int(fields[11]) + int(fields[12])) * TICK_MS, (int(fields[13]) + int(fields[14])) * TICK_MS


def tree_cpu(pid):
    """(Pi's own CPU, CPU of its live descendants and of the children it has reaped) in ms."""
    own = cpu_ms(pid)
    if MACOS:
        ri = _rusage_macos(pid)
        reaped = mach_ticks_ms(ri[10] + ri[11]) if ri else 0.0
    else:
        reaped = proc_stat(pid)[1]
    live = 0.0
    for child in descendants(pid):
        with contextlib.suppress(OSError, TypeError, IndexError):
            if MACOS:
                ri = _rusage_macos(child)
                live += mach_ticks_ms(ri[0] + ri[1]) if ri else 0.0
            else:
                live += proc_stat(child)[0]
    return own, reaped + live


def own_instructions_m(pid):
    """macOS: the instructions Pi itself retired so far (not its children), in millions; None elsewhere."""
    ri = _rusage_macos(pid) if MACOS else None
    return ri[29] / 1e6 if ri else None


def memory(pid):
    """(resident, own) MB of one process: macOS resident and physical footprint, Linux VmRSS and RssAnon."""
    if MACOS:
        ri = _rusage_macos(pid)
        return (ri[6] / (1 << 20), ri[7] / (1 << 20)) if ri else (0.0, 0.0)
    rss = own = 0.0
    with contextlib.suppress(OSError):
        with open(f"/proc/{pid}/status") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    rss = int(line.split()[1]) / 1024
                elif line.startswith("RssAnon:"):
                    own = int(line.split()[1]) / 1024
    return rss, own


def tree_memory(pid):
    """(resident MB, own MB, processes) of Pi and its descendants."""
    pids = [pid, *descendants(pid)]
    rss = own = 0.0
    for p in pids:
        r, o = memory(p)
        rss, own = rss + r, own + o
    return rss, own, len(pids)


class TreeSampler(threading.Thread):
    """Samples the tree's memory every `interval` seconds and keeps the largest sums."""

    def __init__(self, pid, interval):
        super().__init__(daemon=True)
        self.pid, self.interval = pid, interval
        self.peak_rss = self.peak_own = 0.0
        self.max_procs = 0
        self.stop = threading.Event()

    def run(self):
        while not self.stop.is_set():
            with contextlib.suppress(OSError):
                rss, own, procs = tree_memory(self.pid)
                self.peak_rss, self.peak_own = max(self.peak_rss, rss), max(self.peak_own, own)
                self.max_procs = max(self.max_procs, procs)
            self.stop.wait(self.interval)




# ---- Pi in RPC mode ----

class Rpc:
    """Pi's RPC channel. A thread reads its events and keeps what a run needs (ping round trips, completion notifications,
    the main agent's settles, errors); commands are written under a lock."""

    def __init__(self, proc):
        self.proc = proc
        self.lock = threading.Lock()
        self.cond = threading.Condition()
        self.pings = {}  # ping id -> sent at
        self.rtt = []  # (sent at, round trip ms)
        self.responses = {}
        self.notified = {}  # task number -> how it ended
        self.notification_messages = 0
        self.last_notification = None
        self.settles = []
        self.errors = []
        self.eof = False
        threading.Thread(target=self.read, daemon=True).start()

    def send(self, command):
        line = (json.dumps(command) + "\n").encode()
        with self.lock:
            if command["id"].startswith("ping-"):
                self.pings[command["id"]] = time.monotonic()
            self.proc.stdin.write(line)
            self.proc.stdin.flush()

    def read(self):
        for line in self.proc.stdout:
            now = time.monotonic()
            # Most lines are streaming deltas: only the few a run needs are parsed.
            if line.startswith(b'{"id":"ping-'):
                with self.lock:
                    sent = self.pings.pop(json.loads(line)["id"], None)
                if sent is not None:
                    self.rtt.append((sent, (now - sent) * 1000))
            elif line.startswith(b'{"id":'):
                event = json.loads(line)
                if event.get("type") == "response":
                    if not event.get("success"):
                        self.errors.append(f"command {event.get('command')} failed: {event.get('error')}")
                    with self.cond:
                        self.responses[event["id"]] = event
                        self.cond.notify_all()
            elif line.startswith(b'{"type":"agent_settled"'):
                with self.cond:
                    self.settles.append(now)
                    self.cond.notify_all()
            elif line.startswith(b'{"type":"message_end"') and b"subagent-notification" in line:
                content = json.loads(line)["message"].get("content")
                text = content if isinstance(content, str) else "".join(
                    p.get("text", "") for p in content or [] if isinstance(p, dict))
                with self.cond:
                    self.notification_messages += 1
                    for k, status in re.findall(r'<summary>Agent "Bench task (\d+)" (\w+)', text):
                        self.notified[int(k)] = status
                    self.last_notification = now
                    self.cond.notify_all()
            elif line.startswith(b'{"type":"extension_error"'):
                self.errors.append("extension error: " + line[:400].decode("utf-8", "replace").strip())
        with self.cond:
            self.eof = True
            self.cond.notify_all()

    def request(self, command, timeout):
        self.send(command)
        with self.cond:
            if not self.cond.wait_for(lambda: command["id"] in self.responses or self.eof, timeout):
                raise RuntimeError(f"no answer to {command['type']} in {timeout}s")
            if command["id"] not in self.responses:
                raise RuntimeError(f"Pi exited (status {self.proc.poll()})")
            return self.responses[command["id"]]

    def wait(self, done, timeout):
        """Until done() (called under the lock), Pi exits or the timeout; returns done()."""
        with self.cond:
            self.cond.wait_for(lambda: done() or self.eof, timeout)
            return done()


class Pinger(threading.Thread):
    """Sends `get_state` every `interval` seconds, whether or not the last one was answered: a stalled event loop then
    shows as many slow round trips, in proportion to how long it stalled."""

    def __init__(self, rpc, interval):
        super().__init__(daemon=True)
        self.rpc, self.interval = rpc, interval
        self.stop = threading.Event()
        self.n = 0

    def run(self):
        while not self.stop.is_set():
            self.n += 1
            with contextlib.suppress(OSError, ValueError):
                self.rpc.send({"id": f"ping-{self.n}", "type": "get_state"})
            self.stop.wait(self.interval)


def percentile(values, p):
    values = sorted(values)
    if not values:
        return None
    return values[min(len(values) - 1, max(0, round(p / 100 * len(values) + 0.5) - 1))]


def rtt_summary(rows):
    ms = [ms for _, ms in rows]
    if not ms:
        return {"n": 0}
    return {"n": len(ms), "p50": round(percentile(ms, 50), 2), "p95": round(percentile(ms, 95), 2), "max": round(max(ms), 2)}


def task_files(cwd, n):
    """tasks/task-<k>.txt: a few lines of notes and the marker the subagent greps for."""
    tasks = Path(cwd) / "tasks"
    tasks.mkdir()
    for k in range(n):
        lines = [f"Notes for task {k}, line {i}: the module wires the session state into the renderer." for i in range(30)]
        lines.insert(17, f"marker-{k}-ok")
        (tasks / f"task-{k}.txt").write_text("\n".join(lines) + "\n")


def stats(port):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/stats", timeout=30) as r:
        return json.loads(r.read())


def session_files(home):
    return sorted(str(p) for p in Path(home).rglob("*.jsonl") if "sessions" in p.parts)


def run(build, n, a):
    """One run: Pi in RPC mode, N subagents; returns the row for --out."""
    row = {"build": build.name, "agents": n, "concurrency": a.concurrency or n}
    problems = []
    with fake_model(pace_ms=a.pace_ms, script="fake_model_subagents.py") as port, pi_home(port) as home, workdir() as cwd:
        (home / "subagents.json").write_text(json.dumps({"maxConcurrent": a.concurrency or n}))
        task_files(cwd, n)
        stderr_path = Path(tempfile.mkstemp(prefix="pibolt-subagents-stderr-")[1])
        extension = a.build_extension.get(build.name, a.extension)
        row["extension"] = json.loads((Path(extension) / "package.json").read_text()).get("version")
        argv = pinned([*build.argv, "--mode", "rpc", "--no-extensions", "-e", extension, *MODEL_ARGS], a.cpus)
        with open(stderr_path, "wb") as stderr:
            proc = subprocess.Popen(argv, cwd=cwd, env=pi_env(home, {"TERM": "dumb"}), stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, stderr=stderr)
        sampler = TreeSampler(proc.pid, a.sample_ms / 1000)
        sampler.start()
        rpc = Rpc(proc)
        pinger = None
        try:
            ready = rpc.request({"id": "ready", "type": "get_state"}, 120)
            parent_session = ready.get("data", {}).get("sessionFile")
            # Round trips of the idle main agent, for comparison.
            idle = Pinger(rpc, a.ping_ms / 1000)
            idle.start()
            time.sleep(max(1.0, 20 * a.ping_ms / 1000))
            idle.stop.set()
            idle.join()
            time.sleep(0.2)
            row["idle_rtt_ms"] = rtt_summary(rpc.rtt)
            rpc.rtt.clear()
            rpc.pings.clear()

            cpu0 = tree_cpu(proc.pid)
            instr0 = own_instructions_m(proc.pid)
            t0 = time.monotonic()
            pinger = Pinger(rpc, a.ping_ms / 1000)
            pinger.start()
            rpc.send({"id": "run", "type": "prompt",
                      "message": f"SUBAGENTS-SPAWN {n}: start {n} background agents and wait for them."})

            def finished():
                return (len(rpc.notified) >= n and rpc.last_notification is not None
                        and any(s > rpc.last_notification for s in rpc.settles))

            if not rpc.wait(finished, a.timeout):
                problems.append(f"not finished after {a.timeout}s: {len(rpc.notified)} of {n} notified"
                                + (f", Pi exited ({proc.poll()})" if rpc.eof else ""))
            pinger.stop.set()
            pinger.join()
            cpu1 = tree_cpu(proc.pid)
            instr1 = own_instructions_m(proc.pid)
            t_settled = max(rpc.settles[-1:] + [rpc.last_notification or 0]) if not problems else time.monotonic()
            # (A ping still unanswered when the run ends counts as a round trip until now.)
            time.sleep(0.2)
            with rpc.lock:
                lost = [(sent, (time.monotonic() - sent) * 1000) for sent in rpc.pings.values()]
            row["rtt_ms"] = rtt_summary(rpc.rtt + lost)
            row["rtt_ms"]["unanswered"] = len(lost)

            time.sleep(a.settle)
            cpu2 = tree_cpu(proc.pid)
            rss, own, procs = tree_memory(proc.pid)
            row.update(settled_rss_mb=round(rss, 1), settled_own_mb=round(own, 1), settled_processes=procs)
            if MACOS:
                ri = _rusage_macos(proc.pid)
                row["parent_peak_own_mb"] = round(ri[28] / (1 << 20), 1) if ri else None
            elif not WINDOWS:
                with contextlib.suppress(OSError), open(f"/proc/{proc.pid}/status") as status:
                    for line in status:
                        if line.startswith("VmHWM:"):
                            row["parent_peak_rss_mb"] = round(int(line.split()[1]) / 1024, 1)

            model = stats(port)
            kids = model["children"]
            last_child = max((c["final"] for c in kids.values() if c["final"]), default=None)
            first_requests = sorted(c["first"] for c in kids.values())
            row.update({
                "children_done_s": round(last_child - t0, 3) if last_child else None,
                "results_s": round(rpc.last_notification - t0, 3) if rpc.last_notification else None,
                "settled_s": round(t_settled - t0, 3),
                "spawn_sent_s": round(model["spawn_sent"] - t0, 3) if model["spawn_sent"] else None,
                "spawn_burst_ms": round((first_requests[-1] - model["spawn_sent"]) * 1000, 1)
                if model["spawn_sent"] and len(first_requests) >= n else None,
                "child_run_ms": {"p50": round(median([(c["final"] - c["first"]) * 1000 for c in kids.values() if c["final"]]) or 0, 1),
                                 "max": round(max([(c["final"] - c["first"]) * 1000 for c in kids.values() if c["final"]] or [0]), 1)},
                "cpu_ms": round(sum(cpu1) - sum(cpu0), 1),
                **({"instr_m": round(instr1 - instr0, 1)} if instr0 is not None and instr1 is not None else {}),
                "cpu_parent_ms": round(cpu1[0] - cpu0[0], 1),
                "cpu_children_ms": round(cpu1[1] - cpu0[1], 1),
                "settle_cpu_ms": round(sum(cpu2) - sum(cpu1), 1),
                "peak_rss_mb": round(sampler.peak_rss, 1),
                "peak_own_mb": round(sampler.peak_own, 1),
                "max_processes": sampler.max_procs,
                "requests": {"total": model["requests"], "parent": model["parent_requests"], "children": model["child_requests"]},
                "subagents_seen": len(kids),
                "notified": len(rpc.notified),
                "notification_messages": rpc.notification_messages,
            })
            row["child_sessions"] = len([f for f in session_files(home) if f != parent_session])

            # Did all of it really happen?
            if len(kids) != n:
                problems.append(f"{len(kids)} of {n} subagents made a request")
            steps = len(child_steps(0)) + 1
            wrong = [k for k, c in kids.items() if c["requests"] != steps or not c["final"]]
            if wrong:
                problems.append(f"{len(wrong)} subagents did not make exactly {steps} requests (e.g. {wrong[:5]})")
            bad = [k for k, c in kids.items() if not all(c["checks"])]
            if bad:
                problems.append(f"{len(bad)} subagents got unexpected tool results (e.g. {bad[:5]}: {kids[bad[0]]['checks']})")
            not_done = sorted(k for k, s in rpc.notified.items() if s != "completed")
            if len(rpc.notified) != n or not_done:
                problems.append(f"{len(rpc.notified)} of {n} completions reached the main agent"
                                + (f"; not completed: {not_done[:5]}" if not_done else ""))
            if model["unknown_requests"]:
                problems.append(f"{model['unknown_requests']} model requests from neither the main agent nor a subagent")
            if model["notified_max"] != n:
                problems.append(f"the main agent's last request listed {model['notified_max']} of {n} results")
            problems += rpc.errors
        except (RuntimeError, OSError) as e:
            problems.append(f"{type(e).__name__}: {e}")
        finally:
            for thread in (pinger, sampler):
                if thread:
                    thread.stop.set()
            with contextlib.suppress(OSError):
                proc.stdin.close()
            try:
                proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                problems.append("Pi did not exit within 30 s of its input closing")
                proc.kill()
                proc.wait()
            err = stderr_path.read_bytes()
            stderr_path.unlink()
            if proc.returncode not in (0, None) and not problems:
                problems.append(f"exit status {proc.returncode}")
            if err.strip():
                row["stderr"] = err[-2000:].decode("utf-8", "replace")
                last = err.strip().splitlines()[-1][:200].decode("utf-8", "replace")
                problems.append(("crash: " if CRASH.search(err) else "stderr: ") + last)
    row["exit"] = proc.returncode
    row["ok"] = not problems
    row["problems"] = problems
    return row


def summarize(rows, builds, agents):
    """The Markdown table: medians of the runs that are ok, per build and N."""
    print("\n| build | N | ok | children done s | all results s | spawn burst ms | RPC rtt p50 / p95 / max ms | CPU s (tree) "
          "| peak RSS MB (tree) | settled RSS MB | requests |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for n in agents:
        for build in builds:
            runs = [r for r in rows if r["build"] == build.name and r["agents"] == n]
            good = [r for r in runs if r["ok"]] or runs
            if not runs:
                continue

            def med(key, sub=None, digits=1, scale=1):
                values = [(r.get(key) or {}).get(sub) if sub else r.get(key) for r in good]
                value = median([v * scale for v in values if v is not None])
                return "—" if value is None else f"{value:.{digits}f}"

            print(f"| {build.name} | {n} | {sum(r['ok'] for r in runs)}/{len(runs)} | {med('children_done_s', digits=2)} "
                  f"| {med('results_s', digits=2)} | {med('spawn_burst_ms')} "
                  f"| {med('rtt_ms', 'p50')} / {med('rtt_ms', 'p95')} / {med('rtt_ms', 'max')} "
                  f"| {med('cpu_ms', digits=2, scale=1 / 1000)} | {med('peak_rss_mb', digits=0)} | {med('settled_rss_mb', digits=0)} "
                  f"| {med('requests', 'total', digits=0)} |")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", action="append", required=True, help="name=command that starts Pi (repeatable)")
    ap.add_argument("--extension", default=os.environ.get("PIBOLT_SUBAGENTS_EXTENSION"),
                    help="the opensec-pi-subagents package folder, loaded with -e (default: $PIBOLT_SUBAGENTS_EXTENSION)")
    ap.add_argument("--build-extension", action="append", default=[], metavar="NAME=DIR",
                    help="the extension folder for one build (repeatable; others use --extension): e.g. each release with the version it pins")
    ap.add_argument("--agents", default="10,50,100", help="numbers of subagents (comma-separated)")
    ap.add_argument("--runs", type=int, default=3, help="measured rounds")
    ap.add_argument("--warmup", type=int, default=1, help="rounds at the smallest N first, not kept")
    ap.add_argument("--concurrency", type=int, default=0, help="the extension's maxConcurrent (default: N, all at once; "
                    "the extension's own default is 10)")
    ap.add_argument("--ping-ms", type=float, default=50, help="one get_state on the RPC channel every N ms")
    ap.add_argument("--sample-ms", type=float, default=50, help="sample the tree's memory every N ms")
    ap.add_argument("--settle", type=float, default=5, help="seconds after the last result before memory is read")
    ap.add_argument("--pace-ms", type=float, default=0, help="the model streams one event every N ms (default: at once)")
    ap.add_argument("--timeout", type=float, default=900, help="seconds a run may take")
    ap.add_argument("--cpus", help="pin Pi to these cores (taskset list; Linux only)")
    ap.add_argument("--out", help="append each run to this JSONL file")
    a = ap.parse_args()
    if WINDOWS:
        sys.exit("subagents_scale.py runs on macOS, Linux and Android (Termux)")
    per_build = {}
    for item in a.build_extension:
        name, sep, folder = item.partition("=")
        if not sep or not folder:
            sys.exit(f"--build-extension {item}: NAME=DIR")
        per_build[name] = os.path.abspath(os.path.expanduser(folder))
    a.build_extension = per_build
    if not a.extension and not per_build:
        sys.exit("--extension (or PIBOLT_SUBAGENTS_EXTENSION): the opensec-pi-subagents package folder to load")
    a.extension = os.path.abspath(os.path.expanduser(a.extension)) if a.extension else None
    for folder in [a.extension, *per_build.values()]:
        if folder and not (Path(folder) / "package.json").is_file():
            sys.exit(f"{folder}: no package.json there")
    agents = [int(n) for n in a.agents.split(",")]
    builds = parse_builds(a.build)
    missing = [b.name for b in builds if b.name not in a.build_extension and not a.extension]
    if missing:
        sys.exit(f"no extension folder for {', '.join(missing)}: --extension or --build-extension NAME=DIR")
    rows = []
    rounds = [("warmup", min(agents))] * a.warmup + [(rnd, n) for rnd in range(a.runs) for n in agents]
    for i, (rnd, n) in enumerate(rounds):
        for build in (builds if i % 2 == 0 else builds[::-1]):
            started = time.monotonic()
            row = run(build, n, a)
            row["round"] = rnd
            took = time.monotonic() - started
            rtt = row.get("rtt_ms", {})
            print(f"{build.name:12s} N={n:<4d} round {rnd}: {'ok' if row['ok'] else 'FAILED'} in {took:.0f}s; "
                  f"results {row.get('results_s')}s, spawn burst {row.get('spawn_burst_ms')} ms, "
                  f"rtt p50/p95/max {rtt.get('p50')}/{rtt.get('p95')}/{rtt.get('max')} ms, cpu {row.get('cpu_ms')} ms, "
                  f"peak {row.get('peak_rss_mb')} MB, settled {row.get('settled_rss_mb')} MB, requests {row.get('requests')}",
                  flush=True)
            for problem in row["problems"]:
                print(f"   problem: {problem}", flush=True)
            if rnd == "warmup":
                continue
            rows.append(row)
            if a.out:
                with open(a.out, "a") as f:
                    f.write(json.dumps(row) + "\n")
    summarize(rows, builds, agents)
    sys.exit(0 if all(r["ok"] for r in rows) else 1)


if __name__ == "__main__":
    main()
