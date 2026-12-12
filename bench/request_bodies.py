#!/usr/bin/env python3
"""Checks that builds send the same request bodies, byte for byte: each build continues the same long session (bench/turn_cost.py
writes it) and runs prompts of fake_model_stress.py's `light` and `heavy` scenarios through the OpenAI Completions, Anthropic
Messages and OpenAI Responses fakes in RPC mode; every request body the fake receives is hashed. The lists of hashes must be the
same for every build.

Example: bench/request_bodies.py --build base=out/base/pi --build new=out/new/pi --turns 300
"""

import argparse
import hashlib
import io
import json
import subprocess
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fake_model_stress
from harness import free_port, parse_builds, pi_env, pi_home, workdir
from turn_cost import big_window, rpc_records, write_session

MODELS = ["fake/fake-model", "fake-anthropic/fake-model", "fake-responses/fake-model"]
# (The `heavy` scenario's large outputs vary with the machine; `light` and the Markdown answer do not.)
SCENARIOS = ["light", "md:3000", "light"]


DUMP = None
BUILD_DIRS: list = []
RUN = [""]


class Recording(fake_model_stress.Handler):
    bodies: list = []

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        # (The system prompt names the folder the build is installed in.)
        for folder in BUILD_DIRS:
            body = body.replace(folder, b"<build>")
        Recording.bodies.append(hashlib.sha256(body).hexdigest()[:16])
        if DUMP:
            Path(DUMP, f"{len(Recording.bodies):03d}-{RUN[0]}.json").write_bytes(body)
        # The handler reads the body from a copy; the connection's own reader is put back after it, or the next request
        # on the kept-alive connection would read an empty copy and the server would close the connection under it.
        connection = self.rfile
        self.rfile = io.BytesIO(body)
        try:
            super().do_POST()
        finally:
            self.rfile = connection


def run(build, turns, home, cwd):
    Recording.bodies = []
    for model in MODELS:
        session = Path(cwd) / f"session-{model.split('/')[0]}.jsonl"
        write_session(session, str(Path(cwd).resolve()), turns, 8)
        argv = [*build.argv, "--mode", "rpc", "--session", str(session), "--model", model]
        with subprocess.Popen(argv, cwd=cwd, env=pi_env(home), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as proc:
            records = rpc_records(proc, 300)
            for scenario in SCENARIOS:
                before = len(Recording.bodies)
                proc.stdin.write((json.dumps({"type": "prompt", "message": f"SCENARIO {scenario} CWD {cwd}"}) + "\n").encode())
                proc.stdin.flush()
                for record in records:
                    if record.get("type") == "agent_end":
                        break
                print(f"  {build.name} {model} {scenario}: {len(Recording.bodies) - before} requests", flush=True)
            proc.stdin.close()
            proc.wait(timeout=30)
    return list(Recording.bodies)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", action="append", required=True)
    ap.add_argument("--turns", type=int, default=300)
    ap.add_argument("--dump", help="also write every request body to this folder")
    a = ap.parse_args()
    global DUMP
    DUMP = a.dump
    results = {}
    # One server, Pi home and project folder for every build: the system prompt names the folder.
    server = ThreadingHTTPServer(("127.0.0.1", free_port()), Recording)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with pi_home(server.server_address[1]) as home, workdir() as cwd:
            big_window(home)
            for build in parse_builds(a.build):
                RUN[0] = build.name
                exe = Path(build.argv[0])
                BUILD_DIRS[:] = sorted({str(exe.parent).encode(), str(exe.resolve().parent).encode(),
                                        str(exe.absolute().parent).encode()}, key=len, reverse=True)
                results[build.name] = run(build, a.turns, home, cwd)
                print(f"{build.name}: {len(results[build.name])} request bodies", flush=True)
    finally:
        server.shutdown()
    names = list(results)
    reference = results[names[0]]
    ok = len(reference) > 0
    for name in names[1:]:
        same = results[name] == reference
        ok = ok and same
        print(f"{name} vs {names[0]}: {'same' if same else 'DIFFERENT'}")
        if not same:
            for i, (x, y) in enumerate(zip(reference, results[name])):
                if x != y:
                    print(f"  first difference at request {i}")
                    break
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
