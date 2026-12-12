# Pi-Bolt 1.4.9 against 1.4.1 and 1.0.0, Linux and macOS

The release benchmark of Pi-Bolt 1.4.9: `release/1.4.9` at **`4331bd2ee`** (Pi 1.10.0, the w142 TypeScript changes, the
read-only message declaration, the extensions' bytecode cache, the final Windows heap order in `profiles/pi-1.10.0`), built on
the runtimes the `runtime` workflow built for the draft of bolt-v1.4.9 (engine stamp `3154ff030b7855d8`), against the published
**1.4.1** archives (Pi 1.9.0, engine `710691eb0ea6cd84`) and the published **1.0.0** archives (Pi 1.4.0), on Linux x64 and macOS
arm64. Everything combined on both: unlike the 1.4.2 round, macOS has the new engine too.

Each cell is a median; a change marked * has p < 0.05 in a two-sided Mann-Whitney U test of the runs (search corpus: Wilcoxon
signed-rank over the corpus steps, paired by step). n is the number of runs per build. Builds are interleaved, the order
rotating. Every workload talks to a fake model on 127.0.0.1, in a throwaway home.

- **Linux**: CPU time and private (dirty) memory. The host is shared (load 2.5 to 20 during the runs).
- **macOS**: instructions retired and physical footprint. The M5 is shared with unrelated work (load 2 to 34 during the runs);
  times on it are listed in the raw summaries but are not used here.

## Linux x64

| | n | 1.4.1 / **1.4.9** | 1.0.0 |
|---|---:|---|---|
| `pi --version`, CPU / peak memory | 12 | 4 / **4** ms (-5.5%), 2 / **2** MB (-4.5%) | 6 ms, 5 MB |
| `pi -p` (5 model turns), blank home | 12 | 27 / **26** ms (-2.1%), 15 / **15** MB (-1.7%) | 36 ms, 21 MB |
| `pi -p`, typical home | 12 | 27 / **27** ms (-1.0%), 16 / **16** MB (-0.9%*) | 42 ms, 23 MB |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 68 / **55** ms (-19.6%*), 28 / **28** MB (-2.1%*) | 91 ms, 40 MB |
| Interactive, 5 prompts | 12 | 85 / **84** ms (-0.8%), 24 / **24** MB (+0.8%) | 109 ms, 33 MB |
| 60,000-character answer, CPU per frame | 6 | 0.48 / **0.47** ms (-0.8%) | 0.47 ms |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 49 / **49** ms (-0.9%), 26 / **25** MB (-4.9%*) | 979 ms, 128 MB |
| Launch to visible typing (blank home) | 30 | 18.31 / **18.06** ms (-1.3%) | 24.29 ms |
| HEADLESS / RPC / TUI single answer, CPU | 12 | 19.91 / **20.07** (+0.8%) / 4.71 / **4.80** (+1.9%) / 14.26 / **14.49** ms (+1.6%) | 26.07 / 4.25 / 14.42 ms |
| 101 interactive tool prompts over HTTPS, CPU per prompt / final private memory | 6 | 21.76 / **20.78** ms (-4.5%*) / 60.0 / **57.4** MiB (-4.3%*) | 32.12 ms / 97.0 MiB |
| 6,000 restored messages in RPC, CPU per prompt / final private memory | 6 | 3.79 / **1.91** ms (-49.7%*) / 49.6 / **42.0** MiB (-15.3%*) | 6.03 ms / 69.3 MiB |
| Post-answer idle, CPU / private memory | 12 | 0.490 / **0.886** ms/s (+80.6%*) / 14.6 / **13.8** MiB (-5.2%*) | 1.067 ms/s / 16.4 MiB |
| Tree search (linear / branched), CPU per keystroke | 6 | 3.73 / **3.59** (-3.6%*) / 1.09 / **1.05** ms (-3.9%*) | 8.39 / 44.67 ms |
| 8 Mi / 32 Mi nested edit preview, private memory at delivery | 18 | 30.6 / **30.1** (-1.8%*) / 34.9 / **34.7** MiB (-0.6%) | cannot run (no `subagent_subscribe`) |
| Codemode, 4 / 20 scripts at once, CPU | 6 | 11,209 / **11,203** (-0.1%) / 158,142 / **158,784** ms (+0.4%) | 11,151 ms / stops (0 of 6) |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed / CPU | 12 | 840 / **150** ms (-82.1%*) / 1,352 / **437** ms (-67.6%*) | 815 / 1,195 ms |
| Large tree, grep `function` (limit 100) in `pi -p`, elapsed / CPU | 12 | 39.4 / **40.6** ms (+3.0%, p 0.069) / 61 / **60** ms (-1.8%) | 70 / 117 ms |
| Large tree, find `readme*` in `pi -p`, elapsed / CPU | 12 | 56.5 / **58.3** ms (+3.3%*) / 101.0 / **102.4** ms (+1.4%*) | 59 / 108 ms |
| Editor, 1,000-line prompt: key at the end / up arrow, CPU | 6 | 0.946 / **0.464** (-50.9%*) / 2.73 / **0.49** ms (-82.1%*) | 1.128 / 2.77 ms |
| Editor, 3,000-line prompt: key at the end / up arrow, CPU | 5 | 1.916 / **0.598** (-68.8%*) / 50.06 / **0.79** ms (-98.4%*) | 2.23 / 50.07 ms |
| `/quit` in a new session, keypress to exit | 12 | 55.4 / **5.7** ms (-89.7%*) | 55.0 ms |
| `/quit` after resuming 2,292 entries, keypress to exit / CPU | 12 | 689 / **126** ms (-81.7%*) / 694 / **132** ms (-80.9%*) | 464 / 437 ms |
| Per model turn, RPC, at 1,000 / 4,000 turns, CPU | 16 | 11.07 / **9.43** (-14.8%*) / 20.93 / **15.66** ms (-25.1%*) | 13.90 / 31.81 ms |
| Per model turn, regular TUI, at 1,000 / 4,000 turns, CPU | 16 | 14.29 / **12.25** (-14.3%*) / 25.87 / **19.41** ms (-25.0%*) | 21.94 / 53.18 ms |
| Per model turn, fullscreen, at 1,000 / 4,000 turns, CPU | 16 | 14.70 / **12.87** (-12.5%*) / 25.36 / **19.06** ms (-24.8%*) | 19.80 / 39.14 ms |
| Fullscreen `/quit` after 4,000 turns, CPU | 4 | 225.5 / **64.9** ms (-71.2%*) | 271.4 ms |
| Long session (100 prompts, 500 turns), own memory at prompt 100 / 12 s later | 6 | 75.2 / **49.0** (-34.7%*) / 55.4 / **33.3** MiB (-39.8%*) | 104.8 / 75.2 MiB |
| Long session, CPU at prompt 100 | 6 | 3,656 / **3,289** ms (-10.0%*) | 4,496 ms |
| `opensec-pi-todo`, 50 prompts, CPU per prompt (prompts 41-50) / own memory: as published | 5 | 39.9 / **41.0** ms (+2.8%, p 0.84) / 58.1 / **56.5** MB (-2.8%) | 46.2 ms / 73.0 MB |
| same, the copy declaring read-only messages | 5 / 10 | 37.9 / **25.5** ms (-32.8%*) / 56.6 / **31.6** MB (-44.3%*) | |
| (1.4.9 with no extension, for reference) | 5 | **21.6** ms / **23.6** MB | |
| Extensions (both), start 1 / 2 / 3 in a new home, CPU | 12 | 96.9 / **93.2** (-3.8%*) / 69.7 / **205.5** (+195%*) / 70.6 / **54.9** ms (-22.2%*) | 108.5 / 93.6 / 93.5 ms |
| Extensions, start 1 / 2 / 3, peak private memory | 12 | 35.8 / **36.2** (+1.0%*) / 28.3 / **41.9** (+48%*) / 28.2 / **27.7** MB (-1.9%*) | 42.8 / 40.1 / 40.1 MB |
| Search corpus, Pi-Bolt repo (83 calls): warm / cold / fresh process, call to next request (geometric mean of the ratio) | 83 | **0.21x** / **0.37x** / **0.42x** of 1.4.1 (all p < 0.001) | 1.4.9: 0.22x / 0.36x / 0.42x of 1.0.0 |
| Search corpus, Pi-Bolt repo, all 83 calls (sum of the per-call medians), warm / cold / fresh | 83 | 21.3 / **1.5** s / 23.2 / **3.7** s / 21.4 / **2.5** s | 21.6 / 23.0 / 21.5 s |
| Search corpus, Linux kernel (26 calls): warm / cold / fresh | 26 | **0.22x** / **0.47x** / **0.50x** of 1.4.1 (all p < 0.001) | 1.4.9: 0.18x / 0.40x / 0.40x of 1.0.0 |
| Search corpus, Linux kernel, all 26 calls (sum), warm / cold / fresh | 26 | 4.85 / **0.94** s / 5.93 / **2.57** s / 4.78 / **2.05** s | 8.16 / 9.36 / 9.10 s |
| Search memory, kernel corpus (26 calls x 3, one `pi -p`): peak / 35 s after the last call, private memory | 6 | 509 / **703** MiB (+38%*) / 27.1 / **31.6** MiB (+17%*) | |
| Search memory, Pi-Bolt repo corpus (83 calls): peak / 35 s after the last call | 6 | 270 / **323** MiB (+20%*) / 24.9 / **25.6** MiB (+3.2%, p 0.94) | |
| Search memory runs, time for all the calls, kernel / Pi-Bolt repo | 6 | 14.7 / **3.5** s / 21.7 / **1.6** s | |

Every search result of 1.4.9 is the same as 1.4.1's (sorted lines of each call's first result: 83 of 83 and 26 of 26 in every
condition). 1.0.0's differ on 8 of the 83 and 5 of the 26 calls: calls that stop at the result limit (which 100 matches) and
two context searches, where 1.4.1 and 1.4.9 agree with each other.

## macOS arm64

| | n | 1.4.1 / **1.4.9** | 1.0.0 |
|---|---:|---|---|
| `pi --version`, instructions / peak footprint | 12 | 55 / **54** M (-1.5%), 5.5 / **5.4** MB (-1.8%*) | 87 M, 8 MB |
| `pi -p` (5 model turns), blank home | 12 | 170 / **168** M (-1.3%), 19 / **19** MB (-0.5%*) | 267 M, 24 MB |
| `pi -p`, typical home | 12 | 185 / **184** M (-0.8%*), 20 / **20** MB (-0.5%*) | 361 M, 26 MB |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 410 / **314** M (-23.5%*), 32 / **31** MB (-3.1%*) | 626 M, 40 MB |
| Interactive, 5 prompts | 12 | 439 / **441** M (+0.6%), 26 / **26** MB (-0.6%) | 668 M, 31 MB |
| 60,000-character answer, instructions per frame | 6 | 1.28 / **1.25** M (-2.3%) | 1.60 M |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame / until drawing settles | 6 | 397 / **383** M (-3.4%*) / 465 / **454** M (-2.4%*), 31 / **29** MB (-5.7%) | 9,457 / 9,536 M, 147 MB |
| RPC / TUI single answer, instructions | 12 | 23.96 / **24.45** M (+2.0%*) / 90.24 / **88.87** M (-1.5%*) | 21.37 / 105.49 M |
| 101 interactive tool prompts over HTTPS, final footprint | 6 | 50.8 / **49.5** MiB (-2.6%) | 85.2 MiB |
| 6,000 restored messages in RPC, final footprint | 6 | 43.0 / **37.4** MiB (-12.9%*) | 54.6 MiB |
| Post-answer idle, instructions / footprint | 12 | 1.222 / **2.203** M/s (+80.3%*) / 18.1 / **18.2** MiB (+0.6%*) | 2.689 M/s / 21.1 MiB |
| 8 Mi / 32 Mi nested edit preview, footprint at delivery | 18 | 36.7 / **36.6** (-0.3%) / 40.2 / **40.1** MiB (-0.2%*) | cannot run |
| Codemode, 4 / 20 scripts at once, instructions | 6 | 50,846 / **51,008** (+0.3%) / 253,335 / **253,473** M (+0.1%) | 50,799 M / stops (0 of 6) |
| grep tool, 7 searches of a source tree in `pi -p`, instructions | 12 | 23,685 / **9,209** M (-61.1%*) | 23,630 M |
| Large tree, grep `function` / find `readme*` in `pi -p`, instructions | 12 | 769 / **784** M (+1.9%*) / 1,603 / **1,619** M (+1.0%*) | 1,853 / 1,713 M |
| Editor, 1,000-line prompt: key at the end / in the middle, instructions | 6 | 11.53 / **1.47** (-87.3%*) / 11.34 / **1.29** M (-88.6%*) | 11.87 / 11.67 M |
| `/quit` in a new session, keypress to exit | 6 | 55.5 / **3.1** ms (-94.4%*) | 55.2 ms |
| `/quit` after resuming 2,292 entries, instructions | 5 | 5,977 / **1,025** M (-82.8%*) | 3,505 M |
| Per model turn, RPC, at 1,000 / 4,000 turns, instructions | 8 | 49.74 / **38.88** (-21.8%*) / 126.05 / **79.49** M (-36.9%*) | 80.49 / 226.80 M |
| Per model turn, fullscreen, at 1,000 / 4,000 turns, instructions | 8 | 62.67 / **50.19** (-19.9%*) / 139.95 / **91.32** M (-34.7%*) | 117.15 / 279.52 M |
| Long session (100 prompts, 500 turns), own footprint at prompt 100 / 12 s later | 4 | 44.6 / **40.3** (-9.7%, p 0.11) / 36.2 / **30.1** MiB (-17.1%*) | 56.2 / 46.3 MiB |
| `opensec-pi-todo`, 50 prompts, instructions per prompt (prompts 41-50) / own footprint: as published | 5 | 271.4 / **269.9** M (-0.6%) / 51.8 / **49.8** MB (-3.9%) | 316.8 M / 62.2 MB |
| same, the copy declaring read-only messages | 5 / 10 | 275.8 / **131.8** M (-52.2%*) / 51.8 / **32.7** MB (-36.9%*) | |
| (1.4.9 with no extension, for reference) | 5 | **114.5** M / **24.3** MB | |
| Extensions (both), start 1 / 2 / 3 in a new home, instructions | 8 | 580 / **572** (-1.3%) / 416 / **1,644** (+295%*) / 417 / **322** M (-22.8%*) | 733 / 640 / 640 M |
| Extensions, start 1 / 2 / 3, peak footprint | 8 | 39.8 / **40.1** (+0.8%) / 31.6 / **44.3** (+40%*) / 31.8 / **31.0** MB (-2.4%*) | 42.2 / 40.0 / 40.0 MB |
| Search corpus, Pi-Bolt repo (83 calls), warm / fresh process, instructions per call (geometric mean of the ratio) | 83 | **0.12x** / **0.54x** of 1.4.1 (p < 0.001) | 1.4.9: 0.12x / 0.53x of 1.0.0 |
| Search corpus, Pi-Bolt repo, all 83 calls (sum of the per-call medians), warm / fresh, instructions | 83 | 588 / **107** G / 622 / **166** G | 582 / 618 G |

Every search result of 1.4.9 is the same as 1.4.1's (83 of 83, warm and fresh); 1.0.0's differ on 8 of 83 as on Linux. The
"own footprint" of `long_session.py` is the process's physical footprint on macOS.

## Builds

| Build | What | SHA-256 |
|---|---|---|
| 1.0.0, Linux | `pi-bolt-linux-x64.tar.xz` from [bolt-v1.0.0](https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.0.0), as in its `SHA256SUMS` (this archive has no `pi-start`: started with `pi`) | `ee5a1013df3fefcfcd0c248549fa9eae589cf786b9fcf0c5bb627c55da63e321` |
| | its `pi` | `61376e4e6794fdd2f93e6cb51f31c0381f836c1afa1ababe747cc3eeb772dcea` |
| 1.0.0, macOS | `pi-bolt-darwin-arm64.tar.xz` from bolt-v1.0.0, as in its `SHA256SUMS` (this archive has no `libsystem/`) | `6d60b73bea6dbe621c0f64cf4f93bab6efe948ef7cde62ffd9009c1481c1162c` |
| | its `pi-bin` | `f42d467f5e6cae8a728e79e1e2c49e1c8db0196b6e7958e10414595398d15492` |
| 1.4.1, Linux | `pi-bolt-linux-x64.tar.xz` from [bolt-v1.4.1](https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.4.1), as in its `SHA256SUMS`; started with its `pi-start` | `9afc9a6e8312ce33b1f871aa2c24cb1b5b386dfa8a55fc0789a195d9ed2647b3` |
| | its `pi` / `pi-start` | `e04e735cabf5254c070b1ae21227d1990560d49959e406b950b9e2e64d5c4a47` / `ff19443d7fa2cf9db92b5894b8fc2e371334db210342e35d74aaf95e0d7eaee5` |
| 1.4.1, macOS | `pi-bolt-darwin-arm64.tar.xz` from bolt-v1.4.1, as in its `SHA256SUMS` | `21f41b252c91fb767ef1720968e0d2aa3cf4f252bb369baebb698e6004af53f7` |
| | its `pi-bin` | `59bbe7c65418e12ce9ba533efd9a78e6c5bfe37146feb282b7210c54a1e506f9` |
| 1.4.9 runtime, Linux | `pi-bolt-runtime-linux-x64.tar.gz` from the draft of bolt-v1.4.9 | `27ab23b93b7c8b3249d092b80ad9bdff57ccb6382254d6ab4b77de8a05675a81` |
| | its `bun` | `1c3825496529954bf8988f4290868ffee4f461a741e685b38dae67c9fbe80012` |
| 1.4.9 runtime, macOS | `pi-bolt-runtime-darwin-arm64.tar.gz` from the draft of bolt-v1.4.9 | `fad8dd9f8b0eb6178133d1a639c9fb85bbf3fc9750c00c5020cd3db5bc2d9445` |
| | its `bun` | `21be55d76ba792eade569bd90257fd58726dc447c5f6236e8d101ae4bd711f32` |
| 1.4.9, Linux | built `pi` / `pi-start` | `f3a53472f9f71d05927fce8a24eb9568806f78d1f997b55a44aa292151d4db0a` / `64aea6c263b7b3362bd47c40b5f058f70b10e0df2cee1b3accee70d13af41636` |
| 1.4.9, macOS | built `pi-bin` (with its `libsystem/` shim, 483 imports) / `pi` | `7cdd33c5eddc4d1c3ee724392720cf93eb5caa5dc74988221f984035f34fee92` / `726302beb241723a8b3e523ffb3171707fc1d3db8ccd8e63ff7a3f1c69bfa6d1` |

**The runtimes.** Both archives verify with `gh attestation verify <file> -R opensec-git/Pi-Bolt --signer-workflow
opensec-git/Pi-Bolt/.github/workflows/runtime.yml` (exit 0; [run 49013749791](https://github.com/opensec-git/Pi-Bolt/actions/runs/49013749791):
the `runtime` workflow from `pi-bolt`, which checked out `905a147a6` of `release/1.4.9`). Their engine stamp is
`3154ff030b7855d8`: the glibc and macOS runtime archives carry no `RUNTIME_STAMP` file (only the musl one does), so the stamp is
`scripts/runtime-stamp.sh` at `905a147a6`, which is the same at `4331bd2ee` (between them only a test and the heap order changed,
none of which the stamp covers). `bun --revision` reads `1.4.3-canary.1+642f5d914` (the `pi-bolt` commit the workflow ran from).

**1.4.9** is `release/1.4.9` at `4331bd2ee` ("Windows heap order for Pi 1.10.0", the commit the release builds with; it landed
before these builds were made, so they have it): `scripts/build-pi.sh` with its defaults (JIT off, native CPU, profile
`profiles/pi-1.10.0`), as `release.yml` builds the default archives, with `PIBOLT_RUNTIME_STAMP=3154ff030b7855d8` as the release
workflow passes it, on the output of `npm run build:offline` at the same tree, `--kit` alongside. Both print `1.10.0 (Pi-Bolt
1.4.9, <platform>, JIT off)` and carry the stamp. On Linux (Node 22, which cannot run the TypeScript build) the tree is `git
archive 4331bd2ee` with the Mac's `dist/` folders and generated catalog modules copied in, as in the 1.4.1 and 1.4.2 rounds, and
`node_modules` hard-linked from the 1.4.2 round's `npm ci --ignore-scripts` (private npm cache) of the same, byte-identical
`package-lock.json`; the macOS extended-attribute files (`._*`) that `tar` carried over were deleted before the build. The macOS
build's `TMPDIR` was a plain folder; its `libsystem/` shim was made.

## Hosts

- Linux: AMD EPYC 9355P (64 threads, 123 GB), Linux 7.0, shared with other users. No hardware counters on this host.
- macOS: Apple M5 (10 cores, 16 GB), macOS 27.2, AC power, shared with other work. The archives, builds and trees were on an
  external SSD; `TERM_PROGRAM` was unset (Apple Terminal's first-Enter cost left out, as in the 1.4.1 and 1.4.2 rounds).

## Method

The method of the last combined round, [../2026-12-13-1.4.2](../2026-12-13-1.4.2), with 1.0.0 as a third build:

- [measure.sh](measure.sh): the 1.4.2 round's (the standard rows of [../2026-12-10-1.4.1/measure.sh](../2026-12-10-1.4.1/measure.sh),
  with its drivers, plus the restored-messages, grep and large-tree steps), changed to take three builds, which it orders as the
  three-build rounds did ([../2026-11-28-1.3.2/measure.sh](../2026-11-28-1.3.2/measure.sh)): each driver that takes the order from
  the command line runs once per rotation, benchmark.py 4 runs per rotation, the 60,000-character answer and the resume once per
  order of the six. One more change: `PREVIEW_SKIP` leaves a build out of the nested edit preview, whose driver subscribes to a
  subagent over RPC (`subagent_subscribe`): 1.0.0 answers that command with an error, and the first pass stopped there. That
  row was measured for 1.4.1 and 1.4.9 only, in the two-build orders ([linux-preview](linux-preview), [mac-preview](mac-preview));
  `summarize.py` was taught to show a build with no runs in a row as `-`.
- `GREP_TREE`: `packages/` of the repository (4,150 files); `BIG_TREE`: the repository's `node_modules` without `.git`/`.gitignore`
  (38,391 files); search trees: Pi-Bolt's repository (48,384 files) and the Linux kernel (97,325 files). All are the 1.4.2 round's
  trees (hard links on Linux, copied to the Mac). Extensions: `opensec-pi-subagents` 0.20.12 and `opensec-pi-todo` 2.13.1, the
  unpacked npm packages. benchmark.py runs every `pi -p` of a row in one home after two warm-up runs, so in the row with the
  extensions 1.4.9 starts with their bytecode made, as a user's later starts do; starts in a new home are the extensions start
  row below.
- The added rows ([scripts/linux-run-extras.sh](scripts/linux-run-extras.sh), [scripts/mac-run-extras.sh](scripts/mac-run-extras.sh)),
  builds interleaved, order rotating through the six orders:
  - editor keys in 1,000- and 3,000-line prompts (`bench/editor_keys.py`, 6 runs per build; macOS 1,000 lines, the 1.4.2 round's
    reason: 1.4.1 with 3,000 lines dead-locks with the driver there);
  - `/quit` in a new session and after resuming 2,292 entries (`../2026-12-12-cpu/drivers/resume_quit.py`, fullscreen; 12 runs,
    macOS 6);
  - per-turn cost at 1,000 and 4,000 turns already in the session (`bench/turn_cost.py --pace-ms 2`, RPC, regular TUI and
    fullscreen on Linux, RPC and fullscreen on macOS; 4 measured prompts of 5 model turns per run);
  - the long session (`bench/memory/account.py --scenario long --prompts 100 --every 20`: 100 prompts, 500 model turns; 6 runs,
    macOS 4);
  - `opensec-pi-todo` over 50 prompts (`bench/long_session.py --prompts 50 --every 10 --package DIR`, 5 sessions per variant):
    as published (it declares nothing), a copy declaring read-only messages (`"pi": {"messages": "read-only"}` added to its
    `package.json`, [scripts/make-readonly-copy.sh](scripts/make-readonly-copy.sh); nothing else differs), and no extension;
    1.4.1 with the declared copy in the rechecks;
  - the extensions' start: `pi -p` with both extensions, three starts in a row in a new home ([scripts/ext_starts.py](scripts/ext_starts.py),
    the engine round's `ext_cold.py`; 12 runs, macOS 8): 1.4.9 notes the extensions' files on the first start, makes their
    bytecode at the end of the second, and takes it from the third;
  - the search corpus (`bench/search_bench.py`, `bench/search-corpus/`: 83 calls on Pi-Bolt's repository, 26 on the Linux kernel):
    warm (each call 3 times in a row; the repeated calls), cold (Linux: the tree's page cache dropped with `posix_fadvise` before
    each step) and fresh (each call in a new process); macOS: the Pi-Bolt repository, warm and fresh. The 1.4.2 round's third
    reference build (Pi running rg) was not measured; 1.0.0 is the third build;
  - Linux, 1.4.1 and 1.4.9: memory during and after a corpus ([scripts/search_memory.py](scripts/search_memory.py), 6 runs).
- Rechecks of rows slower than 1.4.1 ([scripts/linux-recheck.sh](scripts/linux-recheck.sh), [scripts/mac-recheck.sh](scripts/mac-recheck.sh)).
- Correctness smoke of the 1.4.9 builds: `tests/pi/run.sh` (Linux and macOS), `tests/pi/compile.py` with the build's kit and
  runtime (Linux).

## Slower than 1.4.1 beyond noise (more than 3%, p < 0.05, after the rechecks)

1. **Post-answer idle CPU.** Linux 0.490 -> 0.886 ms/s over the row's 15 s (+81%, n = 12), with idle private memory 14.6 -> 13.8
   MiB (-5.2%); macOS 1.22 -> 2.20 M instructions/s (+80%). Recheck over 60 s ([linux-recheck/idle60.txt](linux-recheck/idle60.txt),
   [mac-recheck/idle60.txt](mac-recheck/idle60.txt), 6 runs per build): Linux 0.144 -> 0.230 ms/s, macOS 0.298 -> 0.544 M/s. The
   extra is the same amount in either window (Linux about 6 ms of CPU per 15 s and 5 ms per 60 s; macOS 15 M instructions in
   both): a one-off cost per quiet period after work, not a steady rate. It is the engine change "the first idle full collection
   after work is no longer skipped for a small heap" (1.4.9's notes; the 1.4.2 round's item 1): one collection when Pi goes quiet,
   which leaves less memory held while idle (Linux 13.6 -> 12.9 MiB at the end of the 60 s).
2. **Large tree, find `readme*` in a fresh `pi -p`** (38,391 files): Linux elapsed 56.2 -> 58.4 ms (+3.8%, n = 24, p < 0.001),
   CPU 101.0 -> 102.9 ms (+2.0%); and **grep `function` (limit 100), peak private memory** 29.5 -> 30.8 MiB (+4.6%, n = 24; its
   CPU -1.8%, elapsed -1.2%) ([linux-recheck/bigtree.jsonl](linux-recheck/bigtree.jsonl)). macOS: instructions +1.0% (find) and
   +1.9% (grep). This is what the pre-release round left: a folder's first walk keeps its paths while it runs, so that the next
   search of the folder can reuse the walk (that round: "~2% CPU / instructions remain", "+1.5 MiB of peak memory").
3. **Memory while the search workers run** (Linux, one `pi -p` replaying a corpus): kernel corpus peak 509 -> 703 MiB (+38%),
   12 s after the last call 46 -> 88 MiB, 35 s after 27.1 -> 31.6 MiB (+4.5 MiB); Pi-Bolt repository corpus peak 270 -> 323 MiB
   (+20%), level 35 s after (24.9 -> 25.6 MiB, p 0.94). The calls take 14.7 -> 3.5 s and 21.7 -> 1.6 s. The peak is the files
   read by the four workers' realms (the pre-release round: level with the 1.4.2 candidate, not lowered by its fixes). Threads:
   1 s after the last call 1.4.9 has the 4 `Worker` threads; at 35 s they are gone, and the higher count (44.5 against 28) is
   Bun's thread pool, which grew to 41 threads during the calls (1.4.1: 26) and keeps them idle
   ([linux-recheck/search-memory-threads.jsonl](linux-recheck/search-memory-threads.jsonl), threads by name).
4. **The second start with extensions in a new home**: Linux CPU 69.7 -> 205.5 ms, peak private memory 28.3 -> 41.9 MB; macOS
   416 -> 1,644 M instructions, once. That start makes the extensions' bytecode at exit (by design: a one-off run makes none);
   every start after it is 22% cheaper (Linux 70.6 -> 54.9 ms, macOS 417 -> 322 M), and the first start is level or cheaper.

Nothing else is slower than 1.4.1 beyond 3%. Rows that looked slower and are not: macOS RPC single answer, +2.0% instructions
(p < 0.001, below 3%); Linux large-tree grep elapsed +3.0% (p 0.069; recheck, 24 runs: -1.2%); macOS linear tree search +23%
CPU per keystroke (a time on the loaded M5, p 0.17; Linux -3.6%). `opensec-pi-todo` as published (it declares nothing) costs
what it cost on 1.4.1 (Linux +2.8%, p 0.84; macOS -0.6%).

Against 1.0.0 (for the 1.0.0 comparison): RPC single answer, Linux CPU 4.25 -> 4.80 ms (+13%), macOS 21.4 -> 24.5 M instructions
(+14%), already so in 1.4.1 (4.71 ms, 24.0 M); macOS `/quit` in a new session 7 -> 9 M instructions (+2 M; keypress to exit 55 ->
3 ms); the second start with extensions (item 4). 1.0.0 cannot run the nested edit preview (no `subagent_subscribe` over RPC) and
stops with 20 codemode scripts at once (0 of 6 runs, as the 1.3.2 notes report for builds before 1.3.2). 1.0.0's search results
differ from 1.4.1's and 1.4.9's on 8 of 83 and 5 of 26 calls (see above).

## Correctness smoke (1.4.9 builds)

| Check | Result |
|---|---|
| `tests/pi/run.sh` on the Linux build | 24 PASS, exit 0 ([linux-smoke](linux-smoke)) |
| `tests/pi/compile.py` (the Linux build, its kit and the CI runtime) | 56 PASS, "compile: all passed", exit 0 |
| `tests/pi/run.sh` on the macOS build | 24 PASS, exit 0 ([mac-recheck/tests-pi-run.txt](mac-recheck/tests-pi-run.txt)) |

## Notes

- The first `measure.sh` pass on both hosts stopped at the nested edit preview (1.0.0, above); the steps after it (grep, large
  tree, codemode, standard) were run as a second pass into the same folders, and the preview without 1.0.0 into
  `linux-preview/` and `mac-preview/` (`progress.txt` shows both passes).
- Linux editor keys: one run of the 3,000-line prompt stopped when 1.0.0 did not echo a key in time (`editor-keys.txt`); that
  round's 1.4.9 3,000-line run did not take place, so 1.4.9 and 1.0.0 have 5 runs there, 1.4.1 6.
- `opensec-pi-todo`: the declared copy's 1.4.9 column has 10 sessions, 5 from the added rows and 5 from the rechecks, where 1.4.1
  ran the same copy (1.4.1 has no such declaration and costs what it costs undeclared). The 1.4.2 round's `summarize_extras.py`
  recorded no result for the warm search rows, so its warm "same results" column compared nothing; fixed here (results are
  compared on every condition).
- Linux load during the runs: 2.5 to 20 (one-minute average); macOS: 2 to 34 (`progress.txt` of each folder).

## Files

- [measure.sh](measure.sh), [summarize.py](summarize.py), [scripts/](scripts): the runners, drivers added for this round and the
  summarizers (`scripts/summarize_extras.py` is the 1.4.2 round's with the extension tables added).
- [linux](linux), [mac](mac): raw `measure.sh` results (`builds.txt`, `progress.txt`); [linux-preview](linux-preview),
  [mac-preview](mac-preview): the nested edit preview without 1.0.0 (its `special-preview.jsonl` is also copied into
  `linux/`/`mac/` for `summarize.py`; the get_entries and tree search rows measured again there are not used).
- [linux-extra](linux-extra), [mac-extra](mac-extra): the added rows; [linux-recheck](linux-recheck), [mac-recheck](mac-recheck):
  the rechecks and the smoke output; [linux-extra-aborted](linux-extra-aborted): the first editor round, stopped when the
  first `measure.sh` pass stopped at the nested preview (not used).
- [linux-summary.md](linux-summary.md), [mac-summary.md](mac-summary.md): `summarize.py --notes` output (1.0.0 / 1.4.1 / 1.4.9);
  [linux-extra-summary.md](linux-extra-summary.md), [mac-extra-summary.md](mac-extra-summary.md): `scripts/summarize_extras.py`
  output against 1.4.1 and against 1.0.0.

To repeat on Linux (paths as in the scripts):

```sh
NAMES=1.0.0,1.4.1,1.4.9 PREVIEW_SKIP=1.0.0 EXT=ext/opensec-pi-subagents,ext/opensec-pi-todo GREP_TREE=trees/grep \
  BIG_TREE=trees/big ./measure.sh rel100/pi-bolt-linux-x64 rel141/pi-bolt-linux-x64 out/149/pi-start linux-again
python3 summarize.py --linux linux-again --mac /none --notes
scripts/linux-run-extras.sh extra-again && python3 scripts/summarize_extras.py extra-again --base 1.4.1 --cand 1.4.9
```
