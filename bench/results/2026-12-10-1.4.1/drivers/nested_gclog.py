"""Diagnostic: nested_baseline.py's 8 Mi case once per build, with BUN_JSC_logGC=1 and each Pi process's stderr (the
engine's GC log) kept in a file of LOGDIR.

Usage: nested_gclog.py DRIVERS LOGDIR NAME=LAUNCHER [NAME=LAUNCHER...]
"""
import os, subprocess, sys, json, re
drivers = sys.argv[1]; logdir = sys.argv[2]
sys.path.insert(0, drivers)
import records
real = subprocess.Popen
state = {"n": 0}
def popen(argv, **kw):
    if "name" not in state:
        return real(argv, **kw)
    state["n"] += 1
    kw["stderr"] = open(os.path.join(logdir, f"gc-{state['name']}-{state['n']}.txt"), "wb")
    env = dict(kw.get("env") or os.environ); env["BUN_JSC_logGC"] = "1"; kw["env"] = env
    return real(argv, **kw)
records.subprocess.Popen = popen
sys.argv = [sys.argv[0]] + sys.argv[3:]
src = open(os.path.join(drivers, "nested_baseline.py")).read().split("parser = argparse")[0]
ns = {"__name__": "x", "__file__": os.path.join(drivers, "nested_baseline.py")}
exec(src, ns)
builds = records.b.parse_builds([a for a in sys.argv[1:]])
with records.b.fake_model() as port:
    record, expected, digest, size = ns["case"](8)
    for build in builds:
        state["name"] = build.name
        row = records.run_record(build, port, size, record, expected, digest, before_append=ns["before"])
        print(build.name, json.dumps({k: row[k] for k in ("before_private_mib", "private_mib", "cpu_ms")}))
