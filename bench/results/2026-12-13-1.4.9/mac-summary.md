## Workloads, macOS arm64

Changes marked * have p < 0.05 (two-sided Mann-Whitney U).

| Measurement | n | 1.0.0 | 1.4.1 | 1.4.9 | 1.4.9 vs 1.0.0 | 1.4.9 vs 1.4.1 |
|---|---:|---:|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 26.01 | 20.50 | **20.66** | -20.6%* | +0.8% |
| HEADLESS single answer · elapsed time, ms | 12 | 28.13 | 22.82 | **22.11** | -21.4%* | -3.1% |
| HEADLESS single answer · client CPU, ms | 12 | 23.65 | 18.35 | **18.04** | -23.8%* | -1.7% |
| RPC single answer · elapsed time, ms | 12 | 3.97 | 4.31 | **4.50** | +13.4%* | +4.5% |
| RPC single answer · client CPU, ms | 12 | 2.72 | 3.10 | **3.29** | +20.6%* | +6.0% |
| RPC single answer · instructions, M | 12 | 21.37 | 23.96 | **24.45** | +14.4%* | +2.0%* |
| RPC single answer · final private memory, MiB | 12 | 18.5 | 14.2 | **14.2** | -23.2%* | +0.0%* |
| TUI single answer · elapsed time, ms | 12 | 26.22 | 9.54 | **10.12** | -61.4%* | +6.0% |
| TUI single answer · client CPU, ms | 12 | 10.44 | 9.41 | **9.86** | -5.6%* | +4.7% |
| TUI single answer · instructions, M | 12 | 105.49 | 90.24 | **88.87** | -15.8%* | -1.5%* |
| TUI single answer · final private memory, MiB | 12 | 23.9 | 18.3 | **18.4** | -23.0%* | +0.5% |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 107.35 | 92.42 | **90.34** | -15.8% | -2.2% |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 57.09 | 45.69 | **43.87** | -23.2%* | -4.0% |
| 101 interactive tool prompts · final private MiB | 6 | 85.15 | 50.80 | **49.50** | -41.9%* | -2.6% |
| 6,000 restored messages in RPC · elapsed ms/prompt | 6 | 20.81 | 17.32 | **11.60** | -44.2%* | -33.0%* |
| 6,000 restored messages in RPC · client CPU ms/prompt | 6 | 10.60 | 7.28 | **3.41** | -67.8%* | -53.2%* |
| 6,000 restored messages in RPC · final private MiB | 6 | 54.60 | 42.95 | **37.40** | -31.5%* | -12.9%* |
| Post-answer idle CPU, ms/s | 12 | 0.648 | 0.376 | **0.561** | -13.3%* | +49.5%* |
| Post-answer idle instructions, M/s | 12 | 2.689 | 1.222 | **2.203** | -18.1%* | +80.3%* |
| Post-answer idle private memory, MiB | 12 | 21.1 | 18.1 | **18.2** | -13.9%* | +0.6%* |

| Special operation | n | 1.0.0 | 1.4.1 | 1.4.9 | 1.4.9 vs 1.0.0 | 1.4.9 vs 1.4.1 |
|---|---:|---:|---:|---:|---:|---:|
| get_entries on a 12,000-entry session, CPU ms/query | 6 | 0.2626 | 0.0293 | **0.0221** | -91.6%* | -24.4% |
| get_session_stats on a 12,000-entry session, CPU ms/query | 6 | 0.4690 | 0.0188 | **0.0213** | -95.5%* | +13.3% |
| linear session tree search, elapsed ms/keystroke | 6 | 5.83 | 3.00 | **3.94** | -32.5%* | +31.5% |
| linear session tree search, client CPU ms/keystroke | 6 | 6.91 | 3.02 | **3.71** | -46.3%* | +22.9% |
| branched session tree search, elapsed ms/keystroke | 6 | 57.45 | 1.50 | **1.08** | -98.1%* | -28.2% |
| branched session tree search, client CPU ms/keystroke | 6 | 56.71 | 1.30 | **0.94** | -98.3%* | -27.9% |
| 8 Mi characters of nested edit text, private MiB at delivery | 18 | - | 36.7 | **36.6** | - | -0.3% |
| 8 Mi characters of nested edit text, client CPU ms | 18 | - | 11.9 | **12.1** | - | +1.5% |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 18 | - | 20.6 | **19.7** | - | -4.5% |
| 32 Mi characters of nested edit text, private MiB at delivery | 18 | - | 40.2 | **40.1** | - | -0.2%* |
| 32 Mi characters of nested edit text, client CPU ms | 18 | - | 30.2 | **29.7** | - | -1.6% |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 18 | - | 60.1 | **52.1** | - | -13.3% |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed ms | 12 | 1313 | 1515 | **476** | -63.7%* | -68.6%* |
| grep tool, 7 searches of a source tree in `pi -p`, client CPU ms | 12 | 2955 | 3250 | **2577** | -12.8%* | -20.7%* |
| grep tool, 7 searches of a source tree in `pi -p`, instructions, M | 12 | 23630 | 23685 | **9209** | -61.0%* | -61.1%* |
| Large tree, grep `function` in `pi -p`, elapsed ms | 12 | 110 | 61 | **62** | -43.2%* | +2.5% |
| Large tree, grep `function` in `pi -p`, client CPU ms | 12 | 334 | 126 | **126** | -62.3%* | +0.3% |
| Large tree, grep `function` in `pi -p`, instructions, M | 12 | 1853 | 769 | **784** | -57.7%* | +1.9%* |
| Large tree, find `readme*` in `pi -p`, elapsed ms | 12 | 95 | 85 | **89** | -6.9%* | +3.6% |
| Large tree, find `readme*` in `pi -p`, client CPU ms | 12 | 311 | 290 | **308** | -1.1% | +6.1% |
| Large tree, find `readme*` in `pi -p`, instructions, M | 12 | 1713 | 1603 | **1619** | -5.5%* | +1.0%* |

## Codemode, macOS arm64

| Codemode, N scripts at once | Build | Completed runs | CPU ms | Elapsed ms | Peak memory MB | Instructions M |
|---|---|---:|---:|---:|---:|---:|
| N = 4 | 1.0.0 | 6 of 6 | 8718 | 2534 | 42.7 | 50799 |
| N = 4 | 1.4.1 | 6 of 6 | 8725 | 2546 | 38.5 | 50846 |
| N = 4 | 1.4.9 | 6 of 6 | 8740 | 2538 | 38.5 | 51008 |
| N = 20 | 1.0.0 | 0 of 6 | aborts (exit status -5) |  |  |  |
| N = 20 | 1.4.1 | 6 of 6 | 63090 | 9423 | 139.8 | 253335 |
| N = 20 | 1.4.9 | 6 of 6 | 65137 | 8842 | 139.4 | 253473 |


## Standard set, macOS arm64

Measured on macOS on Apple silicon (an M5), 1.0.0 / 1.4.1 / **1.4.9**, medians of 12 runs, builds interleaved:

| | n | Instructions | CPU | Peak memory |
|---|---:|---|---|---|
| `pi --version` | 12 | 87 / 55 / **54** M (-37.5%* / -1.5%) | 8 / 6 / **6** ms (-24.3% / +4.6%) | 8 / 6 / **5** MB (-32.5%* / -1.8%*) |
| `pi -p` (5 model turns), blank home | 12 | 267 / 170 / **168** M (-37.1%* / -1.3%) | 27 / 19 / **20** ms (-28.0%* / +1.0%) | 24 / 19 / **19** MB (-21.8%* / -0.5%*) |
| `pi -p`, typical home | 12 | 361 / 185 / **184** M (-49.1%* / -0.8%*) | 44 / 25 / **26** ms (-40.4%* / +7.0%) | 26 / 20 / **20** MB (-24.6%* / -0.5%*) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 626 / 410 / **314** M (-49.8%* / -23.5%*) | 97 / 67 / **55** ms (-42.9%* / -17.1%) | 40 / 32 / **31** MB (-23.1%* / -3.1%*) |
| Interactive, 5 prompts | 12 | 668 / 439 / **441** M (-34.0%* / +0.6%) | 83 / 69 / **72** ms (-13.1%* / +4.9%) | 31 / 26 / **26** MB (-17.0%* / -0.6%) |
| 60,000-character answer, per frame | 6 | 1.60 / 1.28 / **1.25** M (-21.6%* / -2.3%) |  |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 9457 / 397 / **383** M (-95.9%* / -3.4%*) |  | 147 / 31 / **29** MB (-80.4%* / -5.7%) |
| Resuming, until drawing settles | 6 | 9536 / 465 / **454** M (-95.2%* / -2.4%*) | 502 / 37 / **38** ms (-92.4%* / +4.5%) |  |

## Standard set for the release notes, macOS arm64

Measured on macOS on Apple silicon (an M5), 1.0.0 / 1.4.1 / **1.4.9**, medians of 12 runs, builds interleaved:

| | Instructions | CPU | Peak memory |
|---|---|---|---|
| `pi --version` | 87 / 55 / **54** M | 8 / 6 / **6** ms | 8 / 6 / **5** MB |
| `pi -p` (5 model turns), blank home | 267 / 170 / **168** M | 27 / 19 / **20** ms | 24 / 19 / **19** MB |
| `pi -p`, typical home | 361 / 185 / **184** M | 44 / 25 / **26** ms | 26 / 20 / **20** MB |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 626 / 410 / **314** M | 97 / 67 / **55** ms | 40 / 32 / **31** MB |
| Interactive, 5 prompts | 668 / 439 / **441** M | 83 / 69 / **72** ms | 31 / 26 / **26** MB |
| 60,000-character answer, per frame (6 runs) | 1.60 / 1.28 / **1.25** M |  |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame (6 runs) | 9457 / 397 / **383** M |  | 147 / 31 / **29** MB |

## Worse beyond noise

- macOS arm64: RPC single answer · elapsed time, ms: 1.0.0 3.968 -> 1.4.9 4.5 (+13.4%), n=12/12, p=0.002
- macOS arm64: RPC single answer · client CPU, ms: 1.0.0 2.725 -> 1.4.9 3.286 (+20.6%), n=12/12, p=0.004
- macOS arm64: RPC single answer · instructions, M: 1.0.0 21.37 -> 1.4.9 24.45 (+14.4%), n=12/12, p=<0.001
- macOS arm64: Post-answer idle CPU, ms/s: 1.4.1 0.3755 -> 1.4.9 0.5615 (+49.5%), n=12/12, p=<0.001
- macOS arm64: Post-answer idle instructions, M/s: 1.4.1 1.222 -> 1.4.9 2.203 (+80.3%), n=12/12, p=<0.001

## Better than the previous release

- macOS arm64: TUI single answer · instructions, M: 1.4.1 90.24 -> 1.4.9 88.87 (-1.5%), n=12/12, p=<0.001
- macOS arm64: 6,000 restored messages in RPC · elapsed ms/prompt: 1.4.1 17.32 -> 1.4.9 11.6 (-33.0%), n=6/6, p=0.005
- macOS arm64: 6,000 restored messages in RPC · client CPU ms/prompt: 1.4.1 7.282 -> 1.4.9 3.41 (-53.2%), n=6/6, p=0.005
- macOS arm64: 6,000 restored messages in RPC · final private MiB: 1.4.1 42.95 -> 1.4.9 37.4 (-12.9%), n=6/6, p=0.045
- macOS arm64: 32 Mi characters of nested edit text, private MiB at delivery: 1.4.1 40.2 -> 1.4.9 40.1 (-0.2%), n=18/18, p=<0.001
- macOS arm64: grep tool, 7 searches of a source tree in `pi -p`, elapsed ms: 1.4.1 1515 -> 1.4.9 476.2 (-68.6%), n=12/12, p=<0.001
- macOS arm64: grep tool, 7 searches of a source tree in `pi -p`, client CPU ms: 1.4.1 3250 -> 1.4.9 2577 (-20.7%), n=12/12, p=<0.001
- macOS arm64: grep tool, 7 searches of a source tree in `pi -p`, instructions, M: 1.4.1 2.368e+04 -> 1.4.9 9209 (-61.1%), n=12/12, p=<0.001
- macOS arm64: `pi --version`, peak footprint: 1.4.1 5.5 -> 1.4.9 5.4 (-1.8%), n=12/12, p=<0.001
- macOS arm64: `pi -p` (5 model turns), blank home, peak footprint: 1.4.1 18.8 -> 1.4.9 18.7 (-0.5%), n=12/12, p=<0.001
- macOS arm64: `pi -p`, typical home, instructions: 1.4.1 185.1 -> 1.4.9 183.6 (-0.8%), n=12/12, p=0.012
- macOS arm64: `pi -p`, typical home, peak footprint: 1.4.1 19.7 -> 1.4.9 19.6 (-0.5%), n=12/12, p=0.025
- macOS arm64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, instructions: 1.4.1 410.2 -> 1.4.9 313.9 (-23.5%), n=12/12, p=<0.001
- macOS arm64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, peak footprint: 1.4.1 31.8 -> 1.4.9 30.8 (-3.1%), n=12/12, p=<0.001
- macOS arm64: resume, instructions to the first frame: 1.4.1 397.1 -> 1.4.9 383.4 (-3.4%), n=6/6, p=0.005
- macOS arm64: resume, instructions until settled: 1.4.1 465.3 -> 1.4.9 454.3 (-2.4%), n=6/6, p=0.005

## Not ahead of the previous release

- macOS arm64: Blank-home launch to visible typing, ms: 1.4.1 20.5 -> 1.4.9 20.66 (+0.8%), n=30/30, p=0.363
- macOS arm64: RPC single answer · elapsed time, ms: 1.4.1 4.307 -> 1.4.9 4.5 (+4.5%), n=12/12, p=0.403
- macOS arm64: RPC single answer · client CPU, ms: 1.4.1 3.1 -> 1.4.9 3.286 (+6.0%), n=12/12, p=0.112
- macOS arm64: RPC single answer · instructions, M: 1.4.1 23.96 -> 1.4.9 24.45 (+2.0%), n=12/12, p=<0.001
- macOS arm64: RPC single answer · final private memory, MiB: 1.4.1 14.2 -> 1.4.9 14.2 (+0.0%), n=12/12, p=0.004
- macOS arm64: TUI single answer · elapsed time, ms: 1.4.1 9.545 -> 1.4.9 10.12 (+6.0%), n=12/12, p=0.112
- macOS arm64: TUI single answer · client CPU, ms: 1.4.1 9.414 -> 1.4.9 9.856 (+4.7%), n=12/12, p=0.126
- macOS arm64: TUI single answer · final private memory, MiB: 1.4.1 18.3 -> 1.4.9 18.4 (+0.5%), n=12/12, p=0.118
- macOS arm64: Post-answer idle CPU, ms/s: 1.4.1 0.3755 -> 1.4.9 0.5615 (+49.5%), n=12/12, p=<0.001
- macOS arm64: Post-answer idle instructions, M/s: 1.4.1 1.222 -> 1.4.9 2.203 (+80.3%), n=12/12, p=<0.001
- macOS arm64: Post-answer idle private memory, MiB: 1.4.1 18.1 -> 1.4.9 18.2 (+0.6%), n=12/12, p=0.024
- macOS arm64: get_session_stats on a 12,000-entry session, CPU ms/query: 1.4.1 0.01878 -> 1.4.9 0.02128 (+13.3%), n=6/6, p=0.471
- macOS arm64: linear session tree search, elapsed ms/keystroke: 1.4.1 2.996 -> 1.4.9 3.939 (+31.5%), n=6/6, p=0.230
- macOS arm64: linear session tree search, client CPU ms/keystroke: 1.4.1 3.02 -> 1.4.9 3.711 (+22.9%), n=6/6, p=0.173
- macOS arm64: 8 Mi characters of nested edit text, client CPU ms: 1.4.1 11.94 -> 1.4.9 12.13 (+1.5%), n=18/18, p=0.912
- macOS arm64: Large tree, grep `function` in `pi -p`, elapsed ms: 1.4.1 60.9 -> 1.4.9 62.44 (+2.5%), n=12/12, p=0.665
- macOS arm64: Large tree, grep `function` in `pi -p`, client CPU ms: 1.4.1 125.5 -> 1.4.9 125.9 (+0.3%), n=12/12, p=0.707
- macOS arm64: Large tree, grep `function` in `pi -p`, instructions, M: 1.4.1 769.3 -> 1.4.9 784.2 (+1.9%), n=12/12, p=<0.001
- macOS arm64: Large tree, find `readme*` in `pi -p`, elapsed ms: 1.4.1 85.4 -> 1.4.9 88.51 (+3.6%), n=12/12, p=0.436
- macOS arm64: Large tree, find `readme*` in `pi -p`, client CPU ms: 1.4.1 290 -> 1.4.9 307.7 (+6.1%), n=12/12, p=0.053
- macOS arm64: Large tree, find `readme*` in `pi -p`, instructions, M: 1.4.1 1603 -> 1.4.9 1619 (+1.0%), n=12/12, p=<0.001
- macOS arm64: codemode N=4, CPU: 1.4.1 8725 -> 1.4.9 8740 (+0.2%), n=6/6, p=0.936
- macOS arm64: codemode N=4, peak memory: 1.4.1 38.55 -> 1.4.9 38.55 (+0.0%), n=6/6, p=0.744
- macOS arm64: `pi --version`, CPU: 1.4.1 5.885 -> 1.4.9 6.157 (+4.6%), n=12/12, p=0.507
- macOS arm64: `pi -p` (5 model turns), blank home, CPU: 1.4.1 19.42 -> 1.4.9 19.62 (+1.0%), n=12/12, p=0.977
- macOS arm64: `pi -p`, typical home, CPU: 1.4.1 24.52 -> 1.4.9 26.24 (+7.0%), n=12/12, p=0.751
- macOS arm64: Interactive, 5 prompts, CPU: 1.4.1 69.03 -> 1.4.9 72.4 (+4.9%), n=12/12, p=0.707
- macOS arm64: Interactive, 5 prompts, instructions: 1.4.1 438.8 -> 1.4.9 441.3 (+0.6%), n=9/8, p=0.563
- macOS arm64: resume, CPU until settled: 1.4.1 36.6 -> 1.4.9 38.25 (+4.5%), n=6/6, p=1.000
