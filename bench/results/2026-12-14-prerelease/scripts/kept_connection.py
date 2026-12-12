#!/usr/bin/env python3
"""`pi -p` (5 model turns) against fake_model_resets.py: each turn after the first is sent on a kept connection that the
server resets when the request arrives. Prints one JSON record per run: build, exit code, wall time, the model turns
answered, the resets met, and whether the answer came back.

Usage: kept_connection.py --build name=command [--build ...] [--rounds 6]"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

BENCH = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(BENCH))
from harness import MODEL_ARGS, free_port, parse_builds, pi_env, pi_home  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--build", action="append", required=True)
ap.add_argument("--rounds", type=int, default=6)
args = ap.parse_args()
builds = parse_builds(args.build)
for r in range(args.rounds):
    for build in (builds if r % 2 == 0 else list(reversed(builds))):
        name, command = build.name, build.argv
        with tempfile.TemporaryDirectory() as tmp:
            counts = Path(tmp) / "counts.json"
            port = free_port()
            server = subprocess.Popen([sys.executable, str(Path(__file__).with_name("fake_model_resets.py")), str(port), str(counts)])
            try:
                time.sleep(0.5)
                with pi_home(port) as home:
                    start = time.time()
                    p = subprocess.run([*command, *MODEL_ARGS, "-p", "read the four files"], cwd=BENCH, env=pi_env(home),
                                       capture_output=True, timeout=300)
                    wall = time.time() - start
            finally:
                server.terminate()
                server.wait()
            c = json.loads(counts.read_text()) if counts.exists() else {}
            out = p.stdout.decode("utf-8", "replace")
            print(json.dumps({"build": name, "exit": p.returncode, "wall_s": round(wall, 3), "answered": c.get("requests"),
                              "resets": c.get("resets"), "connections": c.get("connections"),
                              "done": "Done: read all four files" in out,
                              "tail": (out + p.stderr.decode("utf-8", "replace"))[-160:] if p.returncode else ""}), flush=True)
