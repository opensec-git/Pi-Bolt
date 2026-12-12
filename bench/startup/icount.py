"""Median instructions (proc_pid_rusage ri_instructions at exit) of a command, N runs: icount.py N cmd args..."""
import os, sys, subprocess, statistics
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import harness
n = int(sys.argv[1]); cmd = sys.argv[2:]
xs = []
for _ in range(n):
    p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    harness.peak_footprint_mb(p.pid); os.wait4(p.pid, 0)
    xs.append(harness.last_exit_counters["instr_m"])
print(f"{statistics.median(xs):.2f} M (min {min(xs):.2f}, max {max(xs):.2f}, n={n})  {' '.join(cmd)[-80:]}")
