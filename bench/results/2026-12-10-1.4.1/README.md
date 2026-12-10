# Pi-Bolt 1.4.1 against the published 1.4.0

We compared the official JIT-off packages of Pi-Bolt 1.4.0 (Pi 1.7.0) with Pi-Bolt 1.4.1 (Pi 1.9.0) built from
`release/1.4.1` at `a0444b71a` on the released 1.4.0 runtimes. The two builds ran on the same host, interleaved in every
workload with the order alternating between rounds, one pass on macOS and one on Linux, both at the same time. All model
workloads used a loopback provider. Each table gives the medians of 1.4.0 and **1.4.1**, and the change of 1.4.1 from 1.4.0. A
negative change means 1.4.1 used less. A change marked * has p < 0.05 in a two-sided Mann-Whitney U test of the runs. Memory is
macOS physical footprint or Linux private dirty memory, compared within each OS. Column n is the number of runs per build.

## Builds

| Build | File | SHA-256 |
|---|---|---|
| 1.4.0, macOS | `pi-bolt-darwin-arm64.tar.xz` from [bolt-v1.4.0](https://github.com/opensec-git/Pi-Bolt/releases/tag/bolt-v1.4.0), as in its `SHA256SUMS` | `c34415fd58267cfba8f68da143a7f1ea3adce4e5b14c2ab27362e7c5dc705ac7` |
| | its `pi-bin` | `f926b0a203fa16dc495153b38b0d62fc142e8783b35d73933f625218c1a911c2` |
| 1.4.0, Linux | `pi-bolt-linux-x64.tar.xz` from bolt-v1.4.0, as in its `SHA256SUMS`; started with its `pi-start` | `7075668bb1fdeedc342f3b7a55298cfada6edadfbfa098940eb706c921bead27` |
| 1.4.1, macOS | runtime `pi-bolt-runtime-darwin-arm64.tar.gz` from the bolt-v1.4.0 release | `d1995f2479bff0b15538ecb107ff946d4e70bfdfed73f08706bb37624dc35fc4` |
| | built `pi-bin` | `313a467d8c2e374f42551fd24bdcda1e6bb8902c9e3dda11de81ac3f6906b7a8` |
| 1.4.1, Linux | runtime `pi-bolt-runtime-linux-x64.tar.gz` from the bolt-v1.4.0 release | `c79e77c95ff850b0b9d2d389d225ba69870237e75006ecc26f1bb5d589e6ffd2` |
| | built `pi` | `7f4d486eff62ee043357a1363a2a00467791ffb1f6aaad6c0c388b68da4c4b0f` |
| | built `pi-start`, which started it | `02c22cb71a9af544ca4d4f845a12e6b5597d89acb674adee9ddfa2b9ad8ee43c` |

Both 1.4.1 builds are `scripts/build-pi.sh` with its defaults (JIT off, training profile `profiles/pi-1.9.0`) at `a0444b71a`,
on the output of `npm run build:offline` at the same tree. On Linux, whose Node 22.22 cannot run the TypeScript build scripts,
the tree is `git archive` of the commit with `npm ci --ignore-scripts` run there, plus the `dist/` folders and generated catalog
modules built on the Mac from the same sources (as for the Linux training profile of this release). Both print `1.9.0 (Pi-Bolt
1.4.1, …, JIT off)`. `gh attestation verify <file> -R opensec-git/Pi-Bolt` passed for both runtimes and both 1.4.0 archives:
release.yml run 46152090179 on `bolt-v1.4.0`. The macOS runtime's `bun` is the one in this tree's `.work/runtime`
(`b7e812850a0b…`), and `scripts/runtime-stamp.sh` at `a0444b71a` gives `710691eb0ea6cd84`, the stamp of the 1.4.0 runtimes.

Hosts: an Apple M5 MacBook Air (10 cores, 16 GB) on battery power (66% to 73%, Low Power Mode off; the earlier rounds ran on
mains power), macOS 27.2, not pinned, with a 1-minute load average of 1.2 to 2.1 at the start of each step (1.5 when the pass
started) and 26 right after the codemode step, whose 20 workers raise it; an AMD EPYC 9355P (64 threads) shared with other
users, Linux 7.0, at a load average of 3 to 4.2 (19 after the codemode step). The Linux host gives no access to hardware
counters, so Linux rows have CPU time and no instructions.

## Workloads, macOS arm64

| Measurement | n | 1.4.0 | 1.4.1 | 1.4.1 vs 1.4.0 |
|---|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 13.96 | **13.84** | -0.9% |
| HEADLESS single answer · elapsed time, ms | 12 | 15.29 | **15.05** | -1.6% |
| HEADLESS single answer · client CPU, ms | 12 | 11.90 | **11.69** | -1.7%* |
| RPC single answer · elapsed time, ms | 12 | 2.92 | **2.92** | -0.0% |
| RPC single answer · client CPU, ms | 12 | 2.00 | **2.00** | +0.0% |
| RPC single answer · instructions, M | 12 | 23.54 | **23.62** | +0.4% |
| RPC single answer · final private memory, MiB | 12 | 14.1 | **14.1** | +0.0% |
| TUI single answer · elapsed time, ms | 12 | 13.19 | **12.76** | -3.2% |
| TUI single answer · client CPU, ms | 12 | 13.14 | **12.61** | -4.1% |
| TUI single answer · instructions, M | 12 | 82.87 | **82.69** | -0.2% |
| TUI single answer · final private memory, MiB | 12 | 17.9 | **17.9** | +0.0% |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 38.81 | **38.86** | +0.1% |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 19.84 | **19.83** | -0.1% |
| 101 interactive tool prompts · final private MiB | 6 | 58.40 | **57.65** | -1.3% |
| 6,000 restored messages in RPC · elapsed ms/prompt | 6 | 5.10 | **5.11** | +0.1% |
| 6,000 restored messages in RPC · client CPU ms/prompt | 6 | 2.25 | **2.25** | +0.1% |
| 6,000 restored messages in RPC · final private MiB | 6 | 49.45 | **50.75** | +2.6%* |
| Post-answer idle CPU, ms/s | 12 | 0.746 | **0.774** | +3.8% |
| Post-answer idle instructions, M/s | 12 | 1.171 | **1.159** | -1.0% |
| Post-answer idle private memory, MiB | 12 | 18.1 | **18.1** | +0.0% |

## Workloads, Linux x64

| Measurement | n | 1.4.0 | 1.4.1 | 1.4.1 vs 1.4.0 |
|---|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 17.00 | **17.06** | +0.3% |
| HEADLESS single answer · elapsed time, ms | 12 | 18.53 | **18.32** | -1.1% |
| HEADLESS single answer · client CPU, ms | 12 | 18.54 | **18.18** | -1.9% |
| RPC single answer · elapsed time, ms | 12 | 5.50 | **5.66** | +3.0% |
| RPC single answer · client CPU, ms | 12 | 4.58 | **4.55** | -0.6% |
| RPC single answer · final private memory, MiB | 12 | 10.9 | **10.9** | +0.0% |
| TUI single answer · elapsed time, ms | 12 | 12.52 | **12.57** | +0.4% |
| TUI single answer · client CPU, ms | 12 | 13.35 | **13.31** | -0.3% |
| TUI single answer · final private memory, MiB | 12 | 15.0 | **15.0** | +0.0% |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 48.95 | **49.07** | +0.2% |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 22.22 | **22.32** | +0.5% |
| 101 interactive tool prompts · final private MiB | 6 | 60.55 | **59.45** | -1.8% |
| 6,000 restored messages in RPC · elapsed ms/prompt | 6 | 7.77 | **7.64** | -1.8% |
| 6,000 restored messages in RPC · client CPU ms/prompt | 6 | 3.85 | **3.86** | +0.2% |
| 6,000 restored messages in RPC · final private MiB | 6 | 49.30 | **50.35** | +2.1% |
| Post-answer idle CPU, ms/s | 12 | 0.470 | **0.459** | -2.3% |
| Post-answer idle private memory, MiB | 12 | 14.7 | **14.7** | +0.0% |

The startup probe uses a fresh home and project for every launch and waits for the first painted keystrokes. Single-answer tests
use the same 5,000-character Markdown answer and check its digest. Headless includes launch. RPC and TUI time the answer after
readiness. The 101-prompt test replays 505 HTTPS requests per run with the same tools and system prompt. The restored-session test
seeds 6,000 text messages, warms up with three prompts, then verifies 60 answers. The idle test measures 15-second windows after a
tool-using answer and two seconds of settling.

## Special operations, macOS arm64

| Measurement | n | 1.4.0 | 1.4.1 | 1.4.1 vs 1.4.0 |
|---|---:|---:|---:|---:|
| get_entries on a 12,000-entry session, CPU ms/query | 6 | 0.0088 | **0.0086** | -3.1% |
| get_session_stats on a 12,000-entry session, CPU ms/query | 6 | 0.0084 | **0.0086** | +2.3% |
| linear session tree search, elapsed ms/keystroke | 6 | 4.21 | **4.09** | -2.8% |
| linear session tree search, client CPU ms/keystroke | 6 | 4.26 | **4.19** | -1.7% |
| branched session tree search, elapsed ms/keystroke | 6 | 1.56 | **1.51** | -3.0% |
| branched session tree search, client CPU ms/keystroke | 6 | 1.48 | **1.46** | -1.3% |
| 8 Mi characters of nested edit text, private MiB at delivery | 18 | 36.7 | **36.8** | +0.3% |
| 8 Mi characters of nested edit text, client CPU ms | 18 | 10.9 | **11.0** | +0.2% |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 18 | 18.4 | **19.2** | +3.9%* |
| 32 Mi characters of nested edit text, private MiB at delivery | 18 | 40.2 | **40.3** | +0.2%* |
| 32 Mi characters of nested edit text, client CPU ms | 18 | 25.9 | **25.8** | -0.2% |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 18 | 34.0 | **33.9** | -0.3% |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed ms | 12 | 833 | **831** | -0.3% |
| grep tool, 7 searches of a source tree in `pi -p`, client CPU ms | 12 | 3701 | **3697** | -0.1% |
| grep tool, 7 searches of a source tree in `pi -p`, instructions, M | 12 | 24300 | **24306** | +0.0% |
| Large tree, grep `function` in `pi -p`, elapsed ms | 12 | 31 | **31** | +0.0% |
| Large tree, grep `function` in `pi -p`, client CPU ms | 12 | 108 | **107** | -0.8% |
| Large tree, grep `function` in `pi -p`, instructions, M | 12 | 656 | **656** | -0.0% |
| Large tree, find `readme*` in `pi -p`, elapsed ms | 12 | 86 | **86** | -0.1% |
| Large tree, find `readme*` in `pi -p`, client CPU ms | 12 | 478 | **479** | +0.2% |
| Large tree, find `readme*` in `pi -p`, instructions, M | 12 | 2484 | **2482** | -0.1%* |

## Special operations, Linux x64

| Measurement | n | 1.4.0 | 1.4.1 | 1.4.1 vs 1.4.0 |
|---|---:|---:|---:|---:|
| get_entries on a 12,000-entry session, CPU ms/query | 6 | 0.0086 | **0.0085** | -0.8% |
| get_session_stats on a 12,000-entry session, CPU ms/query | 6 | 0.0088 | **0.0086** | -2.7% |
| linear session tree search, elapsed ms/keystroke | 6 | 3.45 | **3.47** | +0.6% |
| linear session tree search, client CPU ms/keystroke | 6 | 3.72 | **3.73** | +0.2% |
| branched session tree search, elapsed ms/keystroke | 6 | 1.01 | **1.00** | -1.0% |
| branched session tree search, client CPU ms/keystroke | 6 | 1.09 | **1.09** | -0.1% |
| 8 Mi characters of nested edit text, private MiB at delivery | 18 | 30.5 | **32.6** | +6.9%* |
| 8 Mi characters of nested edit text, client CPU ms | 18 | 18.4 | **19.3** | +5.0%* |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 18 | 19.4 | **20.2** | +4.1%* |
| 32 Mi characters of nested edit text, private MiB at delivery | 18 | 31.1 | **31.7** | +1.9%* |
| 32 Mi characters of nested edit text, client CPU ms | 18 | 35.5 | **36.0** | +1.2%* |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 18 | 43.3 | **43.2** | -0.2% |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed ms | 12 | 825 | **824** | -0.0% |
| grep tool, 7 searches of a source tree in `pi -p`, client CPU ms | 12 | 1327 | **1335** | +0.6% |
| Large tree, grep `function` in `pi -p`, elapsed ms | 12 | 30 | **31** | +0.8% |
| Large tree, grep `function` in `pi -p`, client CPU ms | 12 | 48 | **48** | +1.0% |
| Large tree, find `readme*` in `pi -p`, elapsed ms | 12 | 71 | **70** | -0.6% |
| Large tree, find `readme*` in `pi -p`, client CPU ms | 12 | 132 | **132** | -0.6% |

RPC clients ran 160 checked queries for each command per process. The entries query asks for the tail after entry 11,999. Tree
clients typed and cleared the filter eight times per process and checked the match count. The branched fixture has 1,024 leaves with
2,048 shared ancestors; the linear fixture has 12,000 messages. The preview test appends a large saved edit and measures until its
capped RPC preview and the following message arrive, and checks both. The grep row is `pi -p` with a fake model that has the
built-in `grep` tool search `packages/` of `a0444b71a` (`git archive`, 4,105 files) seven times with ordinary expressions
(`drivers/grep_tree.py`); every run checks the number of result lines (414 in both builds).

The large-tree rows are `pi -p` with a fake model that has Pi run one search with the tool's default limit
(`drivers/big_tree.py`, `drivers/fake_model_bigtree.py`): grep for `function` (limit 100) or find for `readme*` (limit 1,000). The
tree is `a0444b71a` with its `node_modules`, the built `dist/` folders and generated catalog modules, without `.git` and the
`.gitignore` files outside `node_modules`, so that both tools walk all of it: 53,979 files (macOS) and 54,010 (Linux), against
51,715 and 51,728 for the tree of 1.4.0 in the last round. The times cover the whole `pi -p`: start, the search and two model
turns. Both builds return the same lines (102 for grep, 446 for find).

## Codemode with many workers

`pi -p --tools codemode` with a fake model that makes N `codemode` calls in one turn, each a script that computes a checksum
(300,000 loop iterations in the QuickJS sandbox), with `PI_CODEMODE_MAX_WORKERS=51` so that all N run at once
(`drivers/codemode.py`, `drivers/fake_model_codemode.py`). A run counts as completed when Pi exits with 0 and all N scripts
return the expected checksum. CPU, elapsed time and peak memory cover the whole `pi -p` of the completed runs. 6 runs per build
and N.

macOS:

| Codemode, N scripts at once | Build | Completed runs | CPU ms | Elapsed ms | Peak memory MB | Instructions M |
|---|---|---:|---:|---:|---:|---:|
| N = 4 | 1.4.0 | 6 of 6 | 3986 | 1016 | 38.5 | 50085 |
| N = 4 | 1.4.1 | 6 of 6 | 3979 | 1014 | 38.9 | 50203 |
| N = 20 | 1.4.0 | 6 of 6 | 56258 | 5757 | 140.8 | 250207 |
| N = 20 | 1.4.1 | 6 of 6 | 56495 | 5765 | 140.9 | 250822 |

Linux:

| Codemode, N scripts at once | Build | Completed runs | CPU ms | Elapsed ms | Peak memory MB |
|---|---|---:|---:|---:|---:|
| N = 4 | 1.4.0 | 6 of 6 | 11145 | 2834 | 32.5 |
| N = 4 | 1.4.1 | 6 of 6 | 11073 | 2822 | 32.3 |
| N = 20 | 1.4.0 | 6 of 6 | 157512 | 7992 | 115.3 |
| N = 20 | 1.4.1 | 6 of 6 | 157606 | 8005 | 113.5 |

Pi 1.9.0 changed codemode (`codemode.inlineBudget` 0 by default, a `codemode` section in the system prompt, tool discovery shared
with `api()`); the driver needed no change: the fake model's calls and the checks are the same, and both builds complete every
run. 1.4.1 runs 0.2% more instructions with N = 4 and N = 20 on macOS, with equal CPU and elapsed time.

## Standard set

The rows of the release notes, from `benchmark.py` (3 runs in each of four orders, 12 in all), `long_answer.py` (60,000
characters at 1,200 characters a second, three times in each order) and `measure_resume.py` (three times in each order). The
typical home is `benchmark.py --home realistic`; the extensions are `opensec-pi-subagents` 0.20.12 and `opensec-pi-todo` 2.13.1
from npm, unpacked outside any checkout. Peak memory is the peak physical footprint (macOS) or peak private memory (Linux); for
resuming it is the footprint once settled. Each cell is 1.4.0 / **1.4.1**, then the change of 1.4.1 from 1.4.0.

macOS:

| | n | Instructions | CPU | Peak memory |
|---|---:|---|---|---|
| `pi --version` | 12 | 55 / **55** M (-0.5%*) | 4 / **4** ms (+0.7%) | 6 / **6** MB (+0.0%) |
| `pi -p` (5 model turns), blank home | 12 | 168 / **167** M (-0.4%*) | 16 / **15** ms (-0.9%) | 19 / **19** MB (+0.0%) |
| `pi -p`, typical home | 12 | 187 / **187** M (-0.3%*) | 17 / **17** ms (-0.9%) | 20 / **20** MB (+0.0%) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 447 / **446** M (-0.1%) | 42 / **42** ms (-0.1%) | 32 / **32** MB (-1.1%*) |
| Interactive, 5 prompts | 12 | 428 / **426** M (-0.4%*) | 79 / **79** ms (+0.9%) | 25 / **25** MB (-0.4%) |
| 60,000-character answer, per frame | 6 | 1.25 / **1.25** M (+0.4%) |  |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 397 / **401** M (+1.0%) |  | 31 / **30** MB (-0.7%) |
| Resuming, until drawing settles | 6 | 464 / **468** M (+0.8%) | 36 / **36** ms (+1.0%) |  |

Linux:

| | n | CPU | Peak memory |
|---|---:|---|---|
| `pi --version` | 12 | 4 / **4** ms (-6.8%) | 2 / **2** MB (-13.6%) |
| `pi -p` (5 model turns), blank home | 12 | 25 / **26** ms (+2.0%) | 15 / **15** MB (-2.6%) |
| `pi -p`, typical home | 12 | 27 / **27** ms (+0.5%) | 16 / **16** MB (+0.6%) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 81 / **81** ms (+0.4%) | 33 / **33** MB (-0.3%) |
| Interactive, 5 prompts | 12 | 83 / **84** ms (+1.6%) | 24 / **24** MB (-0.8%) |
| 60,000-character answer, per frame | 6 | 0.48 / **0.47** ms (-0.8%) |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 49 / **49** ms (+0.5%) | 26 / **26** MB (+0.6%) |
| Resuming, until drawing settles | 6 | 64 / **64** ms (+0.6%) |  |

In the interactive row on macOS, instructions and peak footprint come from the 10 (1.4.0) and 8 (1.4.1) of 12 runs per build in
which the harness read them at exit.

## Compared with 1.4.0

Better with p < 0.05, all below 2%: macOS headless answer CPU -1.7%; macOS instructions of `pi --version` -0.5%, `pi -p` -0.4%
(blank home) and -0.3% (typical home), interactive -0.4%, large-tree find -0.1%; macOS peak footprint with extensions -1.1%.

Worse with p < 0.05 and more than 3%, and run again with more rounds ([mac-followup](mac-followup),
[linux-followup](linux-followup)):

- **Linux, 8 Mi characters of nested edit text**: private memory at delivery 30.5 → 32.6 MiB (+6.9%, n=18, p < 0.001), CPU 18.4
  → 19.3 ms (+5.0%, p < 0.001), elapsed 19.4 → 20.2 ms (+4.1%, p < 0.001). Follow-up, 24 runs: +6.9% memory, +4.9% CPU, +4.2%
  elapsed (all p < 0.001); peak memory equal (113.5 MiB). With 32 Mi characters: memory +1.9%, CPU +1.0%, elapsed +0.7%.
  It is not the training profile: two more builds of the same 1.4.1 tree, one with `profiles/pi-1.9.0` as it was before
  `a0444b71a` (the Windows heap order) and one with 1.4.0's `profiles/pi-1.7.0`, give the same +6.7% memory and +4.5 to +4.7%
  CPU. It is not the preview's code: `core/subagent-stream.ts` (Pi-Bolt's own), the modules it imports other than types,
  `modes/rpc/` and `modes/json-event.ts` are unchanged between `bolt-v1.4.0` and `a0444b71a`, and `v1.7.0..v1.9.0` upstream
  changes none of them. It is not the starting point: before the edit is appended, both processes hold 8.6 MiB and have used 15.7 / 15.8 ms CPU
  (`drivers/nested_baseline.py`, 12 pairs, `linux-followup/nested-baseline.jsonl`); the 2.1 MiB and 1.4 ms come while the 8 MiB
  line is read, parsed, capped and sent. It is not a different collection: with `BUN_JSC_logGC=1` both builds run one eden
  collection during the preview, from 8.7 MB of heap, in 4 runs each (`drivers/nested_gclog.py`, `linux-followup/gclogs/`);
  runs that end at 30.4 to 30.5 MiB (1.4.0) and at 32.6 MiB (1.4.1) leave the same 10.0 MB of heap after it. So the extra
  memory is outside the JavaScript heap (most likely allocator pages for the read buffer and the strings), and 1.4.0 can reach
  it too (one of its runs ended at 32.3 MiB, one at 31.7 in the main pass); it comes with the 1.4.1 sources (Pi 1.8.0, 1.9.0
  and the merge follow-ups), and which change moves it was not found. macOS shows no such change (memory +0.3%, CPU +0.6% in
  the follow-up).
- **macOS, 8 Mi characters of nested edit text, elapsed time**: 18.4 → 19.2 ms (+3.9%, n=18, p=0.009) with equal CPU (+0.2%);
  follow-up, 24 runs: 19.2 → 19.2 ms (-0.1%, p=0.88). Noise.

Worse with p < 0.05 by less than 3%: macOS 6,000 restored messages final private memory 49.5 → 50.8 MiB (+2.6%), Linux 32 Mi
preview memory +1.9% and CPU +1.2%, macOS 32 Mi preview memory +0.2%, macOS codemode N = 4 peak memory 38.5 → 38.9 MB (+1.0%).

More than 3% above 1.4.0 without p < 0.05: macOS idle CPU 0.746 → 0.774 ms/s (+3.8%, p=0.42; idle instructions -1.0%), Linux
RPC answer elapsed +3.0% (p=0.08; CPU -0.6%).

## Notes

- This round has two builds where the 2026-11-28 rounds had three. `measure.sh` takes two; the drivers that take the order from
  the command line run three times (A B, B A, A B) and reverse the order every other round themselves, so each build has the
  same number of runs as before; `benchmark.py`, which keeps the order it is given, runs four times with 3 runs each in
  alternating order; `long_answer.py` and `measure_resume.py` run three times in each order. `summarize.py` takes two or three
  builds (the last is the candidate) and its follow-up table has the preview rows. The drivers are those of the 1.4.0 round
  plus `nested_baseline.py` and `nested_gclog.py` (the follow-up's diagnostics); none had to change for Pi 1.9.0.
- 1.4.0 here is the release archive built by CI, where the 1.4.0 round measured a local build of `337a9d614`.
- The macOS TUI single answer measures about 83 M instructions and the interactive row about 427 M, as in the 1.3.2 comparison,
  not the 284 M and 629 M of the 1.4.0 round: the host-side shift noted there is gone.
- The 1.4.1 builds were first made at `a47c1b715`; `a0444b71a` then changed `profiles/pi-1.9.0/bytecode.order` and
  `heap-functions.txt`, which `build-pi.sh` reads on every platform, so both were built again at `a0444b71a` and all of this was
  measured on those.

## Files

- [measure.sh](measure.sh): `measure.sh A B OUT [STEP...]` runs every workload above on two builds (launchers or extracted
  archive folders) and writes the raw results to OUT. `NAMES` names the builds; `EXT=dir,dir` adds the extensions row,
  `GREP_TREE=dir` the grep row, `BIG_TREE=dir` the large-tree rows.
- [summarize.py](summarize.py): the tables above from `mac/` and `linux/`, the worse-row test, the better and not-ahead lists, the
  codemode tables and the follow-up tables; `--notes` also prints the standard set in the release notes' shape.
- [drivers](drivers): every script the measurements ran, with the fixtures and answers they read.
- [mac](mac), [linux](linux): raw results, with `builds.txt` (hosts, versions, SHA-256, load) and `progress.txt` (times and load
  of each step).
- [mac-followup](mac-followup), [linux-followup](linux-followup): the re-runs of the nested edit preview (`nested.py` four times,
  24 runs per build and size); on Linux with the two diagnostic builds, `nested-baseline.jsonl` and `gclogs/`.

To repeat, extract the 1.4.0 archive for a platform, build 1.4.1, and run from this folder with a new output folder (results are
appended):

```sh
NAMES=1.4.0,1.4.1 EXT=/tmp/ext/opensec-pi-subagents,/tmp/ext/opensec-pi-todo GREP_TREE=/tmp/grep-tree BIG_TREE=/tmp/big-tree \
  ./measure.sh 140/pi-bolt-darwin-arm64 out/pi-bolt mac-again
python3 summarize.py --mac mac-again --linux linux-again
```
