# Read-only messages: extensions that declare they never change messages

Build: `feat/readonly-extensions` (from `release/1.4.2` 645f29fcb) built with `scripts/build-pi.sh` on the released 1.4.1
runtimes (engine `710691eb0ea6cd84`): the change is TypeScript only. Every row compares the same build with an extension
that does not declare read-only messages and the same extension declaring it. Only local fake model servers; a fresh Pi
home per run; on macOS `TMPDIR` set to an empty folder and no `TERM_PROGRAM`.

## Files

- `mac-long-session/`: `bench/long_session.py --prompts 50 --every 10 [--package DIR]` (instructions per prompt on macOS),
  five sessions per variant: no extension, `opensec-pi-todo` 2.13.1 as published (undeclared), and the same code as 2.13.2
  with `"pi": { "messages": "read-only" }` (declared). Four sessions were run with an equivalent copy of the tool before
  `--package` and the instruction column were added to it, one with `bench/long_session.py` itself.
- `linux-turn/`: `bench/turn_cost.py --turns 1000,4000 --mode rpc --pace-ms 2 --prompts 8 [--extension KIND]`, 3 rounds,
  variants interleaved per round: no extension; `empty` (registers nothing); `context` (a `context` handler that reads the
  messages); each also declaring read-only messages (`-declared`).
- `request-bodies/`: `bench/request_bodies.py --turns 300` (21 request bodies through the completions, anthropic and
  responses fakes), each variant a `-e` extension: `prune.ts` (a `context` handler that replaces the first tool result
  with a new object; also reads `message_end` and `turn_end`) against `prune-declared.ts`; no extension against
  `empty.ts` and `empty-declared.ts`.
- `summarize.py`: prints the tables below from the JSONL files.

## Results

macOS (M5), instructions per prompt, M, median of 5 sessions (range):

| prompts | tokens | no extension | todo, undeclared | todo, declared | declared vs undeclared |
|---:|---:|---:|---:|---:|---:|
| 10 | 0.56 M | 58.6 (57.3-60.6) | 91.2 (89.9-93.7) | 71.2 (70.1-72.4) | -22% |
| 20 | 1.12 M | 77.6 (77.0-78.3) | 132.2 (129.6-135.8) | 88.4 (87.5-92.7) | -33% |
| 30 | 1.69 M | 95.7 (93.9-96.5) | 185.2 (179.9-187.7) | 110.7 (104.1-111.3) | -40% |
| 40 | 2.25 M | 113.3 (111.9-114.7) | 231.1 (227.5-245.2) | 123.9 (116.8-127.8) | -46% |
| 50 | 2.81 M | 130.6 (125.3-132.3) | 276.9 (274.4-279.9) | 143.8 (139.5-153.8) | -48% |

At 50 prompts (medians): CPU 44.6 / 65.0 / 43.8 ms per prompt, RSS 61.7 / 112.3 / 82.9 MB, own memory 22.8 / 53.2 /
32.3 MB (no extension / undeclared / declared). What remains between declared and no extension is the extension's own
work per prompt (its handlers and the message its `context` handler adds).

Linux (EPYC, shared, load 8-15), CPU ms per model turn, RPC, median of 3 rounds (range):

| turns | no extension | empty | empty, declared | context | context, declared |
|---:|---:|---:|---:|---:|---:|
| 1,000 | 10.6 (9.9-11.0) | 13.4 (12.2-13.7) | 10.7 (10.7-10.8) | 26.9 (26.8-27.1) | 12.0 (11.6-23.4) |
| 4,000 | 20.4 (19.9-35.3) | 27.9 (26.8-28.3) | 22.9 (20.3-35.9) | 82.4 (75.5-82.8) | 20.3 (20.3-20.9) |

Main thread at 4,000 turns (median): 11.75 / 17.75 / 12.5 / 62.0 / 12.0 ms per turn. The single high values in three
cells (23.4, 35.3, 35.9) are rounds during load peaks on the host.

Request bodies: `prune` undeclared and declared, same 21 bodies (all with the pruned result); no extension, `empty` and
`empty-declared`, same 21 bodies.

## After the merge into `release/1.4.2` (with `perf/request-prefix`)

`linux-turn-merged/`: the same `turn_cost.py` rows on a build of `release/1.4.2` 8b5f88685 (Pi built on the released 1.4.1
runtime), host quiet (load ~2.5), 3 interleaved rounds, CPU ms per model turn, RPC, median (range):

| turns | no extension | context | context, declared |
|---:|---:|---:|---:|
| 1,000 | 9.4 (9.4-9.7) | 27.4 (26.9-27.9) | 10.1 (9.8-10.4) |
| 4,000 | 16.3 (15.8-16.5) | 79.1 (76.6-80.0) | 16.4 (14.9-17.3) |

Main thread at 4,000 turns: 7.25 / 59.5 / 7.75 ms per turn. With the declaration the extension costs what no extension
costs: the request continues from the previous request's checkpoint as without extensions.
