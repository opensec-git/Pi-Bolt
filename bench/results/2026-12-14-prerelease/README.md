# Pi-Bolt 1.4.2 pre-release fixes: search memory and workers, walk recording, kept-connection resend, libsystem check

Branch `fix/pre-release` (from `release/1.4.2` at `8b5f88685`). Three builds, compared interleaved:

- **1.4.1**: the published `bolt-v1.4.1` archives (`pi-bolt-linux-x64.tar.xz`, `pi-bolt-darwin-arm64.tar.xz`, SHA-256 checked
  against the release's `SHA256SUMS`).
- **base**: `release/1.4.2` (`8b5f88685`) TypeScript, built with `scripts/build-pi.sh` (JIT off) on the **released 1.4.1
  runtime** (`710691eb0ea6cd84`), not on the 1.4.2 engine: the fixes are TypeScript only.
- **new**: `fix/pre-release` TypeScript, built the same way on the same runtime.

So base and new differ only in the fixes, and neither carries the 1.4.2 engine changes. All workloads use the bench's local
fake model servers in throwaway homes.

## Results (1.4.1 / base / **new**; change of base and of new against 1.4.1)

### 1. Search memory (Linux, private dirty memory, `searchmem`, 6 runs per build; `linux/final/`)

| | kernel corpus (26 calls x 3) | Pi-Bolt repository corpus (83 calls) |
|---|---|---|
| peak during the calls | 500 / 723 / **708** MiB (+45% / **+42%**) | 251 / 328 / **347** MiB (+31% / **+38%**) |
| 1 s after the last call | 195 / 304 / **278** MiB | 57 / 99 / **87** MiB |
| 12 s after | 48 / 124 / **91** MiB | 51 / 83 / **77** MiB |
| 35 s after | 25.6 / 97.6 / **32.8** MiB (+281% / **+28%**) | 25.7 / 37.5 / **26.3** MiB (+46% / **+2%**, p 0.47) |
| time for all calls | 14.7 / 3.4 / **3.6** s | 21.7 / 1.7 / **1.7** s |

The kept walks have a budget (48 MiB estimated, least recently used first), are let go 30 s after their last use (an
unreferenced timer) and when the last session ends; the workers end after 15 s idle; both then ask for one full collection.
The run before the idle collection and the 15 s worker idle (`linux/search-memory-nogc.jsonl`) held 55.6 MiB (kernel) and
30.8 MiB (repository) at 35 s. The peak is mostly the garbage of the files read, and is level with base.

### 2. Large-tree grep with the default limit (`bigtree`, grep `function`, one search in a fresh `pi -p`)

| | 1.4.1 / base / **new** |
|---|---|
| Linux CPU (24 runs; `linux/final/`) | 60.2 / 78.8 / **62.2** ms (+31.0% / **+3.3%**); other runs of the same code: -0.1%, +0.8% |
| Linux wall | 40.2 / 45.5 / **42.9** ms (+13.4% / **+6.8%**); other runs: -2.6%, +2.1% |
| Linux peak private memory | 29.4 / 38.8 / **31.1** MiB (+32% / **+5.6%**) |
| macOS instructions (12 runs; `mac/final/`) | 771 / 904 / **781** M (+17.3% / **+1.3%**) |
| macOS peak footprint | 30.7 / 47.4 / **32.2** MiB (+54.5% / **+4.9%**) |

No worker starts: the grep searches its first 256 files (or 100 ms) in-process first and finds its 100 matches in 128.
The remaining +1.5 MiB of peak memory is the first walk being kept while it runs (item 3).

### 3. Large-tree find `readme*` (`bigtree`)

| | 1.4.1 / base / **new** |
|---|---|
| Linux CPU | 101.0 / 116.6 / **103.2** ms (+15.5% / **+2.2%**); other runs: +0.9%, +1.8%, +3.2% |
| Linux wall | 56.2 / 69.1 / **59.0** ms (+22.8% / **+5.0%**) |
| macOS instructions | 1,945 / 2,060 / **1,996** M (+5.9% / **+2.6%**) |

No `statSync` per folder during the walk: folders are stamped the first time a kept walk is to be used (it is used only if
no folder changed after the walk started, 3 s of slack for coarse timestamps; later uses compare the stamps). Keeping the
walk's entries cost the rest: kept as joined paths while the walk runs, a first walk kept only up to 16,000 entries.

### 4. Request on a kept connection the server closed (`kept`, `pi -p` with 5 model turns, 4 resets met per run)

| | base / **new** |
|---|---|
| Linux, wall per run (8 runs) | 8.17 / **0.060** s; all 5 turns answered in both (base through Pi's retry: 4 x 2 s) |
| macOS (4 runs) | 8.11 / **0.075** s |

### Search corpus (`search`; turn = tool call sent to Pi's next request; `linux-search-corpus.md`, `mac-search-corpus.md`)

| tree, condition | base / 1.4.1 | **new** / 1.4.1 | new / base (p) | same results |
|---|---:|---:|---|---|
| Pi-Bolt repo, warm (Linux) | 0.22x | **0.22x** | 0.99x (0.11) | 83 of 83 |
| Pi-Bolt repo, cold | 0.38x | **0.38x** | 1.00x (0.4) | 83 of 83 |
| Pi-Bolt repo, fresh process | 0.45x | **0.44x** | 0.97x (0.6) | 83 of 83 |
| kernel, warm | 0.22x | **0.22x** | 1.04x (0.89) | 26 of 26 |
| kernel, cold | 0.49x | **0.45x** | 0.92x (0.002) | 26 of 26 |
| kernel, fresh process | 0.55x | **0.53x** | 0.97x (0.85) | 26 of 26 |
| Pi-Bolt repo, warm, macOS instructions | 0.17x | **0.14x** | 0.84x (0.22) | 83 of 83 |
| Pi-Bolt repo, fresh, macOS instructions | 0.59x | **0.58x** | 0.97x (0.21) | 83 of 83 |

grep tool, 7 searches of `packages/` in `pi -p` (12 runs): Linux CPU 1,351 / 419 / **440** ms (new +5.1% over base, p 0.009;
-67% against 1.4.1), wall 836 / 148 / **150** ms; macOS 24,160 / 9,250 / **9,310** M instructions.

### 5. libsystem shim check (`tests/pi/libsystem.py`, macOS)

With TMPDIR through a symbolic link the old `darwin_libsystem.py` made no shim and exited 0 (the build went on); the new
one makes it (4 of 4 checks pass: plain and linked TMPDIR, a failing toolchain fails the build, an executable without the
rpath gets none). The base and new builds here, with TMPDIR on the external disk, both have `libsystem/`.

### Correctness

`tests/pi/run.sh`: 24 PASS on Linux and macOS (new). `tests/pi/compile.py` (macOS, new's kit, 1.4.1 runtime): 56 PASS.
Search corpus results identical across the three builds on every call.


## Method

- [scripts/linux-run.sh](scripts/linux-run.sh), [scripts/mac-run.sh](scripts/mac-run.sh): every step with the three builds
  interleaved, order alternating or permuted:
  - `bigtree`: `../2026-12-10-1.4.1/drivers/big_tree.py` (grep `function` with the default limit 100, and find `readme*`, in a
    fresh `pi -p`) over the 1.4.2 bench's big tree (a `node_modules` folder, 38,391 files, no ignore files), 24 rounds on
    Linux (CPU, wall, peak private memory), 12 on macOS (instructions, peak footprint).
  - `greptree`: `../2026-12-10-1.4.1/drivers/grep_tree.py`, 7 searches with the grep tool in `pi -p`, 12 rounds.
  - `search`: `bench/search_bench.py` over the search corpus (`bench/search-corpus/`: 83 calls on Pi-Bolt's repository, 26 on
    the Linux kernel), warm (each call 3 times, the repeated calls), cold (Linux: page cache dropped before each step) and
    fresh (each call in a new process), two orders; summarized with [scripts/search_corpus.py](scripts/search_corpus.py)
    (geometric mean over the steps of each build's ratio, `turn_ms` = tool call sent to Pi's next request; Wilcoxon over the
    steps; results compared as sorted lines).
  - `searchmem`: `../2026-12-13-1.4.2/scripts/search_memory.py` (one `pi -p` replays a whole corpus while a sampler reads the
    process's Private_Dirty every 5 ms; memory 1, 12 and 35 s after the last call), 6 rounds per build.
  - `kept`: [scripts/kept_connection.py](scripts/kept_connection.py): `pi -p` (5 model turns) against
    [scripts/fake_model_resets.py](scripts/fake_model_resets.py), which resets a kept-alive connection when the next request
    arrives on it (what a server closing idle connections does to a request sent as it closes).
  - Correctness: `tests/pi/run.sh` (both platforms), `tests/pi/compile.py` (macOS, with the new build's kit and the 1.4.1
    runtime), `tests/pi/libsystem.py` (macOS).
- [scripts/summarize.py](scripts/summarize.py): medians per build, change against the first build, two-sided Mann-Whitney U.
- Hosts: Linux AMD EPYC 9355P (64 threads, shared, load 3-8); macOS Apple M5 (shared, load 15-70: instructions and
  footprint are the measures there, times are not usable).

Raw data: JSON lines as the drivers print them. `linux/final/` and `mac/final/`: the branch head (`searchmem`, `bigtree`,
`tests/pi`). `linux/` and `mac/`: the search corpus, grep tool, kept-connection and first `bigtree` rows, with new built at
`dcdbc7cf9`, before the two commits that change only what happens after 15-30 s without a search (`d3e02fc23`, `5b64feffa`);
`linux/search-memory-nogc.jsonl` is that build's search memory.
