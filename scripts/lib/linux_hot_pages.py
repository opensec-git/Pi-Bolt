"""Generate C file ranges for a Linux Pi executable at its first visible prompt."""
import os
from pathlib import Path
import struct
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
from harness import MODEL_ARGS, PROMPT, Tty, done, fake_model, pi_env, pi_home, workdir


def resident_offsets(pid, binary):
    page = os.sysconf("SC_PAGESIZE")
    result = set()
    with open(f"/proc/{pid}/pagemap", "rb") as table:
        for line in Path(f"/proc/{pid}/maps").read_text().splitlines():
            parts = line.split(maxsplit=5)
            if len(parts) < 6 or parts[5] != str(binary):
                continue
            low, high = (int(end, 16) for end in parts[0].split("-"))
            offset = int(parts[2], 16)
            table.seek(low // page * 8)
            entries = table.read((high - low) // page * 8)
            for index, (flags,) in enumerate(struct.iter_unpack("=Q", entries)):
                if flags >> 63:
                    result.add(offset + index * page)
    if not result:
        raise RuntimeError("no resident pages found for the executable")
    return result


def merge_ranges(offsets, page):
    ranges = []
    for offset in sorted(offsets):
        if ranges and offset - sum(ranges[-1]) <= 262144:
            ranges[-1][1] = offset + page - ranges[-1][0]
        else:
            ranges.append([offset, page])
    return ranges


def startup_ranges(binary):
    page = os.sysconf("SC_PAGESIZE")
    with tempfile.TemporaryDirectory() as build_home:
        os.environ.clear()
        os.environ.update(HOME=build_home, PATH="/usr/bin:/bin", LC_ALL="C")
        with fake_model() as port:
            tui_offsets = train_tui(binary, port)
            headless_offsets = train_headless(binary, port)
    return len(tui_offsets) * page, merge_ranges(tui_offsets, page), merge_ranges(headless_offsets, page)


def train_headless(binary, port):
    import subprocess
    offsets = set()
    for _ in range(2):
        with tempfile.TemporaryDirectory() as user, pi_home(port) as agent, workdir() as cwd:
            # Start an RPC process so it stays alive just long enough to sample /proc/<pid>/pagemap after one turn.
            p = subprocess.Popen(
                [str(binary), "--mode", "rpc", "--no-session", *MODEL_ARGS],
                cwd=cwd,
                env=pi_env(agent, {"HOME": user}),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            try:
                req = ('{"id":"h1","type":"prompt","message":"' + PROMPT + '"}\n').encode()
                p.stdin.write(req)
                p.stdin.flush()
                deadline = time.perf_counter() + 30
                while time.perf_counter() < deadline:
                    line = p.stdout.readline()
                    if not line:
                        break
                    if b'"type":"agent_end"' in line:
                        offsets.update(resident_offsets(p.pid, binary))
                        break
            finally:
                p.stdin.close()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait()
    return offsets


def train_tui(binary, port):
    offsets = set()
    for _ in range(3):
        with tempfile.TemporaryDirectory() as user, pi_home(port) as agent, workdir() as cwd:
            tty = Tty([str(binary), "--no-session", *MODEL_ARGS], pi_env(agent, {"HOME": user}), cwd)
            try:
                if not tty.wait_for("fake-model", 0, time.perf_counter() + 30):
                    raise RuntimeError("no model visible at startup")
                offsets.update(resident_offsets(tty.pid, binary))
                start = len(tty.buf)
                tty.send(PROMPT.encode() + b"\r")
                if not tty.wait_for(done(1), start, time.perf_counter() + 30):
                    raise RuntimeError("first tool-using answer did not finish")
            finally:
                status, _ = tty.quit()
            if status:
                raise RuntimeError(f"client exited with {status}")
    return offsets


if __name__ == "__main__":
    binary = Path(sys.argv[1]).resolve()
    _, tui_runs, headless_runs = startup_ranges(binary)
    print(f"static const off_t trained_size = {binary.stat().st_size};")
    print("static const off_t ranges[][2] = {")
    for offset, length in tui_runs:
        print(f"    {{{offset}, {length}}},")
    print("};")
    print("static const off_t headless_ranges[][2] = {")
    for offset, length in (headless_runs or tui_runs):
        print(f"    {{{offset}, {length}}},")
    print("};")
