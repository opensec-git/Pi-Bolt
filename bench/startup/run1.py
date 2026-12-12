"""Runs a Pi build N times in one scenario with extra environment; prints instructions per run and the last run's stderr tail.
run1.py BUILD [--n N] [--home blank|realistic] [--ext d1,d2] [--env K=V ...] [--args ...] [--warm W] [--show]"""
import argparse, json, os, subprocess, sys, statistics
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import harness
from harness import MODEL_ARGS, PROMPT, DONE, fake_model, pi_env, pi_home, realistic_home, workdir
ap = argparse.ArgumentParser()
ap.add_argument("build"); ap.add_argument("--n", type=int, default=5); ap.add_argument("--warm", type=int, default=1)
ap.add_argument("--home", default="blank"); ap.add_argument("--ext", default="")
ap.add_argument("--env", action="append", default=[]); ap.add_argument("--version", action="store_true")
ap.add_argument("--show", action="store_true")
a = ap.parse_args()
with fake_model() as port, pi_home(port) as home, workdir() as cwd:
    if a.home == "realistic": realistic_home(home, cwd)
    if a.ext:
        s = home / "settings.json"; s.write_text(json.dumps({**json.loads(s.read_text()), "packages": a.ext.split(",")}))
    env = pi_env(home, dict(e.split("=", 1) for e in a.env))
    args = ["--version"] if a.version else ["-p", "--no-session", *MODEL_ARGS, PROMPT]
    xs = []
    for i in range(a.warm + a.n):
        p = subprocess.Popen([a.build, *args], env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, err = p.communicate() if False else (p.stdout.read(), p.stderr.read())
        harness.peak_footprint_mb(p.pid); _, st, ru = os.wait4(p.pid, 0)
        ok = (DONE.encode() in out) or a.version
        if i >= a.warm: xs.append(harness.last_exit_counters["instr_m"])
        if not ok: print("FAILED", out[-500:], err[-1500:]); break
    print(f"instr M: median {statistics.median(xs):.1f}  runs {xs}")
    if a.show: sys.stdout.write(err.decode(errors="replace")[-4000:])
