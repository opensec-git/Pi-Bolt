# Memory accounting tools

Where a Pi-Bolt process's memory is, scenario by scenario, and what changes it. Every run uses its own fake model server and a
throwaway Pi home, as the other tools in `bench/` do.

| Tool | What it does |
|---|---|
| `account.py` | One build, one scenario (`idle`, `prompts5`, `headless`, `longanswer`, `resume`, `long`, `codemode`); at each checkpoint the process's own memory split by kind (static heap pages written, code image, realm blocks, Structures, mimalloc's arenas, stacks, system malloc, the executable, libraries), from `/proc/PID/smaps` (Linux) or `footprint -v` (macOS). `--probe` loads `memprobe.ts`, which adds the JavaScript heap's figures (`bun:jsc` heapStats, `process.memoryUsage()`, and with `--gc-at-checkpoint` the same after a full collection) and with `--snapshot` a heap snapshot. `--env BUN_JSC_logGC=1 --stderr FILE` keeps the engine's GC log. |
| `compare.sh` | `account.py` for several builds, interleaved, the order reversed every other round. |
| `mkopt.sh` | A launcher that starts a build with environment variables set (engine options), with the build's executable beside it. |
| `summarize.py` | Medians of `account.py`'s JSONL per checkpoint and build, the change from the first build, a Mann-Whitney U test. |
| `gclog.py` | Collections by kind, pauses, cycle times and heap sizes from `BUN_JSC_logGC=1` output. |
| `heap_summary.py` | A V8-format heap snapshot (`Bun.generateHeapSnapshot("v8")`): bytes by kind, strings held twice, retained sizes (dominator tree), and the difference of two snapshots. |
| `memprobe.ts`, `empty.ts` | The probe extension and its control (an extension that does nothing). |
| `fake_model_long.py` | A long session: each prompt is four tool calls with large outputs (`seq 1 60000`, a 250 KB file read, a grep, a short command) and a 4 KB Markdown answer. |
| `fake_model_hold.py` | `fake_model.py` that holds its answer to the Nth request, so that a `pi -p` can be measured before it exits. |

Examples:

```sh
bench/memory/account.py --build 141=out/pi-bolt/pi --scenario long --prompts 100 --every 20 --out long.jsonl
bench/memory/compare.sh out.jsonl 6 base=out/base/pi fix=out/fix/pi -- --scenario long --prompts 100 --every 20
bench/memory/summarize.py out.jsonl --kinds
bench/memory/account.py --build fix=out/fix/pi --scenario long --probe --gc-at-checkpoint --snapshot \
    --snapshot-at prompt100 --snapshot-dir /tmp/snap --out probe.jsonl
bench/memory/heap_summary.py /tmp/snap/heap-*.heapsnapshot
```

Notes:

- The probe extension is loaded through jiti like any extension: its first load in a home transforms it with jiti's Babel, which
  costs that process about 7 MB. `account.py` keeps jiti's cache outside the run's home (`JITI_FS_CACHE`), so only the first
  probe run of a machine pays it; an extension that is already transformed costs about 1.7 MB (`--control` loads `empty.ts`).
- Bun's heap snapshot leaves out the static heap's cells and their edges; `heap_summary.py` hangs what has no incoming edge off the
  root, so retained sizes are per subgraph. Strings longer than 1,024 characters are cut in the snapshot (sizes are not).
- macOS `own` is the physical footprint (dirty + compressed); pages mimalloc gave back as reusable are not counted. Linux `own` is
  Private_Dirty.
