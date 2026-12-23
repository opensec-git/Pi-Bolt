#!/usr/bin/env python3
"""The cost of one agent turn as a function of how long the session already is.

Pi continues a session of N model turns (written here: a user prompt, four turns that each stream ~120 words and read a
file, whose results are --tool-kb of the fixture text, and an answer; the conversation's size grows with N), then runs
--warmup + --prompts more prompts against bench/fake_model.py (each 5 model turns: 4 reads of the fixture files and an
answer). Reported per prompt of the measured ones: CPU ms, and on macOS instructions retired (millions); for the TUI also
the frames drawn and the bytes written; with --prof (a build made by bench/turn_prof_build.sh) the profile of the measured
prompts is written next to --out.

Modes: rpc (no rendering: request building, streaming, state, tools, session file), tui (regular renderer) and fullscreen.

Example:
  bench/turn_cost.py --build base=./out/base/pi --turns 10,100,300,1000 --mode rpc,tui --rounds 3 --out turn.jsonl
"""

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_model import FILES, WORDS
from harness import MACOS, MODEL_ARGS, PROMPT, WINDOWS, Tty, _rusage_macos, cpu_ms, done, fake_model, parse_builds, pi_env, pi_home, pinned, workdir

TURNS_PER_PROMPT = 5
FIXTURES = Path(__file__).resolve().parent / "fixtures"


def instructions(pid):
    ri = _rusage_macos(pid) if MACOS else None
    return ri[29] if ri else None


def write_session(path: Path, cwd: str, turns: int, tool_kb: int) -> int:
    """A session of `turns` model turns as fake_model.py makes them; returns the number of user prompts in it."""
    texts = [(FIXTURES / Path(f).name).read_text() for f in FILES]
    prose = " ".join(WORDS[i % len(WORDS)] for i in range(120)) + " "
    usage = {"input": 1000, "output": 150, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 1150,
             "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0}}
    ts = 1_700_000_000
    lines = [{"type": "session", "version": 3, "id": "7a3c0de0-0000-4000-8000-%012d" % turns,
              "timestamp": "2026-01-01T00:00:00.000Z", "cwd": cwd}]
    parent = None

    def add(entry):
        nonlocal parent, ts
        ts += 1
        entry.update(id=f"{len(lines):08x}", parentId=parent, timestamp=time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(ts)))
        parent = entry["id"]
        lines.append(entry)

    def assistant(content, stop):
        return {"role": "assistant", "content": content, "api": "openai-completions", "provider": "fake", "model": "fake-model",
                "usage": usage, "stopReason": stop, "timestamp": ts * 1000}

    add({"type": "model_change", "provider": "fake", "modelId": "fake-model"})
    prompts = 0
    done_turns = 0
    while done_turns < turns:
        prompts += 1
        add({"type": "message", "message": {"role": "user", "content": [{"type": "text", "text": PROMPT}], "timestamp": ts * 1000}})
        for k in range(TURNS_PER_PROMPT):
            if done_turns == turns:
                break
            done_turns += 1
            if k < TURNS_PER_PROMPT - 1:
                call = f"call_p{prompts}_{k}"
                add({"type": "message", "message": assistant([
                    {"type": "text", "text": prose},
                    {"type": "toolCall", "id": call, "name": "read", "arguments": {"path": FILES[k]}}], "toolUse")})
                text = texts[k]
                start = (prompts * 997) % max(1, len(text) - tool_kb * 1024)
                add({"type": "message", "message": {"role": "toolResult", "toolCallId": call, "toolName": "read",
                                                     "content": [{"type": "text", "text": text[start:start + tool_kb * 1024]}],
                                                     "isError": False, "timestamp": ts * 1000}})
            else:
                add({"type": "message", "message": assistant([
                    {"type": "text", "text": prose + f"\n\nDone: read all four files (prompt {prompts})."}], "stop")})
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(line) + "\n" for line in lines))
    return prompts


def big_window(home: Path):
    """A context window the history fits in: compaction never runs (its checks still do)."""
    models = json.loads((home / "models.json").read_text())
    for provider in models["providers"].values():
        for model in provider["models"]:
            model["contextWindow"] = 100_000_000
    (home / "models.json").write_text(json.dumps(models))


def rpc_records(proc, timeout):
    pending = b""
    import select
    while select.select([proc.stdout], [], [], timeout)[0]:
        block = os.read(proc.stdout.fileno(), 1 << 16)
        if not block:
            break
        lines = (pending + block).split(b"\n")
        pending = lines.pop()
        for line in lines:
            if line.strip():
                yield json.loads(line)
    raise RuntimeError("RPC stream ended or timed out")


def system_ms(pid):
    """System (kernel) CPU time so far, ms (Linux: in clock ticks of 10 ms)."""
    if WINDOWS:
        return None
    if not MACOS:
        with open(f"/proc/{pid}/stat") as f:
            fields = f.read().rsplit(")", 1)[1].split()
        return int(fields[12]) * 1000 / os.sysconf("SC_CLK_TCK")
    import harness
    ri = _rusage_macos(pid)
    return ri[1] * harness._ticks_ns / 1e6 if ri else None


def thread_ms(pid):
    """Linux: CPU time (user + system, ms) of each live thread, by thread name; {} elsewhere."""
    if MACOS or WINDOWS:
        return {}
    out = {}
    tick = 1000 / os.sysconf("SC_CLK_TCK")
    try:
        tids = os.listdir(f"/proc/{pid}/task")
    except OSError:
        return {}
    for tid in tids:
        try:
            with open(f"/proc/{pid}/task/{tid}/stat") as f:
                head, rest = f.read().rsplit(")", 1)
        except OSError:
            continue
        name = re.sub(r"\d+$", "#", head.split("(", 1)[1]) if tid != str(pid) else "main"
        fields = rest.split()
        out[name] = out.get(name, 0) + (int(fields[11]) + int(fields[12])) * tick
    return out


class Meter:
    def __init__(self, pid):
        self.pid = pid
        self.threads = thread_ms(pid)
        self.cpu, self.instr, self.wall, self.sys = cpu_ms(pid), instructions(pid), time.perf_counter(), system_ms(pid)

    def since(self):
        now = instructions(self.pid)
        row = {"cpu_ms": cpu_ms(self.pid) - self.cpu, "wall_ms": (time.perf_counter() - self.wall) * 1000}
        if now is not None and self.instr is not None:
            row["minstr"] = (now - self.instr) / 1e6
        if self.sys is not None:
            row["sys_ms"] = system_ms(self.pid) - self.sys
        if self.threads:
            now_threads = thread_ms(self.pid)
            row["threads"] = {k: v - self.threads.get(k, 0) for k, v in now_threads.items() if v - self.threads.get(k, 0) > 0}
        return row


SAMPLE = {}
QUIT = {}
EXTRA_ENV = {}
STDERR_RUN = [0]


def prompt_text(a, cwd):
    """The prompt: the fixture reads of fake_model.py, or a fake_model_stress.py scenario (--scenario)."""
    return f"SCENARIO {a.scenario} CWD {cwd}" if a.scenario else PROMPT


def done_text(a, prompt):
    return f"Done: md, answer {prompt}." if a.scenario else done(prompt)


def signal_prof(pid, prof):
    if SAMPLE.get("seconds") and not SAMPLE.get("proc"):
        # macOS `sample` of every thread for a fixed time from the first measured prompt on.
        SAMPLE["proc"] = subprocess.Popen(["sample", str(pid), str(SAMPLE["seconds"]), "-mayDie", "-file", SAMPLE["file"]],
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        with open(SAMPLE["file"].replace(".sample.txt", ".vmmap.txt"), "w") as f:
            subprocess.run(["vmmap", str(pid)], stdout=f, stderr=subprocess.DEVNULL)
    if prof:
        os.kill(pid, signal.SIGUSR2)
        time.sleep(0.3)  # (the hook writes its file from the signal handler; give it the event loop)


# --extension KIND: an extension loaded with -e. Undeclared, any extension turns the request cache off; one with a `context`
# handler also has the conversation copied for every request. `-declared` ones declare messages read-only
# (docs/extensions.md#read-only-messages): the cache stays on and the handler gets the messages without a copy.
DECLARE = "pi.registerCapabilities({ messagesReadOnly: true });"
READ_CONTEXT = 'pi.on("context", (event) => { void event.messages.length; });'
EXTENSIONS = {
    "empty": "export default function () {}\n",
    "empty-declared": f"export default function (pi) {{ {DECLARE} }}\n",
    "context": f"export default function (pi) {{ {READ_CONTEXT} }}\n",
    "context-declared": f"export default function (pi) {{ {DECLARE} {READ_CONTEXT} }}\n",
}


def extension_args(a, cwd):
    """--extension: the extension of that kind (EXTENSIONS), as `-e FILE`."""
    if not a.extension:
        return []
    path = Path(cwd) / f"{a.extension}-extension.ts"
    path.write_text(EXTENSIONS[a.extension])
    return ["-e", str(path)]


def run_rpc(build, session, prior_prompts, home, cwd, a, prof_out):
    env = pi_env(home, {**EXTRA_ENV, **({"PI_PROF_OUT": prof_out} if prof_out else {})})
    argv = pinned([*build.argv, "--mode", "rpc", "--session", str(session), *extension_args(a, cwd), *MODEL_ARGS], a.cpus)
    with subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as proc:
        records = rpc_records(proc, 600)
        try:
            proc.stdin.write(b'{"id":"ready","type":"get_state"}\n')
            proc.stdin.flush()
            next(r for r in records if r.get("id") == "ready")
            rows = []
            meter = None
            for i in range(a.warmup + a.prompts):
                if i == a.warmup:
                    signal_prof(proc.pid, prof_out)
                start = Meter(proc.pid)
                proc.stdin.write((json.dumps({"type": "prompt", "message": prompt_text(a, cwd)}) + "\n").encode())
                proc.stdin.flush()
                want = done_text(a, prior_prompts + i + 1)
                matched = False
                for record in records:
                    if record.get("type") == "message_end" and record["message"]["role"] == "assistant":
                        text = "".join(p.get("text", "") for p in record["message"]["content"] if isinstance(p, dict))
                        matched = matched or want in text
                    if record.get("type") == "agent_end":
                        break
                if not matched:
                    raise RuntimeError(f"{build.name}: no answer to prompt {i}")
                if i >= a.warmup:
                    rows.append(start.since())
            signal_prof(proc.pid, prof_out)
            return rows
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def run_tui(build, session, prior_prompts, home, cwd, a, mode, prof_out):
    settings = json.loads((home / "settings.json").read_text())
    settings["tuiMode"] = "fullscreen" if mode == "fullscreen" else "regular"
    (home / "settings.json").write_text(json.dumps(settings))
    env = pi_env(home, {**EXTRA_ENV, **({"PI_PROF_OUT": prof_out} if prof_out else {})})
    stderr = f"{a.stderr}.{build.name}.{mode}.{STDERR_RUN[0]}" if a.stderr else None
    STDERR_RUN[0] += 1
    tty = Tty(pinned([*build.argv, "--session", str(session), *extension_args(a, cwd), *MODEL_ARGS], a.cpus), env, cwd,
              cols=a.cols, rows=a.rows,
              stderr=stderr)
    deadline = time.perf_counter() + 1800
    try:
        if not tty.wait_for("fake-model", 0, deadline):
            raise RuntimeError(f"{build.name}: the TUI did not start")
        tty.settle(1.0, deadline)
        rows = []
        for i in range(a.warmup + a.prompts):
            if i == a.warmup:
                signal_prof(tty.pid, prof_out)
                tty.settle(0.2, deadline)
            # (Only the tail of the output is kept: a long transcript drawn again is megabytes.)
            tty.buf = tty.buf[-8192:]
            start_len = len(tty.buf)
            meter = Meter(tty.pid)
            tty.send(prompt_text(a, cwd).encode() + b"\r")
            frames = written = 0
            want = done_text(a, prior_prompts + i + 1).encode()
            while True:
                if not tty.wait_for(want.decode(), start_len, deadline):
                    raise RuntimeError(f"{build.name}: no answer to prompt {i} ({mode})")
                break
            tty.settle(0.05, deadline)
            row = meter.since()
            frames = tty.buf.count(b"\x1b[?2026h", start_len)
            written = len(tty.buf) - start_len
            if i >= a.warmup:
                rows.append({**row, "frames": frames, "kb_written": written / 1024})
        signal_prof(tty.pid, prof_out)
        # /quit: what the exit costs (in fullscreen mode the transcript is written out again).
        tty.settle(0.5, deadline)
        cpu_before, instr_before, started = cpu_ms(tty.pid), instructions(tty.pid), time.perf_counter()
        tty.buf = b""
        status, ru = tty.quit(timeout=120, keep_tail=4096)
        quit_row = {"quit_wall_ms": (time.perf_counter() - started) * 1000, "quit_status": status,
                    "quit_cpu_ms": (ru.ru_utime + ru.ru_stime) * 1000 - cpu_before}
        if instr_before is not None and getattr(tty, "exit_counters", None):
            quit_row["quit_minstr"] = tty.exit_counters["instr_m"] - instr_before / 1e6
        QUIT.clear()
        QUIT.update(quit_row)
        return rows
    finally:
        if not tty.eof:
            tty.buf = b""
            tty.quit(timeout=60, keep_tail=4096)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", action="append", required=True, help="name=command (repeatable)")
    ap.add_argument("--turns", default="10,100,300,1000", help="model turns already in the session (comma-separated)")
    ap.add_argument("--mode", default="rpc,tui", help="rpc, tui, fullscreen (comma-separated)")
    ap.add_argument("--tool-kb", type=int, default=8, help="size of each read result already in the session")
    ap.add_argument("--warmup", type=int, default=2)
    ap.add_argument("--prompts", type=int, default=4)
    ap.add_argument("--rounds", type=int, default=1)
    ap.add_argument("--pace-ms", type=float, default=0, help="the fake model streams one event every N ms (default: all at once)")
    ap.add_argument("--cpus")
    ap.add_argument("--cols", type=int, default=120)
    ap.add_argument("--rows", type=int, default=40)
    ap.add_argument("--prof", help="write the profile of the measured prompts to PREFIX.<build>.<mode>.<turns>.<round>")
    ap.add_argument("--out", help="append rows to this JSONL file")
    ap.add_argument("--sample", type=float, help="macOS: `sample` the process for this many seconds from the first measured prompt")
    ap.add_argument("--scenario", help="a fake_model_stress.py scenario per prompt instead of the reads (md:SIZE: one Markdown answer)")
    ap.add_argument("--stderr", help="TUI modes: Pi's standard error to PREFIX.<build>.<mode>.<n> (e.g. with --env BUN_JSC_logGC=1)")
    ap.add_argument("--extension", nargs="?", const="empty", choices=sorted(EXTENSIONS),
                    help="load an extension (-e): empty (registers nothing, the default), context (a context handler that reads "
                         "the messages), and the same declaring messages read-only (empty-declared, context-declared)")
    ap.add_argument("--env", action="append", default=[], help="NAME=VALUE for Pi's environment (repeatable)")
    a = ap.parse_args()
    EXTRA_ENV.update(e.split("=", 1) for e in a.env)
    builds = parse_builds(a.build)
    for rnd in range(a.rounds):
        for turns in [int(t) for t in a.turns.split(",")]:
            for mode in a.mode.split(","):
                for build in (builds if rnd % 2 == 0 else builds[::-1]):
                    with fake_model(pace_ms=a.pace_ms, script="fake_model_stress.py" if a.scenario else "fake_model.py") as port, pi_home(port) as home, workdir() as cwd:
                        big_window(home)
                        session = Path(cwd) / "session.jsonl"
                        prior = write_session(session, str(Path(cwd).resolve()), turns, a.tool_kb)
                        size_mb = session.stat().st_size / 1e6
                        prof = f"{a.prof}.{build.name}.{mode}.{turns}.{rnd}" if a.prof else None
                        SAMPLE.clear()
                        if a.sample:
                            SAMPLE.update(seconds=a.sample, file=f"{a.out or 'turn'}.{build.name}.{mode}.{turns}.{rnd}.sample.txt")
                        if mode == "rpc":
                            rows = run_rpc(build, session, prior, home, cwd, a, prof)
                        else:
                            rows = run_tui(build, session, prior, home, cwd, a, mode, prof)
                    if SAMPLE.get("proc"):
                        SAMPLE["proc"].wait()
                    per = 1 if a.scenario else TURNS_PER_PROMPT
                    med = lambda k: sorted(r[k] for r in rows)[len(rows) // 2] if rows and k in rows[0] else None  # noqa: E731
                    out = {"build": build.name, "mode": mode, "turns": turns, "session_mb": round(size_mb, 2),
                           "tool_kb": a.tool_kb, "round": rnd, "scenario": a.scenario, "extension": a.extension, "prompts": rows,
                           "cpu_ms_per_turn": round(med("cpu_ms") / per, 2),
                           "minstr_per_turn": round(med("minstr") / per, 2) if med("minstr") is not None else None,
                           "sys_ms_per_turn": round(sum(r["sys_ms"] for r in rows) / len(rows) / per, 2) if rows and "sys_ms" in rows[0] else None}
                    if rows and "threads" in rows[0]:
                        names = sorted({k for r in rows for k in r.get("threads", {})})
                        out["thread_ms_per_turn"] = {k: round(sum(r["threads"].get(k, 0) for r in rows) / len(rows) / per, 2)
                                                     for k in names}
                    if mode != "rpc":
                        out["frames_per_prompt"] = med("frames")
                        out.update({k: round(v, 1) if isinstance(v, float) else v for k, v in QUIT.items()})
                    print(f"{build.name:8s} {mode:10s} {turns:5d} turns {size_mb:6.1f} MB: cpu {out['cpu_ms_per_turn']:7.2f} ms/turn"
                          + (f"  {out['minstr_per_turn']:8.2f} M instr/turn" if out["minstr_per_turn"] is not None else "")
                          + (f"  sys {out['sys_ms_per_turn']:6.2f} ms/turn" if out["sys_ms_per_turn"] is not None else "")
                          + (f"  frames {out['frames_per_prompt']}  quit {out.get('quit_cpu_ms')} ms cpu" if mode != "rpc" else "")
                          + ("  threads " + " ".join(f"{k}={v}" for k, v in out.get("thread_ms_per_turn", {}).items()) if out.get("thread_ms_per_turn") else ""), flush=True)
                    if a.out:
                        with open(a.out, "a") as f:
                            f.write(json.dumps(out) + "\n")


if __name__ == "__main__":
    main()
