# Pi-Bolt 1.4.2 candidate against the published 1.4.1

The candidate is `release/1.4.2` at `645f29fcb`: Pi 1.9.1 and 1.10.0 merged, the TypeScript changes of the w142 rounds
(editor layout cache, exit drain, transcript row compaction, Latin-1 copies, theme on first use, lazy cross-spawn, request
build per message, grep/find literal sets, search workers, kept walks, ignore-rule index) and the engine of the w142 rounds
(runtime stamp `dd88f5bf0c075b8d`: loop bounds, `codePointAt`/`lastIndex`, idle full collection, string index, Yarr
interpreter first-character skip, template literals, profiler tiers). It is compared with the official 1.4.1 archives from
[bolt-v1.4.1](https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.4.1) (Pi 1.9.0, engine `710691eb0ea6cd84`).

- **Linux x64: everything combined.** The candidate is built on the candidate's own engine.
- **macOS arm64: TypeScript changes only.** There is no macOS runtime of the new engine; the candidate's TypeScript is built
  on the released 1.4.1 macOS runtime. None of the engine changes are in the macOS numbers.

Each cell is 1.4.1 / **candidate** (medians), then the candidate's change. A change marked * has p < 0.05 in a two-sided
Mann-Whitney U test of the runs (search corpus: Wilcoxon signed-rank over the corpus steps, paired by step). n is the number
of runs per build. Every workload talks to a fake model on 127.0.0.1, in a throwaway home.

## Linux x64, everything combined

| | n | 1.4.1 / **candidate** |
|---|---:|---|
| `pi --version`, CPU / peak memory | 12 | 4 / **4** ms (-3.1%), 2 / **2** MB (-2.2%) |
| `pi -p` (5 model turns), blank home, CPU / peak memory | 12 | 26 / **26** ms (-1.6%), 15 / **15** MB (-0.3%) |
| `pi -p`, typical home | 12 | 27 / **27** ms (+1.0%), 16 / **16** MB (-1.2%*) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 67 / **68** ms (+1.4%), 28 / **28** MB (-1.8%*) |
| Interactive, 5 prompts | 12 | 85 / **85** ms (-0.0%), 24 / **24** MB (-0.4%) |
| 60,000-character answer, CPU per frame (main pass / recheck, 12 more orders) | 6 / 12 | 0.48 / **0.55** ms (+15.1%, p 0.81) / 0.481 / **0.475** ms (-1.2%) |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 48 / **48** ms (+0.2%), 26 / **25** MB (-5.3%*) |
| Launch to visible typing (blank home) | 30 | 17.29 / **17.07** ms (-1.3%) |
| HEADLESS / RPC / TUI single answer, client CPU | 12 | 18.46 / **18.04** (-2.2%*) / 4.59 / **4.68** (+1.9%) / 13.64 / **13.76** ms (+0.9%) |
| 101 interactive tool prompts over HTTPS, CPU per prompt / final private memory | 6 | 21.72 / **21.05** ms (-3.1%) / 59.8 / **57.3** MiB (-4.2%*) |
| 6,000 restored messages in RPC, CPU per prompt / final private memory | 6 | 3.86 / **3.32** ms (-14.0%*) / 49.5 / **44.3** MiB (-10.6%*) |
| Post-answer idle, CPU / private memory | 12 | 0.469 / **0.883** ms/s (+88.1%*) / 14.6 / **13.7** MiB (-6.2%*) |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed / CPU | 12 | 842 / **142** ms (-83.1%*) / 1,330 / **391** ms (-70.6%*) |
| Large tree, grep `function` (limit 100) in `pi -p`, elapsed / CPU / peak memory | 24 | 40.2 / **43.9** ms (+9.4%*) / 59.9 / **76.2** ms (+27.2%*) / 29.3 / **38.7** MiB (+32.1%*) |
| Large tree, find `readme*` in `pi -p`, elapsed / CPU | 24 | 55.8 / **68.1** ms (+22.1%*) / 101.2 / **116.4** ms (+15.0%*) |
| Tree search (linear / branched), CPU per keystroke | 6 | 3.72 / **3.75** (+0.8%) / 1.06 / **1.08** ms (+1.4%) |
| 8 Mi / 32 Mi nested edit preview, private memory at delivery | 18 | 30.5 / **30.1** (-1.3%*) / 35.1 / **34.4** MiB (-2.0%*) |
| Codemode, 4 / 20 scripts at once, CPU | 6 | 11,183 / **11,236** (+0.5%) / 158,147 / **159,105** ms (+0.6%) |
| Editor, 1,000-line prompt: key at the end / up arrow, CPU | 6 | 0.864 / **0.423** (-51.0%*) / 2.31 / **0.45** ms (-80.3%*) |
| Editor, 3,000-line prompt: key at the end / up arrow, CPU | 6 | 1.913 / **0.644** (-66.3%*) / 50.07 / **0.86** ms (-98.3%*) |
| `/quit` in a new session, keypress to exit | 12 | 55.0 / **5.0** ms (-90.8%*) |
| `/quit` after resuming 2,292 entries, keypress to exit / CPU (pinned recheck) | 12 | 775.6 / **714.2** ms (-7.9%*) / 690.2 / **679.5** ms (-1.6%*) |
| Per model turn, RPC, at 10 / 1,000 / 4,000 turns, CPU | 16 | 7.78 / **7.70** (-1.1%) / 10.99 / **11.01** (+0.2%) / 21.46 / **20.12** ms (-6.3%*) |
| Per model turn, regular TUI, at 10 / 1,000 / 4,000 turns, CPU | 16 | 11.57 / **10.46** (-9.6%) / 21.18 / **13.87** (-34.5%*) / 26.99 / **25.49** ms (-5.5%*) |
| Per model turn, fullscreen, at 10 / 1,000 / 4,000 turns, CPU | 16 | 11.47 / **11.48** (+0.0%) / 14.74 / **14.41** (-2.2%) / 25.70 / **25.35** ms (-1.4%*) |
| Fullscreen `/quit` after 4,000 turns, CPU (recheck) | 10 | 217.1 / **216.9** ms (-0.1%) |
| Long session (100 prompts, 500 turns), own memory at prompt 100 / 12 s later | 6 | 71.4 / **46.0** (-35.6%*) / 54.5 / **32.2** MiB (-40.9%*) |
| Long session, CPU at prompt 100 | 6 | 3,888 / **3,650** ms (-6.1%) |
| Search corpus, Pi-Bolt repo (83 calls), warm / cold / fresh process, call to next request (geometric mean of the ratio) | 83 | **0.21x** / **0.38x** / **0.44x** of 1.4.1 (all p < 0.001); 0.87x / 0.73x / 1.56x of Pi running rg |
| Search corpus, Linux kernel (26 calls), warm / cold / fresh | 26 | **0.24x** / **0.47x** / **0.54x** of 1.4.1 (all p < 0.001); 0.90x / 1.06x / 1.80x of rg |
| Search corpus, fd repository (10 calls), warm | 10 | **0.82x** of 1.4.1 (p 0.006); 0.25x of rg |
| Search, peak private memory during the corpus, kernel / Pi-Bolt repo | 6 | 504 / **776** (+54%*) / 281 / **343** MiB (+22%*) |
| Search, private memory 35 s after the last call, kernel / Pi-Bolt repo | 6 | 26.4 / **97.7** (+271%*) / 30.0 / **39.2** MiB (+31%*) |

Every search result is the same as 1.4.1's (sorted lines per call: 83 of 83, 26 of 26, 10 of 10).

## macOS arm64, TypeScript changes only (on the released 1.4.1 runtime; no engine change)

Instructions and footprint; times on this host are not usable this round (load 6 to 140).

| | n | 1.4.1 / **candidate (TypeScript only)** |
|---|---:|---|
| `pi --version`, instructions / peak footprint | 12 | 60 / **59** M (-1.4%), 6 / **5** MB (-1.8%*) |
| `pi -p` (5 model turns), blank home | 12 | 172 / **172** M (+0.0%), 19 / **19** MB (-0.3%) |
| `pi -p`, typical home | 12 | 192 / **190** M (-1.0%), 20 / **19** MB (-1.3%*) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 419 / **414** M (-1.1%*), 31 / **31** MB (-1.1%*) |
| Interactive, 5 prompts | 12 | 447 / **447** M (-0.1%), 25 / **25** MB (-0.2%) |
| 60,000-character answer, instructions per frame | 6 | 1.40 / **1.35** M (-3.9%) |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame / until drawing settles | 6 | 434 / **400** M (-7.8%) / 506 / **487** M (-3.9%), 29 / **29** MB (+0.2%) |
| RPC / TUI single answer, instructions | 12 | 23.94 / **24.05** M (+0.5%) / 80.95 / **81.00** M (+0.1%) |
| 101 interactive tool prompts over HTTPS, final footprint | 6 | 57.9 / **52.8** MiB (-8.9%*) |
| 6,000 restored messages in RPC, final footprint | 6 | 48.2 / **43.3** MiB (-10.3%*) |
| Post-answer idle, instructions / footprint | 12 | 1.513 / **1.506** M/s (-0.4%) / 18.1 / **18.1** MiB (-0.3%) |
| grep tool, 7 searches of a source tree in `pi -p`, instructions | 12 | 24,929 / **9,889** M (-60.3%*) |
| Large tree, grep `function` (limit 100) in `pi -p`, instructions | 12 | 766 / **897** M (+17.0%*) |
| Large tree, find `readme*` in `pi -p`, instructions | 12 | 1,599 / **1,680** M (+5.1%*) |
| Codemode, 4 / 20 scripts at once, instructions | 6 | 50,439 / **50,615** M (+0.3%) / 253,578 / **254,484** M (+0.4%) |
| 8 Mi / 32 Mi nested edit preview, footprint at delivery | 18 | 37.4 / **36.5** (-2.4%*) / 40.1 / **40.0** MiB (-0.2%*) |
| Editor, 1,000-line prompt: key at the end / in the middle, instructions | 3 | 11.54 / **1.46** M (-87.4%) / 11.31 / **1.29** M (-88.6%) |
| `/quit` in a new session, keypress to exit | 6 | 56.0 / **4.8** ms (-91.3%*) |
| `/quit` after resuming 2,292 entries, instructions | 2 | 5,934 / **6,014** M (+1.3%) |
| Per model turn, RPC, at 10 / 1,000 / 4,000 turns, instructions | 8 | 26.63 / **25.75** (-3.3%) / 50.31 / **47.09** (-6.4%*) / 128.75 / **114.91** M (-10.8%*) |
| Per model turn, fullscreen, at 10 / 1,000 / 4,000 turns, instructions | 8 / 8 / 4 | 36.35 / **36.04** (-0.9%) / 67.18 / **58.00** (-13.7%) / 139.34 / **125.24** M (-10.1%*) |
| Long session (100 prompts, 500 turns), own footprint at prompt 100 / 12 s later | 4 | 56.5 / **38.9** (-31.1%) / 56.5 / **37.6** MiB (-33.4%) |
| Search corpus, Pi-Bolt repo (83 calls), warm / fresh process, instructions per call (geometric mean of the ratio) | 83 | **0.14x** / **0.60x** of 1.4.1 (p < 0.001 / 0.001); results the same, 83 of 83 |

The macOS rows of the added drivers (editor, `/quit`, per-turn cost, long session, search corpus) were measured with the first
macOS candidate build, which lacked its `libsystem/` shim (see Notes); none of them include a process start in what they count.

## Builds

| Build | File | SHA-256 |
|---|---|---|
| 1.4.1, Linux | `pi-bolt-linux-x64.tar.xz` from bolt-v1.4.1, as in its `SHA256SUMS`; started with its `pi-start` | `9afc9a6e8312ce33b1f871aa2c24cb1b5b386dfa8a55fc0789a195d9ed2647b3` |
| | its `pi` / `pi-start` | `e04e735cabf5254c070b1ae21227d1990560d49959e406b950b9e2e64d5c4a47` / `ff19443d7fa2cf9db92b5894b8fc2e371334db210342e35d74aaf95e0d7eaee5` |
| 1.4.1, macOS | `pi-bolt-darwin-arm64.tar.xz` from bolt-v1.4.1, as in its `SHA256SUMS` | `21f41b252c91fb767ef1720968e0d2aa3cf4f252bb369baebb698e6004af53f7` |
| | its `pi-bin` | `59bbe7c65418e12ce9ba533efd9a78e6c5bfe37146feb282b7210c54a1e506f9` |
| candidate, Linux | runtime: the w142 engine build (`rt-ag5` of the aotgap round), `bun` | `9aa9287ab9ea271ed22cbbaae3d180ec7e04fee570c6c5e2023fbc435d61288a` |
| | built `pi` / `pi-start` | `74960e85568454bba212b5015c662ea2ff9658199090f4b41f38d50a697ed738` / `068a6eff8bec9d8d61dd2ec33e833a6e700c2f5bc7cfcb208c338dac4b44d46a` |
| candidate, macOS | runtime `pi-bolt-runtime-darwin-arm64.tar.gz` from bolt-v1.4.1 (`bun` `b7e812850a0b…`) | `2cd029985b5aaea8e8a6c97592cac572f86160adfe70dae4aa2070efe59c2911` |
| | built `pi-bin` (with its `libsystem/` shim) | `ecdf16ed62f72fc384a5d73e97f2e802369a00412fcab8df01fa1d51e3b25ed6` |

Both candidate builds are `scripts/build-pi.sh` with its defaults (JIT off, profile `profiles/pi-1.10.0`) at `645f29fcb` on
the output of `npm run build:offline` at the same tree. On Linux the tree is `git archive` of the commit with `npm ci
--ignore-scripts` (private npm cache) and the Mac's `dist/` folders and generated catalog modules copied in, as in the 1.4.1
round. They print `1.10.0 (Pi-Bolt 1.4.1, …, JIT off)` (VERSION is not bumped yet) and carry the runtime stamp
`dd88f5bf0c075b8d` (Linux, given with `PIBOLT_RUNTIME_STAMP`) and `710691eb0ea6cd84` (macOS).

The Linux runtime was not rebuilt. Its `RUNTIME_STAMP` file says `c3bbcb50f6eeec76` because the aotgap round's Linux copy of
the repository kept the round-2 `patches/`; the engine trees it was built from were compared with the candidate's patch
series instead: the webkit tree's 32 commits over the pinned `d28f16e5` have the same `git patch-id --stable` set as
`patches/webkit.patch`; the bun tree's 35 commits over `37da174d` match `patches/bun.patch` except one commit ("standalone:
back graph bytecode with the static heap…"), whose file diffs differ only in blank context lines and hunk-header text;
`build-runtime.sh`, the toolchain script, the hints and the pinned commits are identical; the runtime is the build of that
tree's head (`9f41fc8479`, the template-literal commit); `scripts/runtime-stamp.sh` at `645f29fcb` gives `dd88f5bf0c075b8d`.

## Hosts

- Linux: AMD EPYC 9355P (64 threads, 123 GB), Linux 7.0, shared with other users, load 3 to 13 during the runs. Rows are CPU
  time and private dirty memory (no hardware counters on this host).
- macOS: Apple M5 (10 cores, 16 GB), macOS 27.2, AC power, shared with other work at a load of 10 to 140 during the runs:
  instruction counts and physical footprint are the measures; times on macOS are not usable this round. The builds and trees
  were on an external SSD; `TERM_PROGRAM` was unset (Apple Terminal's first-Enter cost left out, as in the 1.4.1 round).

## Method

- [measure.sh](measure.sh): the 1.4.1 round's `measure.sh` (every step, same counts, builds interleaved, order alternating),
  with the drivers of [../2026-12-10-1.4.1/drivers](../2026-12-10-1.4.1/drivers). One change: the 101-prompt replay
  ([scripts/replay.py](scripts/replay.py)) records a reference per build, because Pi 1.10.0's requests differ from Pi 1.9.0's
  (the system prompt names the model) and the original driver checks every build against the first build's bytes. Each build's
  requests are still checked byte for byte against its own recording. `GREP_TREE`: `packages/` of the repository (4,150 files);
  `BIG_TREE`: the repository's `node_modules` folder, without `.git`/`.gitignore` (38,391 files; the 1.4.1 round's tree had
  54,010, so the large-tree rows compare the builds here, not with that round's numbers); both trees are the aotgap round's; the extensions
  are `opensec-pi-subagents` 0.20.12 and `opensec-pi-todo` 2.13.1.
- The rows the w142 rounds added ([scripts/linux-run-extras.sh](scripts/linux-run-extras.sh),
  [scripts/mac-run-extras.sh](scripts/mac-run-extras.sh)), builds interleaved with the order alternating:
  - editor keys in 1,000- and 3,000-line prompts (`bench/editor_keys.py`, 30 keys per place, 6 runs per build on Linux);
  - `/quit` in a new session and after resuming 2,292 entries (`../2026-12-12-cpu/drivers/resume_quit.py`, fullscreen);
  - per-turn cost at 10, 1,000 and 4,000 turns already in the session (`bench/turn_cost.py --pace-ms 2`, RPC, regular TUI and
    fullscreen; 4 measured prompts of 5 model turns per run, 4 runs per build on Linux);
  - the long session (`bench/memory/account.py --scenario long --prompts 100 --every 20`: 100 prompts, 500 model turns,
    6 runs per build on Linux);
  - the 6,000 restored messages and the grep tool rows are in `measure.sh` (steps `restored`, `grep`);
  - the search corpus (`bench/search_bench.py`, `bench/search-corpus/`: 83 calls on Pi-Bolt's repository, 26 on the Linux kernel,
    10 on fd's repository): warm (each call 3 times in a row, the repeated calls), cold (page cache of the tree dropped with
    `posix_fadvise` before each step) and fresh (each call in a new process), with Pi-Bolt running rg/fd (`rg`, the search
    round's `rgpath` build: Pi 1.9.0 on the 1.4.1 runtime with the in-process search off) as a third build for reference;
  - memory with the search workers and kept walks ([scripts/search_memory.py](scripts/search_memory.py)): one `pi -p` session
    per run replays a whole corpus (kernel: 26 calls x 3; Pi-Bolt: 83 calls) while a sampler reads the process's
    Private_Dirty every 5 ms; reported: when Pi sends its first request, the peak during the calls, at the request after the
    last call, and 1, 12 and 35 s after it while the fake model holds its last answer (the workers end after 30 s idle).
- Rechecks of rows slower than 1.4.1 ([scripts/linux-after.sh](scripts/linux-after.sh) and `linux-after2.sh` to
  `linux-after5.sh`): more runs, and runs pinned to one CPU (`taskset`), where `os.availableParallelism()` is 1 and the search
  pool has no workers.
- Correctness smoke on the Linux candidate (`linux-after.sh`): `tests/pi/run.sh`, `tests/pi/compile.py` (the build's kit and
  runtime), and `bench/e2e_tools.py` / `e2e_screen.py` against stock Pi (the same tree built with `--stable` on stock Bun
  1.4.2), `bench/e2e_fullscreen.py`.

## Slower than 1.4.1 beyond noise (more than 3%, p < 0.05, after the rechecks)

macOS (TypeScript changes only): the two large-tree rows only, with the same causes as on Linux (items 2 and 3): grep
`function` +17.0% instructions, find `readme*` +5.1% instructions. Nothing else.

Linux:

1. **Post-answer idle CPU 0.469 -> 0.883 ms/s (+88%, n = 12)**, with idle private memory 14.6 -> 13.7 MiB (-6.2%). The engine's
   idle full collection (bun.patch "GC timer: the first idle full collection is skipped only when collections since the last
   full one kept little", escape round 2 item 2) now runs inside the row's 15-s window: one collection of a few ms per quiet
   period after work, the trade that round chose. macOS (no engine change) is level.
2. **Large tree, grep `function` with the default limit 100, one search in a fresh `pi -p`: CPU +27%, elapsed +9%, peak memory
   +32%** (24 runs). The search workers: pinned to one CPU (`availableParallelism()` 1, no workers) the difference is +2.7% CPU,
   +1.3% elapsed (n = 12). A walk of 256+ files starts 4 workers (one realm each) and sends them 32-file chunks, 2 in flight
   each; a search that reaches its limit within the first files pays the workers' start and the chunks searched past the limit.
   macOS (TypeScript changes, same code): instructions +19.8%.
3. **Large tree, find `readme*`: CPU +15%, elapsed +22%** (24 runs; +13% CPU with no workers). The kept-walk recording: a build
   of the candidate with only the recording line removed (`let recording = undefined`, diagnostic, not committed) is level with
   1.4.1 (101.6 vs 101.8 ms CPU, 56.7 vs 56.2 ms elapsed, n = 12) and the candidate is +14% / +21% over it. The recording takes a
   synchronous `statSync` of every folder walked (`stampOf`, on the main thread, between the asynchronous `readdir`s) to stamp it;
   this tree has 2,960 folders and no ignore files, so the rule index has nothing to win back. macOS: instructions +6.1%.
4. **Memory of the search workers and kept walks** (next section).

Rows slower in the first pass that were not real on recheck: the 60,000-character answer (+15.1% CPU per frame, p = 0.81, two
runs per build on a slow core; 12 more orders: -1.2%); `/quit` after 2,292 entries (bimodal with host load; pinned, 12 runs:
-7.9% elapsed, -1.6% CPU); fullscreen `/quit` after 4,000 turns (+3.8%, n = 4; 10 more runs: -0.1%).

## Memory with the search workers and kept walks (Linux)

Private dirty memory of `pi -p` replaying a whole corpus (6 runs per build):

| | kernel, 26 calls x 3 | Pi-Bolt repository, 83 calls |
|---|---|---|
| started (first request) | 9.7 / **9.8** MiB | 10.0 / **9.9** MiB |
| peak during the calls | 503.6 / **776.3** MiB (+54%*) | 280.8 / **343.3** MiB (+22%*) |
| at the request after the last call | 353.3 / **325.8** MiB (-8%) | 223.6 / **316.7** MiB (+42%*) |
| 1 s after | 123.6 / **286.8** MiB (+132%*) | 40.3 / **98.5** MiB (+144%*) |
| 12 s after | 46.1 / **127.0** MiB (+175%*) | 36.8 / **89.3** MiB (+142%*) |
| 35 s after (workers ended at 30 s) | 26.4 / **97.7** MiB (+271%*) | 30.0 / **39.2** MiB (+31%*) |
| threads, most during the calls | 30 / **48** | 29 / **45** |
| time for all calls | 14.7 / **3.3** s | 21.6 / **1.7** s |

Follow-ups on the kernel corpus (4 runs each, `linux-recheck/`): held to 120 s, the candidate stays at 95.2 MiB (1.4.1: 25.8):
nothing releases it while the session is idle. Pinned to one CPU (no workers), the candidate still keeps 81.9 MiB 35 s after
(1.4.1: 21.1) and peaks at 571 MiB (1.4.1: 358): about 60 MiB is the kept walks of the kernel tree (four walks, up to 200,000
entries, each entry an object with two path strings), which are let go only when a later search looks one up after 10 minutes
(`keptWalk()`; there is no timer), so an idle session keeps them; the workers add ~13 MiB that stays after they end and ~200 MiB
at the peak (four realms reading files). A run with 8 kernel greps showed the 4 `Worker` threads gone 40 s after the last call
and 30 MiB left (1.4.1: 18.6). The search round's estimate (~30 MB for the kernel's kept walks) is about half of this.

## Correctness smoke (Linux candidate build)

| Check | Result |
|---|---|
| `tests/pi/run.sh out/cand/pi` | 24 PASS, exit 0 |
| `tests/pi/compile.py` (the build's kit and runtime) | 56 PASS, "compile: all passed" |
| `bench/e2e_tools.py --reference stock` (stock Bun 1.4.2 build of the same tree) | PASS |
| `bench/e2e_screen.py --reference stock`, 120 and 80 columns | PASS (985 and 1,121 lines, the same) |
| `bench/e2e_fullscreen.py`, tmux, 120 and 80 columns | PASS (11 screens, 7 different, the same) |

The tmux checks finished this time (they hung on this host in the memory round).

## Rechecks

| Recheck | n | 1.4.1 / **candidate** |
|---|---:|---|
| Large tree, grep `function` in `pi -p`, client CPU ms (24 runs) | 24 | 59.9 / **76.2** (+27.2%*, p <0.001) |
| Large tree, grep `function` in `pi -p`, elapsed ms (24 runs) | 24 | 40.2 / **43.9** (+9.4%*, p <0.001) |
| Large tree, grep `function` in `pi -p`, peak private MiB (24 runs) | 24 | 29.3 / **38.7** (+32.1%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, client CPU ms (24 runs) | 24 | 101.2 / **116.4** (+15.0%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, elapsed ms (24 runs) | 24 | 55.8 / **68.1** (+22.1%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, peak private MiB (24 runs) | 24 | 38.5 / **38.5** (+0.1%, p 0.678) |
| Large tree, grep `function` in `pi -p`, client CPU ms (pinned to one CPU: no search workers, 12 runs) | 12 | 45.9 / **47.1** (+2.7%*, p 0.009) |
| Large tree, grep `function` in `pi -p`, elapsed ms (pinned to one CPU: no search workers, 12 runs) | 12 | 47.5 / **48.1** (+1.3%, p 0.175) |
| Large tree, grep `function` in `pi -p`, peak private MiB (pinned to one CPU: no search workers, 12 runs) | 12 | 25.4 / **26.6** (+4.5%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, client CPU ms (pinned to one CPU: no search workers, 12 runs) | 12 | 72.4 / **81.8** (+13.0%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, elapsed ms (pinned to one CPU: no search workers, 12 runs) | 12 | 73.6 / **82.8** (+12.6%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, peak private MiB (pinned to one CPU: no search workers, 12 runs) | 12 | 34.8 / **35.7** (+2.4%*, p <0.001) |
| Large tree, find `readme*`, client CPU ms: 1.4.1 / **diagnostic build without kept-walk recording** (12 runs) | 12 | 101.8 / **101.6** (-0.2%, p 0.931) |
| Large tree, find `readme*`, client CPU ms: diagnostic build without kept-walk recording / **candidate** (12 runs) | 12 | 101.6 / **115.9** (+14.0%*, p <0.001) |
| Large tree, find `readme*`, elapsed ms: 1.4.1 / **diagnostic build without kept-walk recording** (12 runs) | 12 | 56.2 / **56.7** (+1.0%, p 0.507) |
| Large tree, find `readme*`, elapsed ms: diagnostic build without kept-walk recording / **candidate** (12 runs) | 12 | 56.7 / **68.5** (+20.7%*, p <0.001) |
| 60,000-character answer, CPU ms per frame (12 more orders) | 12 | 0.481 / **0.475** (-1.2%, p 0.561) |
| `/quit` after resuming 2,292 entries, keypress to exit, ms (pinned to one CPU, 12 runs) | 12 | 775.6 / **714.2** (-7.9%*, p <0.001) |
| `/quit` after resuming 2,292 entries, CPU ms (pinned to one CPU, 12 runs) | 12 | 690.2 / **679.5** (-1.6%*, p 0.006) |
| fullscreen `/quit` after 4,000 turns, CPU ms (10 runs) | 10 | 217.1 / **216.9** (-0.1%, p 0.880) |
| search memory, kernel corpus, holds to 120 s: start_mb | 4 | 9.7 / **9.8** (+1.2%*, p 0.029) |
| search memory, kernel corpus, holds to 120 s: peak_mb | 4 | 503.6 / **727.1** (+44.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: max_threads | 4 | 30.0 / **47.5** (+58.3%*, p 0.027) |
| search memory, kernel corpus, holds to 120 s: last_call_mb | 4 | 343.7 / **378.4** (+10.1%, p 0.885) |
| search memory, kernel corpus, holds to 120 s: calls_s | 4 | 14.8 / **3.4** (-77.3%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after1s_mb | 4 | 89.6 / **344.2** (+284.1%, p 0.061) |
| search memory, kernel corpus, holds to 120 s: after1s_threads | 4 | 30.0 / **47.5** (+58.3%*, p 0.028) |
| search memory, kernel corpus, holds to 120 s: after35s_mb | 4 | 25.8 / **95.3** (+269.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after35s_threads | 4 | 28.0 / **42.5** (+51.8%*, p 0.027) |
| search memory, kernel corpus, holds to 120 s: after60s_mb | 4 | 25.8 / **95.2** (+269.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after60s_threads | 4 | 28.0 / **41.5** (+48.2%*, p 0.027) |
| search memory, kernel corpus, holds to 120 s: after120s_mb | 4 | 25.8 / **95.2** (+269.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after120s_threads | 4 | 28.0 / **41.5** (+48.2%*, p 0.027) |
| search memory, kernel corpus, pinned to one CPU: no search workers: start_mb | 4 | 9.6 / **9.6** (+0.6%, p 0.663) |
| search memory, kernel corpus, pinned to one CPU: no search workers: peak_mb | 4 | 357.9 / **571.3** (+59.6%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: max_threads | 4 | 6.0 / **6.0** (+0.0%, p 1.000) |
| search memory, kernel corpus, pinned to one CPU: no search workers: last_call_mb | 4 | 62.8 / **313.6** (+399.3%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: calls_s | 4 | 17.6 / **7.7** (-56.3%*, p 0.029) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after1s_mb | 4 | 49.5 / **117.3** (+137.1%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after1s_threads | 4 | 6.0 / **6.0** (+0.0%, p 1.000) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after35s_mb | 4 | 21.1 / **81.9** (+287.8%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after35s_threads | 4 | 5.0 / **5.0** (+0.0%, p 1.000) |

(`linux-recheck/`; the search memory rows are the follow-ups above.)

## Notes

- **The first macOS candidate build had no `libsystem/` shim** (`scripts/lib/darwin_libsystem.py`: dyld binds pi-bin's imports
  through it in a fifth of the time). Its check compares the path dyld prints with the temporary folder's path, and the build's
  `TMPDIR` was reached through a symbolic link to the external disk, so the check failed and the build went on without the
  shim. Measured with it, every start cost more: `pi --version` 58 -> 75 M instructions (+30%), `pi -p` +7 to +9%, interactive
  +5% ([mac-noshim](mac-noshim), kept for the record). The candidate was built again with a plain `TMPDIR` (shim made: 483
  imports) and every `measure.sh` step was measured again ([mac](mac)): those start rows are level with 1.4.1. A release build
  whose `TMPDIR` has no symbolic link in its path is not affected; the check could resolve both paths.
- macOS tree search: exiting after the 12,000-entry linear session took 1.7-2.6 s with both builds on the loaded M5 (the exit
  writes the transcript), past the 1.4.1 driver's 2-s limit, which stopped the `special` step twice ([mac-failed](mac-failed));
  [scripts/tree_filter.py](scripts/tree_filter.py) waits up to 120 s and logs the exit time (`mac/special-tree-exit.txt`).
- macOS editor keys: 1.4.1 with 3,000 lines dead-locked with the driver (Pi blocked writing to the terminal while the driver
  was writing arrows: 1.4.1's arrow costs 50 ms each), and once with 1,000 lines; the macOS editor rows are 1,000 lines, 3 runs
  per build.
- The large-tree trees, the grep tree and the search trees are the earlier rounds' (aotgap, search), copied.

## Files

- [measure.sh](measure.sh), [summarize.py](summarize.py) (the 1.4.1 round's, run on this folder), [scripts/](scripts): the
  drivers and runners added for this round, the per-host runners and the recheck scripts.
- [linux](linux), [mac](mac): raw `measure.sh` results (`builds.txt`, `progress.txt`); [mac-noshim](mac-noshim): the first
  macOS pass (candidate without its `libsystem/` shim, see Notes); [mac-failed](mac-failed): the `special` attempts the 2-s exit
  limit stopped.
- [linux-extra](linux-extra), [mac-extra](mac-extra): the added rows; [linux-recheck](linux-recheck): the rechecks and
  diagnostics ([linux-recheck-summary.md](linux-recheck-summary.md)); [linux-smoke](linux-smoke): the correctness smoke output.
- [linux-summary.md](linux-summary.md), [mac-summary.md](mac-summary.md): `summarize.py` output;
  [linux-extra-summary.md](linux-extra-summary.md), [mac-extra-summary.md](mac-extra-summary.md):
  `scripts/summarize_extras.py` output.

To repeat on Linux (paths as in `scripts/linux-run-measure.sh`):

```sh
NAMES=1.4.1,candidate EXT=ext/opensec-pi-subagents,ext/opensec-pi-todo GREP_TREE=trees/grep BIG_TREE=trees/big \
  ./measure.sh rel141/pi-bolt-linux-x64 out/cand/pi-start linux-again
python3 summarize.py --linux linux-again --mac mac
scripts/linux-run-extras.sh extra-again && python3 scripts/summarize_extras.py extra-again
```
