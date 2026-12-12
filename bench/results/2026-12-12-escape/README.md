# What Pi allocates, what the escape analysis finds, and what the collector costs (Linux x64, 2026-12-11)

Measurements for the question whether an ahead-of-time tier that keeps allocations off the heap ("escape analysis, stack
allocation") is worth building for Pi-Bolt. Host: the shared AMD EPYC 9355P (Linux 7.0), Pi 1.9.0 as in Pi-Bolt 1.4.1
(`642f5d914`), JIT off. All model traffic goes to the bench's fake models on 127.0.0.1.

Builds:

- `rel141`: the released `pi-bolt-linux-x64.tar.xz` of bolt-v1.4.1 (SHA-256 as in its `SHA256SUMS`).
- `rt-noop`: the 1.4.1 engine (patches at `642f5d914`) rebuilt here with `scripts/build-runtime.sh -j24`.
- `rt-count*`: the same plus the commit "AOT: report each allocation the compiler compiles, whether it escapes and why, and
  count them" (now the last commit of `patches/webkit.patch`). Pi built on it with `BUN_JSC_aotEscapeReportPath` and
  `BUN_JSC_aotCountAllocations=1` reports and counts its allocations (docs/BUILDING.md, "What the compiler allocates").

## Scripts

| File | What it does |
|---|---|
| `gc_wrap.sh DIR LAUNCHER [NAME=VALUE...]` | Makes a launcher that runs a build with `BUN_JSC_logGC=1`, each process's engine log (and allocation counts) in a file of `$GCLOG_DIR`. |
| `gc_workloads.sh NAME=LAUNCHER OUT [WORKLOAD...]` | Runs the workloads once each with such a launcher: `headless` (`pi -p`, 5 model turns, 3 runs), `interactive` (TUI, 5 prompts, 3 runs), `long60k` (a 60,000-character answer streamed), `resume2292` (resume of a 2,292-entry session, fullscreen), `codemode` (4 and 20 codemode calls at once), `replay101` (101 tool prompts over HTTPS, 505 requests), `restored6000` (60 prompts after 6,000 restored messages). The drivers are those of `../2026-12-10-1.4.1/drivers`. |
| `gc_parse.py OUT` | Collections, pauses, cycles, heap sizes and an estimate of eden survival per workload, from the logs. |
| `../../alloc_report.py SITES.tsv OUT` | Joins the compiler's report with the counts: shares by class, kind and reason, and the busiest sites. |

## 1. What the collector costs today (released 1.4.1)

`gc_workloads.sh r141=<gc_wrap of rel141> gc/r141`, then `gc_parse.py gc/r141` (`data/gc-r141.md`):

| Workload | CPU of the run (driver) | Eden / full collections | Pauses, sum | Cycles, sum | Heap after a collection, max | Eden survival (est.) |
|---|---:|---:|---:|---:|---:|---:|
| `pi -p`, 5 turns (3 runs) | 28 ms each | 0 / 0 | 0 | 0 | - | - |
| TUI, 5 prompts (3 runs) | 89 ms each | 9 / 0 | 6.0 ms | 13.9 ms | 5.8 MB | 15% |
| 60,000-character answer | 1,210 ms | 59 / 1 | 63 ms (5.2%) | 82 ms | 12.3 MB | 3% |
| resume 2,292 entries | 65 ms to settle | 9 / 1 | 12 ms | 626 ms (a concurrent cycle over idle time) | 49.9 MB | 19% |
| 101 prompts over HTTPS (2 processes) | about 2.9 s each | 265 / 25 | 260 ms (4.5%) | 910 ms | 338 MB (heap accounting; private memory 60 MiB) | - |
| 6,000 restored, 60 prompts | about 0.3 s | 12 / 1 | 7.5 ms | 21.6 ms | 25.2 MB | 10% |
| codemode 4 + 20 calls (workers) | 169 s | 15 / 48 | 32 ms | 36 ms | 4.0 MB | - |

The heap's own figure for the 101-prompt session counts the extra memory of strings and buffers (5.7 GB went over the
connection), so its survival estimate means nothing and is left out.

What the collector costs in CPU, measured: the 101-prompt session with the collector held off (minimum heap 8 GB:
`BUN_JSC_largeHeapSize=BUN_JSC_mediumHeapSize=BUN_JSC_smallHeapSize=8000000000`; no full collection, 214 eden collections
that Bun's own timer still asks for) against as released, 6 runs each interleaved (`replay.py --tls --rotate-order --rounds 6
--turns 101`, `data/gc-cost-replay.jsonl`): CPU per prompt 22.05 -> 20.74 ms (median, -5.9%), private memory 59.6 -> 79.8 MiB
(+34%). Runs: 20.56-22.28 against 18.68-22.22 ms.

So the collector costs nothing in `pi -p`, about 2% of the TUI's CPU, about 5% while a long answer streams, and up to about
10% (6% for full collections, 4.5% for eden pauses) in a long tool-using session. Most young objects die young (eden
survival 3-19%): the generational collector already makes short-lived garbage cheap, and that is exactly the garbage escape
analysis would remove.

## 2. What the compiled code allocates, and what the analysis finds

Pi built on `rt-count2` with the report and the counts (`build-pi.sh` with `BUN_JSC_aotEscapeReportPath=sites-count2.tsv
BUN_JSC_aotCountAllocations=1`), the same workloads (`gc_workloads.sh count2=... gc/count2`), then
`alloc_report.py sites-count2.tsv gc/count2 --top 40` (`data/alloc-count2.md`, `.json`). The report has 137,008
allocation sites; the counts cover every run of each.

The classes, from every reason the analysis finds (`alloc_report.py` says what each means):

| Workload | Heap bytes allocated | By compiled code | Share of the heap's bytes | stays | stays past a phi | calls only | returned | stored | other | not analyzed | elided |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| codemode | 24.6 MB | 207,547 (8.4 MB) | 34.1% | 0.5% | 0.5% | 14.1% | 5.8% | 54.0% | 9.8% | 13.5% | 1.0% |
| `pi -p` | 29.4 MB | 112,611 (4.4 MB) | 14.8% | 0.3% | 0.6% | 17.7% | 9.9% | 41.6% | 11.7% | 16.6% | 1.0% |
| TUI | 130.7 MB | 347,336 (13.3 MB) | 10.2% | 0.3% | 0.3% | 17.8% | 13.4% | 38.6% | 12.3% | 15.4% | 0.9% |
| 60,000 characters | 170.4 MB | 1,374,238 (52.1 MB) | 30.6% | 1.3% | 0.3% | 19.3% | 10.8% | 27.3% | 23.7% | 15.2% | 0.3% |
| 101 prompts | 12,753 MB | 6,386,010 (244.6 MB) | 1.9% | 0.1% | 0.1% | 29.4% | 12.6% | 22.7% | 26.3% | 7.7% | 0.5% |
| 6,000 restored | 261.3 MB | 2,442,212 (88.2 MB) | 33.7% | 0.0% | 0.0% | 42.6% | 9.2% | 3.3% | 40.6% | 4.2% | 0.1% |
| resume 2,292 | 288.4 MB | 1,856,669 (69.3 MB) | 24.0% | 1.7% | 0.3% | 24.4% | 7.3% | 26.0% | 19.3% | 17.8% | 0.5% |
| all | 13,658 MB | 12,726,623 (480.2 MB) | 3.5% | 0.5% | 0.1% | 29.5% | 10.9% | 21.1% | 26.9% | 9.7% | 0.4% |

(Heap bytes: what the heap of each process's main VM was given, cells and reported extra memory, `Heap::totalBytesAllocated()`.
Bytes of an allocation: the cell's `estimatedSize()`, its butterfly included.)

- What the compiled code allocates is 10-34% of the bytes the heap is given, 2% in the network-heavy session: the rest is
  strings, JSON, buffers and what the runtime and the built-ins make in C++.
- Of the compiled code's allocations, 0.5% could live in the frame with the analysis as it is; 0.1% more past a phi; the
  compiler already makes no object for 0.4% (read-only literals, values returned in registers). With fixed size known when
  compiled (what a frame could hold): 0.5% (65,848 allocations).
- "Calls only" (29.5%) splits into 16.4% passed only to callees that are not proven (methods, variables, parameters,
  built-ins) and 13.0% passed to known functions that do keep them: interprocedural summaries could at most turn the 16.4%.
- "Other" is mostly environments whose closures escape or that are used in ways the analysis does not follow (24.7% of all
  allocations have "used by something not reckoned with" among their reasons).
- Environments are a third of the allocations (33.7%, 44.6% of the bytes), closures a fifth, objects and arrays a fifth each.

More inlining (budgets 18 -> 60, 60 -> 150 in loops, 1,200 -> 3,000 for a single call site, 4,000 -> 12,000 per function;
`data/alloc-count2-inl.md`): stays 0.5% -> 0.5%, stays past a phi 0.1% -> 0.2%, returned 10.9% -> 10.6%. Inlining is not
what is missing.

## 3. The busiest allocations come from one idiom: a closure per message for the request cache

The top 13 sites of the 101-prompt session (4.6 M of its 6.4 M allocations, 72% of its compiled-code bytes) are in
`transformMessages` (packages/ai/src/api/transform-messages.ts) and `convertResolvedMessages`
(packages/ai/src/api/openai-completions.ts): every request converts every message of the session again, and for each message
makes an environment, a closure for `cache.derive()` / `unit()` and arrays, even when the cache already has the result.

`deriveWith()` (`derive()` with the conversion's inputs as arguments, so a module function serves and a cache hit makes no
closure) for `transformMessages` alone, counted the same way (`data/alloc-count4.md` against `data/alloc-tm-count.md`):

| Workload | Allocations by compiled code | Their bytes | Heap bytes |
|---|---:|---:|---:|
| 101 prompts | 6,388,775 -> 5,108,865 (-20.0%) | 244.7 -> 191.5 MB (-21.8%) | -0.4% |
| 6,000 restored | 2,442,212 -> 1,676,196 (-31.4%) | 88.2 -> 54.5 MB (-38.2%) | 261.2 -> 227.4 MB (-12.9%) |
| TUI | 347,965 -> 342,528 (-1.6%) | -1.7% | -0.8% |
| 60,000 characters | unchanged | unchanged | +0.4% |

The same idiom is in `convertResolvedMessages` and the other providers' converters (`cache.unit(...)` with a closure per
message).

Its CPU and memory, `measure.sh` of `../2026-12-10-1.4.1` with `NAMES=base,derive-args` on `pi-old` and `pi-tm-old` (both Pi
1.9.0 on the 1.4.1 engine, `rt-noop`; the second with the change), steps `session restored modes`, then `session restored`
twice more (`bench-tm/`; summarized with that folder's `summarize.py --linux bench-tm`):

| Measurement | n | base | derive-args | change |
|---|---:|---:|---:|---:|
| 101 interactive tool prompts · client CPU ms/prompt | 18 | 21.48 | 21.52 | +0.2% |
| 101 interactive tool prompts · final private MiB | 18 | 59.65 | 59.70 | +0.1% |
| 6,000 restored messages in RPC · client CPU ms/prompt | 18 | 3.82 | 3.69 | -3.3%* |
| 6,000 restored messages in RPC · final private MiB | 18 | 49.45 | 47.45 | -4.0%* |
| HEADLESS single answer · client CPU, ms | 12 | 18.24 | 18.49 | +1.4% |
| RPC single answer · client CPU, ms | 12 | 4.56 | 4.53 | -0.7% |
| TUI single answer · client CPU, ms | 12 | 13.26 | 13.14 | -0.9% |

(* p < 0.05, two-sided Mann-Whitney U.) In the 101-prompt session a fifth fewer compiled-code allocations cost nothing
measurable: they were 0.4% of its heap's bytes.

## 4. The report itself costs nothing when it is off

`measure.sh` with `NAMES=engine-1.4.1,engine-report` on `pi-old` (Pi on `rt-noop`) and `pi-new5` (the same Pi on the engine
with the report commit, no options), steps `startup modes session restored idle` (`bench-engine/`): no row changes with
p < 0.05; the medians move between -2.3% and +3.1% (101 prompts CPU 21.18 -> 21.84 ms, not significant; in `bench-tm/` the
same `pi-old` gave 21.48). The compiled code is the same: with `BUN_JSC_aotMapFilePath`, the two builds differ in the code
size of 8 of 46,406 functions, and two builds on one engine differ in 6 to 9.

## Round 2: engine changes (`round2/`)

Runtimes built here, on top of the report commit: `rt-c1` (loop bounds), `rt-lb3` (+ `codePointAt`), `rt-lb5` (+ RegExp
`lastIndex`, + the idle collection in Bun: the final engine, stamp `c3bbcb50f6eeec76`). `rt-noop` is the 1.4.1 engine.
Micro-benchmarks are the `cpu` agent's (`research/cpu`, `bench/results/2026-12-12-cpu/micro/`), compiled with its
`aotbuild.sh`; `round2/micro/cmp.py 5 A B C` runs each executable 5 times, alternating, and gives the median of each row with
the first round as warm-up. Bench rows: `measure.sh` of `../2026-12-10-1.4.1` with `NAMES=engine-1.4.1,engine-r2` on
`pi-old` (Pi 1.9.0 on `rt-noop`) and `pi-r2` (the same Pi on `rt-lb5`), steps `startup modes session restored idle`, then
`long_answer.py --sizes 60000` three times with four builds and `measure_resume.py` six times (`round2/bench/`).

### Micro-benchmarks (ms, median of 4; `round2/micro/micro-r2.txt`)

| Row | 1.4.1 engine | round 2 | JIT |
|---|---:|---:|---:|
| `const n = s.length; i < n` | 129.2 | 55.3 | 25.8 |
| bound `s.length \| 0` | 130.4 | 56.1 | 24.9 |
| bound as a parameter | 134.9 | 44.5 | 25.9 |
| counter starts at a parameter (`while`) | 128.8 | 39.6 | 26.5 |
| `while (i < s.length)` | 70.5 | 43.3 | 25.5 |
| `n` cached and `i < s.length` | 127.0 | 48.3 | 30.7 |
| index `i + k` (k a parameter) | 213.0 | 205.8 | 26.3 |
| `codePointAt` | 248.8 | 48.9 | 34.4 |
| `str[i] > "@"` | 576.2 | 557.7 | 168.8 |
| asciiVisibleWidth as in pi-tui, styled / plain | 201.4 / 44.1 | 136.8 / 31.3 | 41.0 / 24.2 |
| asciiVisibleWidth, inline CSI, styled / plain | 163.2 / 44.0 | 126.5 / 30.0 | 40.0 / 24.2 |
| canonical loop, styled / plain | 206.2 / 128.7 | 171.8 / 129.7 | 47.7 / 43.7 |

### Pi (Linux x64, `round2/bench/`)

| Measurement | n | 1.4.1 engine | round 2 | change |
|---|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 17.04 | 17.05 | +0.1% |
| HEADLESS single answer, client CPU ms | 12 | 18.36 | 18.08 | -1.5% |
| RPC single answer, client CPU ms | 12 | 4.60 | 4.58 | -0.5% |
| TUI single answer, client CPU ms | 12 | 13.38 | 13.19 | -1.4% |
| 101 interactive tool prompts, CPU ms/prompt | 6 | 22.27 | 21.60 | -3.0% |
| 6,000 restored messages, CPU ms/prompt | 6 | 3.81 | 3.83 | +0.6% |
| 6,000 restored messages, private MiB | 6 | 49.25 | 50.35 | +2.2% |
| Post-answer idle CPU, ms/s | 12 | 0.478 | 0.887 | +85.3%* |
| Post-answer idle private memory, MiB | 12 | 14.6 | 13.8 | -5.5%* |
| 60,000-character answer, CPU s (3 runs each) | 3 | 1.19 | 1.20 | +0.8% |
| Resume 2,292 entries, CPU to settle ms | 6 | 63.2 | 62.2 | -1.6% |

The idle rows are the idle collection: it now runs 10 s after an answer, inside the 15 s window the row measures (about 6 ms
of CPU once per quiet period after work). With the 60,000-character answer, the build without loop-bound narrowing and the
one without the `lastIndex` change were within the same noise (1.16-1.20 s).

The idle collection by itself (`round2/gcidle.jsonl`, `memtools` = `research/memory`'s `bench/memory/compare.sh 6
old=<Pi on rt-count5> new=<Pi on rt-lb2, loop narrowing off> -- --scenario prompts5 --later 25`): own memory 25 s after the
5th prompt 19.1 -> 15.4 MB (-19.8%*), mimalloc arenas 15.7 -> 11.9 MB, CPU 84.0 -> 97.2 ms (the collection and what it frees).

Loops narrowed in Pi (`round2/alloc-r2.md`, Pi built on `rt-lb5` with the report and counts, the workloads of section 1):
1,796 narrowings compiled, 174 entered, 3.95 M entries; the busiest are the request cache's `sameSources` and `unit` loops,
`ansiCodeLength`, `paintBox`, `renderLayoutFrame` and `applyLineResets`.

Correctness on the final runtime: `tests/aot/run.sh` (with `loop-bounds.mjs` and `string-scans.mjs`), `escape-report.sh`,
`tests/runtime/run.sh`, `tests/pi/compile.py` pass (`round2/tests-r2.log`; `child-processes` of `tests/pi/run.sh` fails only in
the build container, and passes on the host); the loop fuzzer, 1,000 programs each in `jit-off` and `compact`, all pass
(`round2/fuzz-lb5.log`; the same on the loop-bounds runtime alone).
