# grep and find as agents use them: Pi-Bolt in-process against ripgrep and fd

Branch `research/search` on `perf/round-142`, Pi built on the released 1.4.1 runtime (stamp `710691eb0ea6cd84`; the change is
TypeScript only). Linux: AMD EPYC 9355P (64 threads, shared, load 3-15), ripgrep 15.1.0, fd 10.3.0. macOS: M5 (shared, load 40-280
during the runs: instruction counts only), ripgrep 15.2.0, fd 10.5.0.

## Corpus (`bench/search-corpus/`)

- `pibolt.json`: 83 calls on Pi-Bolt's own repository (85 when the tables below were measured; two that name unpublished
  code were taken out afterwards) (9,443 searched files, 155 MB; 48,000 files with the ignored
  node_modules). 75 are replayed agent searches: the recursive `grep`/`find` commands of 1,096 agent sessions on this
  repository (29,823 recursive searches), converted to the grep/find tool's
  arguments (BRE to Rust syntax, `--include` to `glob`, `-i`, `-F`, `-A/-B/-C`), deduplicated (1,713 left) and sampled by kind:
  identifier 14, alternation of names 14, other regex 12, `-l` style 8 (searched as content: the tool has no such mode),
  context 6, case-insensitive 6, literal 1, find 14. Ten more are typical: a common word, no match, `TODO|FIXME|XXX`,
  `^export (async )?function \w+`, globs. Patterns with paths of people or machines were left out.
- `linux.json`: 26 typical calls on the Linux kernel (97,295 files, a shallow clone of torvalds/linux): names, struct and
  probe definitions, alternations, case-insensitive, globs, context, no match, a common word, six finds.
- `fd.json`: 10 calls on fd's own repository (61 files).

In those 1,096 sessions, 58.8% of the recursive searches were of the folder an earlier search of the session had searched, and
25.9% of a folder below one.

## How

`bench/search_bench.py`: a fake model (`fake_model_search.py`) replays the corpus as tool calls in `pi -p --mode json`, each
call `--repeat` times in a row, 20 calls (60 with repeats) per session. Per call: `turn_ms`, from the tool call sent by the
model to Pi's next request (the call's whole cost as the agent sees it, request building included); `cpu_ms` (Pi and, through
`child_counter.c` standing in for rg/fd on PATH, ripgrep's or fd's); `main_ms` (Linux, the main thread's schedstat); `instr_m`
(macOS). `--direct` runs rg/fd alone with Pi's arguments (spawn to exit, all output read). `--cold` (Linux) drops the tree's file
pages with posix_fadvise before each step's first call (folders and inodes stay cached). `--session-calls 1` gives each call a
fresh process. `bench/search_summary.py` gives medians and geometric means of the ratio to the `rg` build (Pi-Bolt with the
in-process search off: Pi's rg/fd code path). `bench/search_parity.ts` compares the in-process results with rg/fd's without
limit.

Builds: `base` (perf/round-142), `lit` (+ literal sets), `pool` (+ search workers), `kept` (+ kept walks), `final`
(+ ignore-rule index), `final2` (+ the adaptive reads of a job shared by its chunks), `rg` (Pi-Bolt running rg/fd).

Data: `linux/` (f-*: base..final with rg/fd alone; g-*: final2), `mac/`.

## Results (Linux; `turn_ms`; geometric mean of each call's median ratio to Pi running rg/fd, below 1 is faster; median ms)

| tree, condition | base | final2 | rg/fd in Pi, ms | base ms | final2 ms | rg/fd alone, ms (wall) |
|---|---:|---:|---:|---:|---:|---:|
| Pi-Bolt, warm, repeated calls (85) | 4.07 | **0.88** | 11.3 | 51.9 | 21.4 | 13.6 |
| Pi-Bolt, warm, first call in a fresh process (85 x 3) | 3.63 | 1.64 | 12.8 | 50.8 | 26.7 | |
| Pi-Bolt, page cache dropped, first call (85) | 1.98 | **0.73** | 23.0 | 61.7 | 35.7 | |
| Linux kernel, warm, repeated calls (26) | 3.94 | **0.84** | 9.5 | 49.6 | 6.2 | 7.7 |
| Linux kernel, warm, fresh process (26 x 3) | 3.51 | 2.01 | 11.0 | 50.1 | 18.3 | |
| Linux kernel, page cache dropped (26) | 2.05 | **0.96** | 24.0 | 56.0 | 21.9 | |
| fd repository, warm, repeated calls (10) | 0.30 | **0.25** | 6.2 | 1.8 | 1.6 | 3.6 |

(base and the rg/fd-alone column: `linux/f-*`; final2: `linux/g-*`; each ratio is to the rg build of the same run.)

By kind, Pi-Bolt warm repeated (`f-pibolt-warm`, `g-pibolt-warm`): alternation 14.6 -> 1.08, regex 16.0 -> 1.28, identifier 2.28 ->
1.11, find 1.25 -> 0.26, context 5.8 -> 1.32. CPU (Pi and rg together), Pi-Bolt warm repeated: base 1.53, final2 0.47 of rg's
(rg runs 64 threads); kernel 1.45 -> 0.20.

Each step's contribution (Pi-Bolt warm repeated, ratio to rg): base 4.07; literal sets 2.17; search workers 1.64; kept walks
0.94; ignore-rule index 0.89. Kernel: base 3.94; literal sets 3.06; workers 2.70; kept walks 0.93; rule index 0.85 (fresh
process: kernel find 196 -> 101 ms from the rule index alone; fd in Pi 25 ms).

Regular expressions without the JIT (`g-jit`, base code, the steps that run an expression over whole files): the same build with
the JIT on (Yarr compiles user patterns) is 6.2x faster on them (geometric mean 0.16; regex-9 2,566 -> 151 ms).

macOS instructions (Pi and rg together, `mac/mac-pibolt-final.jsonl`, 60 steps, repeated calls): base 2.48x rg's, final 0.84x;
alternation 8.31 -> 0.78, regex 5.23 -> 0.94.

Parity: `node bench/search_parity.ts` on the Pi-Bolt (85 of 85) and kernel (26 of 26) corpora gives the same sets of
`path:line:text` as rg and the same paths as fd. On fd's own repository two calls differ in files under `.git/`, which ripgrep
searches with `--hidden` and the in-process search never does (as before).
