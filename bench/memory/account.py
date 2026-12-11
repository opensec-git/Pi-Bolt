#!/usr/bin/env python3
"""Where a Pi-Bolt process's memory is: one build, one scenario, and at each of the scenario's checkpoints the process's
memory split by kind, from the kernel's own map of it (Linux: /proc/PID/smaps; macOS: vmmap).

Kinds (by address and mapping; the static region is at 0x200000000000 on Linux x86-64 and macOS):
  static_heap    the static heap, mapped copy-on-write from the executable: `own` is the pages written to (each became private)
  code_image     the code image and its read-only data, mapped from the executable
  realm_blocks   the static region's zero-filled blocks for the compiled code's data, one per realm (main, workers)
  structures     JSC's Structure region (4 GB of addresses)
  malloc_gc      mimalloc's arenas: the JavaScript heap's blocks and every malloc of Bun and JSC (1 GB of addresses at 2 TiB and
                 up; with workers, more arenas)
  stacks         thread stacks
  sys_malloc     the system malloc (glibc arenas, macOS malloc zones)
  runtime_image  the executable's own text and data (outside the static region)
  libs           other files (shared libraries, the dyld shared cache)
  other          the rest (page tables on macOS, other anonymous memory)
Each kind has `rss` (resident) and `own` (Linux: Private_Dirty; macOS: dirty + compressed, what the footprint counts), in KB.

With --probe the build loads memprobe.ts (`-e`): at each checkpoint it appends the JavaScript heap's figures (bun:jsc heapStats,
process.memoryUsage, mimalloc's counters) to the output; --snapshot also writes a heap snapshot (into --snapshot-dir). The probe
itself costs memory: compare with --control (empty.ts loaded the same way).

Scenarios:
  idle        the TUI, started and settled
  prompts5    the TUI, 5 prompts of benchmark.py's interactive scenario; checkpoints right after and 12 s later
  headless    `pi -p` with benchmark.py's prompt; checkpoint while the model holds its final answer
  longanswer  the TUI streaming a 60,000-character Markdown answer; checkpoints mid-stream and after it
  resume      `pi -c` of the 2,292-entry session (long_transcript.py), fullscreen; checkpoint once drawn
  long        the TUI, --prompts prompts of fake_model_long.py (5 turns each, about 150 KB of tool results per prompt);
              a checkpoint every --every prompts, and 12 s after the last
  codemode    `pi -p --tools codemode`, N codemode calls at once (drivers/codemode.py's model); checkpoints while they run

Example: bench/memory/account.py --build 141=.work/rel141-mac/pi --scenario long --prompts 100 --every 20 --out out.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import harness  # noqa: E402
from harness import MACOS, MODEL_ARGS, PROMPT, Tty, cpu_ms, done, fake_model, memory_mb, pi_env, pi_home, workdir  # noqa: E402

STATIC = 0x200000000000
REALM_BLOCKS = (0x200500000000, 0x200600000000)
CODE = (0x200600000000, 0x200800000000)
STRUCTURES = (0x200800000000, 0x200900000000)
# mimalloc reserves its arenas at hinted addresses from 2 TiB up (mi_os_get_aligned_hint): its mappings are there even when
# the kernel splits an arena into several (commit on demand, purges).
MIMALLOC_HINTS = (2 << 40, 30 << 40)
KINDS = ["static_heap", "code_image", "realm_blocks", "structures", "malloc_gc", "stacks", "sys_malloc", "runtime_image",
         "libs", "other"]


def kind_of(start: int, path: str, exe: str, perms: str, size_kb: int, after_guard: bool) -> str:
    in_exe = bool(exe) and path == exe
    if STATIC <= start < REALM_BLOCKS[0]:
        return "static_heap" if in_exe else "other"
    if REALM_BLOCKS[0] <= start < REALM_BLOCKS[1]:
        return "realm_blocks"
    if CODE[0] <= start < CODE[1]:
        return "code_image" if in_exe else "other"
    if STRUCTURES[0] <= start < STRUCTURES[1] or "JSStructureHeap" in path:
        return "structures"
    if in_exe:
        return "runtime_image"
    if path == "[stack]" or path.startswith("[stack:"):
        return "stacks"
    if path == "[heap]":
        return "sys_malloc"
    if path.startswith("/") or path == "[vdso]" or path == "[vvar]":
        return "libs"
    # Anonymous: mimalloc's arena is one mapping of 1 GB of addresses; a thread stack is a mapping right above a guard page
    # (glibc's are 8 MB, Bun's own threads' smaller); glibc's per-thread arenas are 64 MB-aligned reservations of 132 KB+.
    if size_kb >= 256 * 1024 or MIMALLOC_HINTS[0] <= start < MIMALLOC_HINTS[1]:
        return "malloc_gc"
    if after_guard and size_kb <= 16 * 1024 and perms.startswith("rw"):
        return "stacks"
    return "other"


def linux_map(pid: int, exe: str) -> tuple[dict, str]:
    raw = Path(f"/proc/{pid}/smaps").read_text()
    totals = {k: {"rss": 0, "own": 0, "pss": 0, "swap": 0} for k in KINDS}
    head = re.compile(r"^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$")
    cur = None
    prev_end, prev_guard = -1, False

    def flush():
        if cur:
            t = totals[cur["kind"]]
            for k in ("rss", "own", "pss", "swap"):
                t[k] += cur[k]

    for line in raw.splitlines():
        m = head.match(line)
        if m:
            flush()
            start, end, perms, path = int(m.group(1), 16), int(m.group(2), 16), m.group(3), m.group(4).strip()
            after_guard = prev_guard and prev_end == start
            kind = kind_of(start, path, exe, perms, (end - start) // 1024, after_guard)
            cur = {"kind": kind, "rss": 0, "own": 0, "pss": 0, "swap": 0}
            prev_end, prev_guard = end, perms.startswith("---")
            continue
        key, _, value = line.partition(":")
        if cur is not None and key in ("Rss", "Private_Dirty", "Pss", "Swap"):
            cur[{"Rss": "rss", "Private_Dirty": "own", "Pss": "pss", "Swap": "swap"}[key]] = int(value.split()[0])
    flush()
    return totals, raw


def mac_map(pid: int, exe: str) -> tuple[dict, str]:
    """footprint -v's regions: `own` is dirty + swapped (compressed), which sum to the physical footprint; pages mimalloc gave back
    as reusable are `reclaimable` and not counted."""
    path = harness.tempfile.mktemp(suffix=".json")
    subprocess.run(["footprint", "-p", str(pid), "-v", "-f", "bytes", "--swapped", "-j", path], capture_output=True)
    raw = Path(path).read_text()
    os.unlink(path)
    proc = json.loads(raw)["processes"][0]
    totals = {k: {"rss": 0.0, "own": 0.0, "swap": 0.0, "reclaimable": 0.0} for k in KINDS}
    for r in proc["regions"]:
        name, start = r["name"], r.get("addr", 0)
        region, _, path_ = name.partition(" /")
        path_ = "/" + path_ if path_ else ""
        if region.startswith("Stack") and "Guard" not in region:
            kind = "stacks"
        elif region.startswith("Malloc"):
            kind = "sys_malloc"
        elif region.startswith("App-Specific Tag 1"):
            kind = "malloc_gc"
        else:
            kind = kind_of(start, path_, exe, "rw", 0, False)
            if kind == "libs" and not path_.startswith("/"):
                kind = "other"
            if region.startswith("page table"):
                kind = "other"
        t = totals[kind]
        dirty, swapped = r.get("dirty", 0), r.get("swapped", 0)
        t["rss"] += (dirty + r.get("clean", 0)) / 1024
        t["own"] += (dirty + swapped) / 1024
        t["swap"] += swapped / 1024
        t["reclaimable"] += r.get("reclaimable", 0) / 1024
    for t in totals.values():
        for k in t:
            t[k] = round(t[k])
    return totals, raw


def footprint_kb(raw: str) -> float | None:
    return json.loads(raw)["processes"][0]["footprint"] / 1024


class Recorder:
    def __init__(self, a, build_name: str, exe: str):
        self.a, self.build, self.exe = a, build_name, exe
        self.out = open(a.out, "a")
        self.raw_dir = Path(a.raw_dir) if a.raw_dir else None
        if self.raw_dir:
            self.raw_dir.mkdir(parents=True, exist_ok=True)
        self.probe_out = None

    def capture(self, pid: int, label: str, extra: dict | None = None) -> dict:
        t0 = time.perf_counter()
        probe = None
        if self.probe_out:
            n = self._probe_lines()
            if self.a.snapshot and (not self.a.snapshot_at or label in self.a.snapshot_at.split(",")):
                Path(f"{self.probe_out}.snap").write_text("1")
            if self.a.gc_at_checkpoint:
                Path(f"{self.probe_out}.gc").write_text("1")
            os.kill(pid, signal.SIGUSR2)
            deadline = time.time() + 120
            want = n + (2 if self.a.gc_at_checkpoint else 1)
            while self._probe_lines() < want and time.time() < deadline:
                time.sleep(0.05)
            lines = Path(self.probe_out).read_text().splitlines()[n:]
            probe = [json.loads(x) for x in lines]
        rec = {"build": self.build, "scenario": self.a.scenario, "label": label, "pid": pid, "cpu_ms": round(cpu_ms(pid), 1),
               "mem": memory_mb(pid), **(extra or {})}
        if MACOS:
            totals, raw = mac_map(pid, self.exe)
            rec["footprint_kb"] = footprint_kb(raw)
        else:
            totals, raw = linux_map(pid, self.exe)
            status = Path(f"/proc/{pid}/status").read_text()
            rec["status"] = {k: v.strip() for k, v in (line.split(":", 1) for line in status.splitlines())
                             if k in ("RssAnon", "RssFile", "VmHWM", "VmRSS", "Threads", "VmPTE")}
        rec["kinds"] = totals
        rec["own_total_kb"] = sum(t["own"] for t in totals.values())
        if probe is not None:
            rec["probe"] = probe
        if self.raw_dir:
            (self.raw_dir / f"{self.build}-{self.a.scenario}-{pid}-{label}.map.txt").write_text(raw)
        rec["capture_ms"] = round((time.perf_counter() - t0) * 1e3)
        self.out.write(json.dumps(rec) + "\n")
        self.out.flush()
        own = {k: v["own"] for k, v in totals.items() if v["own"]}
        print(f"{self.build} {self.a.scenario} {label}: own {rec['mem'].get('own')} MB; by kind (KB) {own}", file=sys.stderr)
        return rec

    def _probe_lines(self) -> int:
        try:
            return len(Path(self.probe_out).read_text().splitlines())
        except FileNotFoundError:
            return 0


def extension_args(a, rec: Recorder, env_extra: dict) -> list[str]:
    # The extension's TypeScript, as jiti made it, from a cache that outlives the run's home: making it evaluates jiti's Babel,
    # which costs a start about 7 MB (once per change of the extension, in a user's home).
    env_extra.setdefault("JITI_FS_CACHE", os.path.join(harness.tempfile.gettempdir(), "pibolt-memprobe-jiti"))
    if a.probe:
        rec.probe_out = str(Path(a.out).resolve().with_suffix("")) + f"-probe-{os.getpid()}-{time.time_ns()}.jsonl"
        env_extra["PI_MEMPROBE_OUT"] = rec.probe_out
        if a.snapshot_dir:
            env_extra["PI_MEMPROBE_SNAPSHOT_DIR"] = a.snapshot_dir
        return ["-e", str(HERE / "memprobe.ts")]
    if a.control:
        return ["-e", str(HERE / "empty.ts")]
    return []


def wait_file(path: Path, deadline: float, proc=None) -> bool:
    while time.perf_counter() < deadline:
        if path.exists():
            return True
        time.sleep(0.01)
    return False


def run(a, build_argv: list[str], rec: Recorder) -> None:
    deadline = time.perf_counter() + a.timeout
    env_extra = dict(x.split("=", 1) for x in a.env)
    ext = extension_args(a, rec, env_extra)
    scenario = a.scenario
    script = {"long": "memory/fake_model_long.py", "longanswer": "fake_model_stress.py", "resume": "fake_model_stress.py",
              "headless": "memory/fake_model_hold.py", "codemode": "results/2026-12-10-1.4.1/drivers/fake_model_codemode.py"}.get(scenario, "fake_model.py")
    hold = Path(harness.tempfile.mkdtemp(prefix="pibolt-hold-")) / "hold"
    if scenario in ("headless", "codemode"):
        os.environ["HOLD_FILE"] = str(hold)
        os.environ["HOLD_SECONDS"] = str(a.hold)
    with fake_model(script=script) as port, pi_home(port) as home, workdir() as cwd:
        if scenario in ("resume", "long"):
            # No compaction: the fake models do not summarize, and the session is to grow as it is.
            models = json.loads((home / "models.json").read_text())
            for provider in models["providers"].values():
                for model in provider["models"]:
                    model["contextWindow"] = 100_000_000
            (home / "models.json").write_text(json.dumps(models))
        if a.settings:
            settings = json.loads((home / "settings.json").read_text())
            settings.update(json.loads(a.settings))
            (home / "settings.json").write_text(json.dumps(settings))
        env = pi_env(home, env_extra)
        if scenario == "headless":
            p = subprocess.Popen([*build_argv, *ext, "-p", PROMPT, *MODEL_ARGS, "--no-session"], env=env, cwd=cwd,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            if wait_file(hold, deadline):
                time.sleep(0.2)
                rec.capture(p.pid, "before-final-answer")
            out = p.stdout.read()
            p.wait()
            if b"Done: read all four files" not in out:
                print(f"headless: unexpected output {out[-300:]!r}", file=sys.stderr)
            return
        if scenario == "codemode":
            return codemode(a, build_argv, ext, env, cwd, rec, deadline)
        if scenario == "resume":
            import long_transcript

            settings = json.loads((home / "settings.json").read_text())
            settings["tuiMode"] = a.mode
            (home / "settings.json").write_text(json.dumps(settings))
            real = str(Path(cwd).resolve())
            for folder in {str(cwd), real}:
                safe = "--" + re.sub(r"[/\\:]", "-", re.sub(r"^[/\\]", "", folder)) + "--"
                long_transcript.write_session(home / "sessions" / safe / "2026-01-01T00-00-00-000Z_t.jsonl", real, a.entries)
            tty = Tty([*build_argv, *ext, *MODEL_ARGS, "-c"], env, cwd, cols=160, rows=48, stderr=a.stderr)
            if not tty.wait_for("fake-model", 0, deadline):
                sys.exit("resume: the TUI did not start")
            tty.settle(1.0, deadline)
            rec.capture(tty.pid, "resumed")
            if a.later:
                time.sleep(a.later)
                rec.capture(tty.pid, f"resumed+{a.later:g}s")
            tty.quit()
            return
        session = [] if scenario == "long" else ["--no-session"]
        tty = Tty([*build_argv, *ext, *session, *MODEL_ARGS], env, cwd, cols=160, rows=48, stderr=a.stderr)
        if not tty.wait_for("fake-model", 0, deadline):
            sys.exit(f"{scenario}: the TUI did not start")
        tty.settle(1.0 if scenario == "idle" else 0.3, deadline)
        if scenario == "idle":
            rec.capture(tty.pid, "ready")
            if a.later:
                time.sleep(a.later)
                rec.capture(tty.pid, f"ready+{a.later:g}s")
        elif scenario == "prompts5":
            for n in range(1, 6):
                start = len(tty.buf)
                tty.send(PROMPT.encode() + b"\r")
                if not tty.wait_for(done(n), start, deadline):
                    sys.exit(f"prompts5: no answer {n}")
                tty.settle(0.03, deadline)
            tty.settle(0.3, deadline)
            rec.capture(tty.pid, "after5")
            time.sleep(a.later or 12)
            rec.capture(tty.pid, f"after5+{a.later or 12:g}s")
        elif scenario == "longanswer":
            start = len(tty.buf)
            tty.send(f"SCENARIO md:{a.chars} CWD {cwd}".encode() + b"\r")
            # Mid-stream: when half the answer is on the screen (the fake model streams 24 characters per event, all at once
            # unless paced: --pace-ms on the command line of the model is not used here, so the TUI renders as fast as it can).
            half = time.perf_counter() + a.mid
            while time.perf_counter() < half:
                tty.pump(0.01)
            rec.capture(tty.pid, f"stream+{a.mid:g}s")
            if not tty.wait_for("Done: md, answer 1.", start, deadline):
                sys.exit("longanswer: no answer")
            tty.settle(0.5, deadline)
            rec.capture(tty.pid, "answered")
            time.sleep(a.later or 12)
            rec.capture(tty.pid, f"answered+{a.later or 12:g}s")
        elif scenario == "long":
            began = time.perf_counter()
            for n in range(1, a.prompts + 1):
                start = len(tty.buf)
                tty.send(f"SCENARIO long CWD {cwd}".encode() + b"\r")
                if not tty.wait_for(f"Done: long, answer {n}.", start, deadline):
                    sys.exit(f"long: no answer {n}")
                tty.settle(0.05, deadline)
                # (The screen's bytes are not needed: a long session writes many megabytes.)
                tty.buf = tty.buf[-65536:]
                if a.think:
                    time.sleep(a.think)
                if n % a.every == 0 or n == a.prompts:
                    # (The session file: about the size of the conversation each request sends.)
                    session_bytes = sum(f.stat().st_size for f in (home / "sessions").rglob("*.jsonl"))
                    rec.capture(tty.pid, f"prompt{n}", {"prompts": n, "elapsed_s": round(time.perf_counter() - began, 1),
                                                        "session_bytes": session_bytes})
            time.sleep(a.later or 12)
            rec.capture(tty.pid, f"prompt{a.prompts}+{a.later or 12:g}s", {"prompts": a.prompts})
        tty.quit()


def codemode(a, build_argv, ext, env, cwd, rec, deadline):
    """`pi -p --tools codemode` with N calls at once (the codemode driver's model reads N from the prompt)."""
    env = dict(env, PI_CODEMODE_MAX_WORKERS="51")
    prompt = f"CODEMODE {a.calls}"
    p = subprocess.Popen([*build_argv, *ext, "-p", prompt, *MODEL_ARGS, "--no-session", "--tools", "codemode"], env=env, cwd=cwd,
                         stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    peak = 0
    # Checkpoints while the scripts run: when the process has its most threads (every worker started).
    best = None
    threads_at = time.perf_counter()
    while p.poll() is None and time.perf_counter() < deadline:
        n = threads(p.pid)
        if n > peak:
            peak, threads_at = n, time.perf_counter()
        elif best is None and peak > 8 and time.perf_counter() - threads_at > 0.15:
            best = rec.capture(p.pid, f"workers{peak}", {"threads": peak})
        time.sleep(0.01)
    out = p.stdout.read()
    print(f"codemode: exit {p.wait()}, threads peak {peak}, tail {out[-200:]!r}", file=sys.stderr)


def threads(pid: int) -> int:
    try:
        if MACOS:
            out = subprocess.run(["ps", "-M", "-p", str(pid)], capture_output=True, text=True).stdout
            return max(0, len(out.splitlines()) - 1)
        return len(os.listdir(f"/proc/{pid}/task"))
    except OSError:
        return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", required=True, help="name=command")
    ap.add_argument("--scenario", required=True, choices=["idle", "prompts5", "headless", "longanswer", "resume", "long", "codemode"])
    ap.add_argument("--out", required=True, help="JSONL file to append to")
    ap.add_argument("--raw-dir", help="keep each checkpoint's raw smaps / vmmap here")
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--probe", action="store_true", help="load memprobe.ts and record the JavaScript heap at each checkpoint")
    ap.add_argument("--control", action="store_true", help="load empty.ts (the probe's control)")
    ap.add_argument("--snapshot", action="store_true", help="with --probe: a heap snapshot at each checkpoint")
    ap.add_argument("--snapshot-dir", help="where the probe writes heap snapshots")
    ap.add_argument("--snapshot-at", help="with --snapshot: only at these checkpoints (labels, separated by commas)")
    ap.add_argument("--gc-at-checkpoint", action="store_true", help="with --probe: also a full collection and its figures")
    ap.add_argument("--env", action="append", default=[], help="NAME=VALUE for Pi's environment (repeatable)")
    ap.add_argument("--settings", help="JSON merged into the home's settings.json")
    ap.add_argument("--later", type=float, default=0, help="seconds to the later checkpoint")
    ap.add_argument("--prompts", type=int, default=100)
    ap.add_argument("--every", type=int, default=20)
    ap.add_argument("--think", type=float, default=0, help="long: seconds between an answer and the next prompt")
    ap.add_argument("--chars", type=int, default=60000)
    ap.add_argument("--mid", type=float, default=1.0)
    ap.add_argument("--entries", type=int, default=2292)
    ap.add_argument("--mode", default="fullscreen")
    ap.add_argument("--calls", type=int, default=20)
    ap.add_argument("--hold", type=float, default=3)
    ap.add_argument("--timeout", type=float, default=3600)
    ap.add_argument("--stderr", help="the TUI's standard error goes to this file (for BUN_JSC_logGC=1)")
    a = ap.parse_args()
    (build,) = harness.parse_builds([a.build])
    exe = os.path.realpath(build.argv[0])
    d = os.path.dirname(exe)
    if MACOS and os.path.exists(os.path.join(d, "pi-bin")):
        exe = os.path.join(d, "pi-bin")
    elif os.path.basename(exe) == "pi-start":
        exe = os.path.join(d, "pi")
    # (A wrapper that sets options and starts the build has `pi` / `pi-bin` beside it as a symbolic link.)
    rec = Recorder(a, build.name, os.path.realpath(exe))
    for _ in range(a.runs):
        run(a, build.argv, rec)


if __name__ == "__main__":
    main()
