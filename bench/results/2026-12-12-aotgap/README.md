# The gap between AOT code and a warmed-up JIT (round 3, `aotgap`)

Linux x64 (EPYC 9355P, shared host), fake models only. Tools: `bench/aotgap/` (each says in its header what it does).

- `profiles/`: `run-prof.sh`-style runs of eight workloads with `prof-hook.js` (1 ms samples), each workload once with the build
  compiled ahead of time (`*-aot`) and once with the same executable from a JIT-on build run from its bytecode (`BUN_AOT=0`,
  `*-jit`), on the round's final runtime. `warmup/`: replay.py's unreported first run, left out. `ranked.md`:
  `prof_rank.py profiles answer60k:1 resumequit:1 session101:1 grep:3 restored:1 bigtree:4 codemode:4 editor:1 --stubs
  BUILDLOG --symbols bun-profile --top 45` (BUILDLOG: a build with `BUN_JSC_verboseAOTCompilation=1`).
- `main-thread-cpu/`: the same builds with `AOTGAP_CPU_DIR` (no sampling): the main thread's CPU per process, three rounds.
- `linux/`: `measure.sh` (2026-12-10-1.4.1) of Pi on the `perf/round-142` engine (`c3bbcb50f6eeec76`, engine-c3bb) against the
  same Pi on this round's engine (engine-aotgap), steps startup modes session restored grep bigtree codemode standard;
  `summarize.py --linux linux` gives the tables.
