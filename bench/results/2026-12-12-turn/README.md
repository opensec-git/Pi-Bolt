# The CPU of one agent turn as the session grows

Pi-Bolt 1.4.1's runtime (engine `710691eb0ea6cd84`) with Pi from `perf/round-142` (here "base") and with the request-build
change of this round ("new"), both built by `scripts/build-pi.sh`. Only local fake model servers.

## Tools

- `../../turn_cost.py`: Pi continues a session of N model turns (written by the tool: every prompt is a user message, four
  turns that stream ~120 words and read a fixture file whose result holds 8 KB of it, and an answer), then runs more prompts
  against `fake_model.py` (5 model turns each: four reads of the real fixture files, ~50 KB results, and an answer), paced at
  one SSE event per 2 ms. Per measured prompt: CPU (Linux: and per thread, `/proc/PID/task`), system CPU, macOS instructions;
  for the TUI the frames and the cost of `/quit`. `--mode rpc,tui,fullscreen`, `--scenario md:SIZE` (one Markdown answer of
  `fake_model_stress.py` per prompt), `--extension` (an extension that registers nothing), `--prof`, `--sample`, `--stderr`.
  1,000 turns are 8.8 MB of session (~2,000 messages, ~2.2 M tokens); 4,000 turns 35.3 MB (~8,000 messages, ~8.8 M tokens).
- `../../turn_prof_build.sh` + `../../turn_prof_hook.js`: a build whose entry starts JSC's sampling profiler; SIGUSR2 brackets
  the measured prompts; `../../turn_prof_report.py` prints self/inclusive samples, the difference of two profiles, and the busy
  periods of the main thread (runs of samples: how long the event loop was blocked).
- `../../request_build_bench.mjs`: pi-ai's `streamSimple()` (openai-completions, or anthropic-messages with
  `REQUEST_BENCH_API=anthropic-messages`) from `dist/`, request cache on, a fetch that answers at once without reading the body;
  each request follows the previous one with two new messages. Compiled ahead of time like Pi with
  `../2026-12-12-cpu/micro/aotbuild.sh` (Linux). `REQUEST_BENCH_PROFILE=1` prints a sampled profile.
- `../../request_bodies.py`: every request body of a resumed 300-turn session (three prompts of `fake_model_stress.py` through
  the completions, anthropic and responses fakes), hashed per build after replacing the build's install folder (the system
  prompt names it); the builds must send the same bytes.
- `micro/role-scan.mjs`: one pass over 8,000 messages reading `.role` / `.timestamp`, by number of object shapes.

## Per-turn CPU against session length (Linux x64, base, medians of 12-28 prompts, ms per model turn)

| turns in the session | 10 | 100 | 300 | 1,000 | 2,000 | 4,000 |
|---|---:|---:|---:|---:|---:|---:|
| RPC (no rendering) | 6.87 | 7.81 | 8.91 | 10.65 | 14.64 | 21.49 |
| TUI, regular | 9.91 | 10.64 | 11.70 | 14.05 | 18.14 | 25.42 |
| TUI, fullscreen | 10.04 | 11.43 | 11.35 | 14.85 | 18.60 | 25.53 |
| of it system CPU (fullscreen) | 1.6 | 3.0 | 2.2 | 2.7 | 4.2 | 7.2 |

By thread (Linux, fullscreen, ms per turn): at 10 turns main 7.5, HTTP client 2.0; at 4,000 turns main 16.0, HTTP client 7.75,
GC helper 0.5-1.5, mimalloc scavenger ~0.7. Frames per prompt stay at 88-96: drawing does not grow with the session.

macOS (M5, instructions per model turn, RPC, `mac/curve-base.jsonl`): 28.2 M at 10 turns, 28.5 M at 100, 35.0 M at 300,
51.5 M at 1,000, 80.6 M at 2,000.

## Where the growth goes (4,000 turns against 10)

- HTTP client thread +5.75 ms: the body (35 MB a request) is copied into the client's 256 KiB staging buffer (all of Pi's parts
  are under 64 KiB) and written to the socket. macOS `sample`: `__sendto` 51%, `memmove` 18% of that thread.
- Main thread +8.5 ms: building the request (sampled, Linux): `buildParams` 3.5 ms (request cache lookups per message in
  `transformMessages` and the converter, `jsonBodyParts`, `new Blob(parts)` with one part per message), `estimateContextTokens`
  0.5 ms, the rest garbage collection and per-prompt scans.
- Request build alone (`request_build_bench.mjs`, AOT, Linux, quiet host, 7 rounds x 40 requests, median of medians):

| messages | completions base | completions new | anthropic base | anthropic new |
|---:|---:|---:|---:|---:|
| 1,000 | 0.780 | 0.692 (-11%) | 0.835 | 0.753 (-10%) |
| 4,000 | 2.030 | 1.699 (-16%) | 2.358 | 2.018 (-14%) |
| 8,000 | 3.881 | 3.168 (-18%) | 4.561 | 3.801 (-17%) |

  (Before the converter change, the estimate and transform loop changes alone: 3.77 -> 3.69 ms at 8,000.)

## Smoothness (Linux, fullscreen, main-thread busy periods while prompts run, sampled at 0.5 ms)

10 turns: p50 0.5, p90 1.0, p99 2.1, max 2.4 ms. 4,000 turns: p50 0.5, p90 1.7, p99 9.8, max 13.3 ms, none over 16 ms; the
long periods are one per model turn: building the next request (with the profiler's own cost). On a loaded Mac with a
regular-mode TUI, 20-36 ms periods were writes to the terminal (`writeFast` blocked on a full pseudo-terminal), at any length.

## Undecided items (measured only)

- Exit (`/quit`) CPU, Linux: fullscreen 6.5 ms at 10 turns, 50 at 1,000, 95-108 at 2,000, 212 at 4,000 (wall 200 ms): the
  transcript written out again, ~52 ms per 1,000 turns. Regular mode: 4, 9.6, 15, 26 ms.
- An extension loaded (request cache off), RPC, ms per turn: 7.17 / 12.91 / 28.52 at 10 / 1,000 / 4,000 turns, against
  6.87 / 10.65 / 21.49 without: +2.3 ms (+21%) at 1,000 turns and +7.0 ms (+33%) at 4,000.

## Data

`linux/base.jsonl` (curves, 3 rounds), `linux/threads*.jsonl` (per thread), `linux/turn1.jsonl` (base against the first
version of the change, end to end: within the host's noise), `linux/quit.jsonl`, `linux/ext.jsonl`, `mac/*.jsonl`
(instructions; `md-answer.jsonl`: one 20,000-character Markdown answer per prompt at 10 and 2,000 turns).

## Standard rows (Linux, `2026-12-10-1.4.1/measure.sh base new`, steps startup modes session restored; `linux/measure/`)

No row changes with p < 0.05 (two-sided Mann-Whitney). Startup editor 16.81 -> 17.16 ms (+2.1%, p 0.27, n 30); headless / RPC /
TUI single answer CPU -0.3% / +1.1% / +1.3% (p >= 0.64, n 12); 101 interactive tool prompts over HTTPS 23.04 -> 21.60 ms CPU
per prompt (-6.2%, p 0.11, n 6), private memory 57.9 -> 57.0 MiB; 6,000 restored messages in RPC 3.667 -> 3.716 ms per prompt
(+1.3%, n 18: the step run four times), memory 47.95 -> 48.25 MiB.
