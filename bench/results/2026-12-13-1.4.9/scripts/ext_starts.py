#!/usr/bin/env python3
"""ext_starts.py --build NAME=CMD ... [--runs N] [--starts N] [--debug]: `pi -p` (5 model turns) in a new realistic home with the
extensions in EXT (unpacked packages, separated by commas), started N times in a row in that home (default 3): the first start
finds no cache of the extensions' code, Pi-Bolt 1.4.9 notes the files then, makes their bytecode at the end of the second and
takes it from the third on. Builds interleaved, order reversed every other run. DRIVERS: the folder of benchmark.py and
harness.py (../../2026-12-10-1.4.1/drivers). Prints JSON lines: what benchmark.py's headless row gives (cpu_ms, wall_ms, peak
memory; on macOS instructions), plus build, mode (start1, start2, ...) and run.

The engine round's micro/ext_cold.py (results/engine2.md), with the number of starts as an option."""
import argparse, json, os, shutil, sys, time
from pathlib import Path
D = Path(os.environ["DRIVERS"])
sys.path.insert(0, str(D))
import harness
from benchmark import headless, parse_builds

ap = argparse.ArgumentParser()
ap.add_argument("--build", action="append", required=True)
ap.add_argument("--runs", type=int, default=6)
ap.add_argument("--starts", type=int, default=3)
ap.add_argument("--debug", action="store_true")
a = ap.parse_args()
builds = parse_builds(a.build)
ext = [os.path.abspath(d) for d in os.environ["EXT"].split(",")]
with harness.fake_model() as port, harness.workdir() as cwd:
    for i in range(a.runs):
        order = builds if i % 2 == 0 else builds[::-1]
        for b in order:
            with harness.pi_home(port) as home:
                harness.realistic_home(home, cwd)
                s = home / "settings.json"
                s.write_text(json.dumps({**json.loads(s.read_text()), "packages": ext}))
                env = harness.pi_env(home)
                if a.debug:
                    env["NODE_DEBUG_NATIVE"] = "COMPILE_CACHE"
                # First start in this home: jiti's cache and the bytecode cache are both empty.
                for mode in [f"start{k}" for k in range(1, a.starts + 1)]:
                    r = headless(b, env, cwd, None)
                    r.update(build=b.name, mode=mode, run=i)
                    print(json.dumps(r), flush=True)
                if a.debug:
                    os.system(f"find {home} -path '*cache/bytecode*' | head -5; du -sh {home}/cache 2>/dev/null")
