## Workloads, macOS arm64

Changes marked * have p < 0.05 (two-sided Mann-Whitney U).

| Measurement | n | 1.4.1 | candidate-ts | candidate-ts vs 1.4.1 |
|---|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 20.99 | **20.78** | -1.0% |
| HEADLESS single answer · elapsed time, ms | 12 | 26.62 | **26.74** | +0.4% |
| HEADLESS single answer · client CPU, ms | 12 | 21.63 | **22.02** | +1.8% |
| RPC single answer · elapsed time, ms | 12 | 5.55 | **6.32** | +13.8% |
| RPC single answer · client CPU, ms | 12 | 3.68 | **4.32** | +17.4% |
| RPC single answer · instructions, M | 12 | 23.94 | **24.05** | +0.5% |
| RPC single answer · final private memory, MiB | 12 | 14.1 | **14.1** | -0.4% |
| TUI single answer · elapsed time, ms | 12 | 10.99 | **10.08** | -8.3% |
| TUI single answer · client CPU, ms | 12 | 10.26 | **9.88** | -3.7% |
| TUI single answer · instructions, M | 12 | 80.95 | **81.00** | +0.1% |
| TUI single answer · final private memory, MiB | 12 | 17.8 | **17.9** | +0.6%* |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 55.24 | **49.88** | -9.7% |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 28.83 | **26.75** | -7.2% |
| 101 interactive tool prompts · final private MiB | 6 | 57.90 | **52.75** | -8.9%* |
| 6,000 restored messages in RPC · elapsed ms/prompt | 6 | 9.39 | **9.12** | -2.9% |
| 6,000 restored messages in RPC · client CPU ms/prompt | 6 | 4.38 | **4.07** | -7.1% |
| 6,000 restored messages in RPC · final private MiB | 6 | 48.20 | **43.25** | -10.3%* |
| Post-answer idle CPU, ms/s | 12 | 0.446 | **0.443** | -0.6% |
| Post-answer idle instructions, M/s | 12 | 1.513 | **1.506** | -0.4% |
| Post-answer idle private memory, MiB | 12 | 18.1 | **18.1** | -0.3% |

| Special operation | n | 1.4.1 | candidate-ts | candidate-ts vs 1.4.1 |
|---|---:|---:|---:|---:|
| get_entries on a 12,000-entry session, CPU ms/query | 6 | 0.0160 | **0.0159** | -0.1% |
| get_session_stats on a 12,000-entry session, CPU ms/query | 6 | 0.0159 | **0.0174** | +9.2% |
| linear session tree search, elapsed ms/keystroke | 6 | 3.72 | **3.78** | +1.6% |
| linear session tree search, client CPU ms/keystroke | 6 | 3.70 | **3.79** | +2.3% |
| branched session tree search, elapsed ms/keystroke | 6 | 1.23 | **1.18** | -3.6% |
| branched session tree search, client CPU ms/keystroke | 6 | 1.13 | **1.09** | -3.7% |
| 8 Mi characters of nested edit text, private MiB at delivery | 18 | 37.4 | **36.5** | -2.4%* |
| 8 Mi characters of nested edit text, client CPU ms | 18 | 20.2 | **20.6** | +1.9% |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 18 | 37.0 | **32.5** | -12.1% |
| 32 Mi characters of nested edit text, private MiB at delivery | 18 | 40.1 | **40.0** | -0.2%* |
| 32 Mi characters of nested edit text, client CPU ms | 18 | 49.1 | **49.5** | +0.9% |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 18 | 89.8 | **97.0** | +8.0% |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed ms | 12 | 3063 | **1203** | -60.7%* |
| grep tool, 7 searches of a source tree in `pi -p`, client CPU ms | 12 | 3871 | **2768** | -28.5%* |
| grep tool, 7 searches of a source tree in `pi -p`, instructions, M | 12 | 24929 | **9889** | -60.3%* |
| Large tree, grep `function` in `pi -p`, elapsed ms | 12 | 89 | **84** | -5.4% |
| Large tree, grep `function` in `pi -p`, client CPU ms | 12 | 149 | **178** | +19.9%* |
| Large tree, grep `function` in `pi -p`, instructions, M | 12 | 766 | **897** | +17.0%* |
| Large tree, find `readme*` in `pi -p`, elapsed ms | 12 | 113 | **119** | +5.6% |
| Large tree, find `readme*` in `pi -p`, client CPU ms | 12 | 349 | **356** | +1.9% |
| Large tree, find `readme*` in `pi -p`, instructions, M | 12 | 1599 | **1680** | +5.1%* |

## Codemode, macOS arm64

| Codemode, N scripts at once | Build | Completed runs | CPU ms | Elapsed ms | Peak memory MB | Instructions M |
|---|---|---:|---:|---:|---:|---:|
| N = 4 | 1.4.1 | 6 of 6 | 9611 | 3098 | 38.6 | 50439 |
| N = 4 | candidate-ts | 6 of 6 | 9518 | 3291 | 38.5 | 50615 |
| N = 20 | 1.4.1 | 6 of 6 | 55208 | 14094 | 136.2 | 253578 |
| N = 20 | candidate-ts | 6 of 6 | 54471 | 14424 | 137.4 | 254484 |


## Standard set, macOS arm64

Measured on macOS on Apple silicon (an M5), 1.4.1 / **candidate-ts**, medians of 12 runs, builds interleaved:

| | n | Instructions | CPU | Peak memory |
|---|---:|---|---|---|
| `pi --version` | 12 | 60 / **59** M (-1.4%) | 16 / **16** ms (-0.3%) | 6 / **5** MB (-1.8%*) |
| `pi -p` (5 model turns), blank home | 12 | 172 / **172** M (+0.0%) | 49 / **49** ms (-0.3%) | 19 / **19** MB (-0.3%) |
| `pi -p`, typical home | 12 | 192 / **190** M (-1.0%) | 56 / **57** ms (+1.5%) | 20 / **19** MB (-1.3%*) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 419 / **414** M (-1.1%*) | 107 / **113** ms (+5.5%) | 31 / **31** MB (-1.1%*) |
| Interactive, 5 prompts | 12 | 447 / **447** M (-0.1%) | 132 / **132** ms (-0.1%) | 25 / **25** MB (-0.2%) |
| 60,000-character answer, per frame | 6 | 1.40 / **1.35** M (-3.9%) |  |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 434 / **400** M (-7.8%) |  | 29 / **29** MB (+0.2%) |
| Resuming, until drawing settles | 6 | 506 / **487** M (-3.9%) | 99 / **90** ms (-9.4%) |  |

## Standard set for the release notes, macOS arm64

Measured on macOS on Apple silicon (an M5), 1.4.1 / **candidate-ts**, medians of 12 runs, builds interleaved:

| | Instructions | CPU | Peak memory |
|---|---|---|---|
| `pi --version` | 60 / **59** M | 16 / **16** ms | 6 / **5** MB |
| `pi -p` (5 model turns), blank home | 172 / **172** M | 49 / **49** ms | 19 / **19** MB |
| `pi -p`, typical home | 192 / **190** M | 56 / **57** ms | 20 / **19** MB |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 419 / **414** M | 107 / **113** ms | 31 / **31** MB |
| Interactive, 5 prompts | 447 / **447** M | 132 / **132** ms | 25 / **25** MB |
| 60,000-character answer, per frame (6 runs) | 1.40 / **1.35** M |  |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame (6 runs) | 434 / **400** M |  | 29 / **29** MB |

## Worse beyond noise

- macOS arm64: Large tree, grep `function` in `pi -p`, client CPU ms: 1.4.1 148.6 -> candidate-ts 178.1 (+19.9%), n=12/12, p=<0.001
- macOS arm64: Large tree, grep `function` in `pi -p`, instructions, M: 1.4.1 766.4 -> candidate-ts 897 (+17.0%), n=12/12, p=<0.001
- macOS arm64: Large tree, find `readme*` in `pi -p`, instructions, M: 1.4.1 1599 -> candidate-ts 1680 (+5.1%), n=12/12, p=<0.001

## Better than the previous release

- macOS arm64: 101 interactive tool prompts · final private MiB: 1.4.1 57.9 -> candidate-ts 52.75 (-8.9%), n=6/6, p=0.020
- macOS arm64: 6,000 restored messages in RPC · final private MiB: 1.4.1 48.2 -> candidate-ts 43.25 (-10.3%), n=6/6, p=0.005
- macOS arm64: 8 Mi characters of nested edit text, private MiB at delivery: 1.4.1 37.4 -> candidate-ts 36.5 (-2.4%), n=18/18, p=0.010
- macOS arm64: 32 Mi characters of nested edit text, private MiB at delivery: 1.4.1 40.1 -> candidate-ts 40 (-0.2%), n=18/18, p=<0.001
- macOS arm64: grep tool, 7 searches of a source tree in `pi -p`, elapsed ms: 1.4.1 3063 -> candidate-ts 1203 (-60.7%), n=12/12, p=0.004
- macOS arm64: grep tool, 7 searches of a source tree in `pi -p`, client CPU ms: 1.4.1 3871 -> candidate-ts 2768 (-28.5%), n=12/12, p=<0.001
- macOS arm64: grep tool, 7 searches of a source tree in `pi -p`, instructions, M: 1.4.1 2.493e+04 -> candidate-ts 9889 (-60.3%), n=12/12, p=<0.001
- macOS arm64: `pi --version`, peak footprint: 1.4.1 5.5 -> candidate-ts 5.4 (-1.8%), n=12/12, p=0.002
- macOS arm64: `pi -p`, typical home, peak footprint: 1.4.1 19.6 -> candidate-ts 19.35 (-1.3%), n=12/12, p=<0.001
- macOS arm64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, instructions: 1.4.1 418.6 -> candidate-ts 413.9 (-1.1%), n=12/12, p=0.011
- macOS arm64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, peak footprint: 1.4.1 31.45 -> candidate-ts 31.1 (-1.1%), n=12/12, p=0.048

## Not ahead of the previous release

- macOS arm64: HEADLESS single answer · elapsed time, ms: 1.4.1 26.62 -> candidate-ts 26.74 (+0.4%), n=12/12, p=0.885
- macOS arm64: HEADLESS single answer · client CPU, ms: 1.4.1 21.63 -> candidate-ts 22.02 (+1.8%), n=12/12, p=0.707
- macOS arm64: RPC single answer · elapsed time, ms: 1.4.1 5.552 -> candidate-ts 6.318 (+13.8%), n=12/12, p=0.089
- macOS arm64: RPC single answer · client CPU, ms: 1.4.1 3.682 -> candidate-ts 4.323 (+17.4%), n=12/12, p=0.175
- macOS arm64: RPC single answer · instructions, M: 1.4.1 23.94 -> candidate-ts 24.05 (+0.5%), n=12/12, p=0.094
- macOS arm64: TUI single answer · instructions, M: 1.4.1 80.95 -> candidate-ts 81 (+0.1%), n=12/12, p=0.544
- macOS arm64: TUI single answer · final private memory, MiB: 1.4.1 17.8 -> candidate-ts 17.9 (+0.6%), n=12/12, p=0.041
- macOS arm64: get_session_stats on a 12,000-entry session, CPU ms/query: 1.4.1 0.01589 -> candidate-ts 0.01735 (+9.2%), n=6/6, p=0.066
- macOS arm64: linear session tree search, elapsed ms/keystroke: 1.4.1 3.724 -> candidate-ts 3.783 (+1.6%), n=6/6, p=0.810
- macOS arm64: linear session tree search, client CPU ms/keystroke: 1.4.1 3.7 -> candidate-ts 3.786 (+2.3%), n=6/6, p=0.810
- macOS arm64: 8 Mi characters of nested edit text, client CPU ms: 1.4.1 20.21 -> candidate-ts 20.6 (+1.9%), n=18/18, p=0.740
- macOS arm64: 32 Mi characters of nested edit text, client CPU ms: 1.4.1 49.06 -> candidate-ts 49.52 (+0.9%), n=18/18, p=0.457
- macOS arm64: 32 Mi characters of nested edit text, elapsed ms to delivery: 1.4.1 89.8 -> candidate-ts 97.03 (+8.0%), n=18/18, p=0.169
- macOS arm64: Large tree, grep `function` in `pi -p`, client CPU ms: 1.4.1 148.6 -> candidate-ts 178.1 (+19.9%), n=12/12, p=<0.001
- macOS arm64: Large tree, grep `function` in `pi -p`, instructions, M: 1.4.1 766.4 -> candidate-ts 897 (+17.0%), n=12/12, p=<0.001
- macOS arm64: Large tree, find `readme*` in `pi -p`, elapsed ms: 1.4.1 112.6 -> candidate-ts 118.9 (+5.6%), n=12/12, p=0.707
- macOS arm64: Large tree, find `readme*` in `pi -p`, client CPU ms: 1.4.1 349.1 -> candidate-ts 355.7 (+1.9%), n=12/12, p=0.544
- macOS arm64: Large tree, find `readme*` in `pi -p`, instructions, M: 1.4.1 1599 -> candidate-ts 1680 (+5.1%), n=12/12, p=<0.001
- macOS arm64: codemode N=4, elapsed: 1.4.1 3098 -> candidate-ts 3291 (+6.2%), n=6/6, p=1.000
- macOS arm64: codemode N=20, peak memory: 1.4.1 136.2 -> candidate-ts 137.4 (+0.8%), n=6/6, p=0.575
- macOS arm64: codemode N=20, elapsed: 1.4.1 1.409e+04 -> candidate-ts 1.442e+04 (+2.3%), n=6/6, p=0.936
- macOS arm64: `pi -p` (5 model turns), blank home, instructions: 1.4.1 171.7 -> candidate-ts 171.8 (+0.0%), n=12/12, p=0.885
- macOS arm64: `pi -p`, typical home, CPU: 1.4.1 56.47 -> candidate-ts 57.33 (+1.5%), n=12/12, p=0.665
- macOS arm64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, CPU: 1.4.1 107.3 -> candidate-ts 113.3 (+5.5%), n=12/12, p=0.707
- macOS arm64: resume, footprint settled: 1.4.1 28.55 -> candidate-ts 28.6 (+0.2%), n=6/6, p=0.686
