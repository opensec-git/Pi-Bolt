## Workloads, Linux x64

Changes marked * have p < 0.05 (two-sided Mann-Whitney U).

| Measurement | n | 1.0.0 | 1.4.1 | 1.4.9 | 1.4.9 vs 1.0.0 | 1.4.9 vs 1.4.1 |
|---|---:|---:|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 24.29 | 18.31 | **18.06** | -25.7%* | -1.3% |
| HEADLESS single answer · elapsed time, ms | 12 | 25.53 | 19.79 | **19.86** | -22.2%* | +0.3% |
| HEADLESS single answer · client CPU, ms | 12 | 26.07 | 19.91 | **20.07** | -23.0%* | +0.8% |
| RPC single answer · elapsed time, ms | 12 | 5.60 | 5.86 | **5.96** | +6.4%* | +1.8% |
| RPC single answer · client CPU, ms | 12 | 4.25 | 4.71 | **4.80** | +13.0%* | +1.9% |
| RPC single answer · final private memory, MiB | 12 | 15.2 | 11.1 | **11.1** | -27.0%* | +0.0% |
| TUI single answer · elapsed time, ms | 12 | 26.74 | 13.44 | **13.68** | -48.9%* | +1.8% |
| TUI single answer · client CPU, ms | 12 | 14.42 | 14.26 | **14.49** | +0.5% | +1.6% |
| TUI single answer · final private memory, MiB | 12 | 20.5 | 15.2 | **15.1** | -26.3%* | -0.7%* |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 61.92 | 49.13 | **48.01** | -22.5%* | -2.3%* |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 32.12 | 21.76 | **20.78** | -35.3%* | -4.5%* |
| 101 interactive tool prompts · final private MiB | 6 | 96.95 | 59.95 | **57.35** | -40.8%* | -4.3%* |
| 6,000 restored messages in RPC · elapsed ms/prompt | 6 | 9.80 | 7.64 | **5.87** | -40.1%* | -23.2%* |
| 6,000 restored messages in RPC · client CPU ms/prompt | 6 | 6.03 | 3.79 | **1.91** | -68.4%* | -49.7%* |
| 6,000 restored messages in RPC · final private MiB | 6 | 69.25 | 49.60 | **42.00** | -39.4%* | -15.3%* |
| Post-answer idle CPU, ms/s | 12 | 1.067 | 0.490 | **0.886** | -17.0%* | +80.6%* |
| Post-answer idle private memory, MiB | 12 | 16.4 | 14.6 | **13.8** | -15.6%* | -5.2%* |

| Special operation | n | 1.0.0 | 1.4.1 | 1.4.9 | 1.4.9 vs 1.0.0 | 1.4.9 vs 1.4.1 |
|---|---:|---:|---:|---:|---:|---:|
| get_entries on a 12,000-entry session, CPU ms/query | 6 | 0.2635 | 0.0089 | **0.0082** | -96.9%* | -7.6%* |
| get_session_stats on a 12,000-entry session, CPU ms/query | 6 | 0.3152 | 0.0084 | **0.0088** | -97.2%* | +5.1% |
| linear session tree search, elapsed ms/keystroke | 6 | 7.73 | 3.46 | **3.32** | -57.1%* | -4.0%* |
| linear session tree search, client CPU ms/keystroke | 6 | 8.39 | 3.73 | **3.59** | -57.2%* | -3.6%* |
| branched session tree search, elapsed ms/keystroke | 6 | 44.82 | 1.02 | **0.98** | -97.8%* | -3.4%* |
| branched session tree search, client CPU ms/keystroke | 6 | 44.67 | 1.09 | **1.05** | -97.6%* | -3.9%* |
| 8 Mi characters of nested edit text, private MiB at delivery | 18 | - | 30.6 | **30.1** | - | -1.8%* |
| 8 Mi characters of nested edit text, client CPU ms | 18 | - | 17.8 | **17.5** | - | -1.6% |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 18 | - | 18.6 | **18.5** | - | -0.3% |
| 32 Mi characters of nested edit text, private MiB at delivery | 18 | - | 34.9 | **34.7** | - | -0.6% |
| 32 Mi characters of nested edit text, client CPU ms | 18 | - | 34.5 | **34.4** | - | -0.3% |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 18 | - | 40.2 | **40.0** | - | -0.5% |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed ms | 12 | 815 | 840 | **150** | -81.6%* | -82.1%* |
| grep tool, 7 searches of a source tree in `pi -p`, client CPU ms | 12 | 1195 | 1352 | **437** | -63.4%* | -67.6%* |
| Large tree, grep `function` in `pi -p`, elapsed ms | 12 | 70 | 39 | **41** | -42.0%* | +3.0% |
| Large tree, grep `function` in `pi -p`, client CPU ms | 12 | 117 | 61 | **60** | -48.9%* | -1.8% |
| Large tree, find `readme*` in `pi -p`, elapsed ms | 12 | 59 | 56 | **58** | -1.9% | +3.3%* |
| Large tree, find `readme*` in `pi -p`, client CPU ms | 12 | 108 | 101 | **102** | -5.5%* | +1.4%* |

## Codemode, Linux x64

| Codemode, N scripts at once | Build | Completed runs | CPU ms | Elapsed ms | Peak memory MB |
|---|---|---:|---:|---:|---:|
| N = 4 | 1.0.0 | 6 of 6 | 11151 | 2846 | 36.7 |
| N = 4 | 1.4.1 | 6 of 6 | 11209 | 2850 | 32.7 |
| N = 4 | 1.4.9 | 6 of 6 | 11203 | 2842 | 32.6 |
| N = 20 | 1.0.0 | 0 of 6 | aborts (exit status -6) |  |  |
| N = 20 | 1.4.1 | 6 of 6 | 158142 | 8019 | 116.5 |
| N = 20 | 1.4.9 | 6 of 6 | 158784 | 8067 | 116.8 |


## Standard set, Linux x64

Measured on Linux x86-64 (an AMD EPYC 9355P, shared with other work), 1.0.0 / 1.4.1 / **1.4.9**, medians of 12 runs, builds interleaved:

| | n | CPU | Peak memory |
|---|---:|---|---|
| `pi --version` | 12 | 6 / 4 / **4** ms (-39.0%* / -5.5%) | 5 / 2 / **2** MB (-58.0%* / -4.5%) |
| `pi -p` (5 model turns), blank home | 12 | 36 / 27 / **26** ms (-28.3%* / -2.1%) | 21 / 15 / **15** MB (-27.7%* / -1.7%) |
| `pi -p`, typical home | 12 | 42 / 27 / **27** ms (-36.2%* / -1.0%) | 23 / 16 / **16** MB (-32.5%* / -0.9%*) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 91 / 68 / **55** ms (-39.8%* / -19.6%*) | 40 / 28 / **28** MB (-31.0%* / -2.1%*) |
| Interactive, 5 prompts | 12 | 109 / 85 / **84** ms (-22.4%* / -0.8%) | 33 / 24 / **24** MB (-28.7%* / +0.8%) |
| 60,000-character answer, per frame | 6 | 0.47 / 0.48 / **0.47** ms (+0.4% / -0.8%) |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 979 / 49 / **49** ms (-95.0%* / -0.9%) | 128 / 26 / **25** MB (-80.3%* / -4.9%*) |
| Resuming, until drawing settles | 6 | 1009 / 64 / **62** ms (-93.9%* / -3.8%*) |  |

## Standard set for the release notes, Linux x64

Measured on Linux x86-64 (an AMD EPYC 9355P, shared with other work), 1.0.0 / 1.4.1 / **1.4.9**, medians of 12 runs, builds interleaved:

| | CPU | Peak memory |
|---|---|---|
| `pi --version` | 6 / 4 / **4** ms | 5 / 2 / **2** MB |
| `pi -p` (5 model turns), blank home | 36 / 27 / **26** ms | 21 / 15 / **15** MB |
| `pi -p`, typical home | 42 / 27 / **27** ms | 23 / 16 / **16** MB |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 91 / 68 / **55** ms | 40 / 28 / **28** MB |
| Interactive, 5 prompts | 109 / 85 / **84** ms | 33 / 24 / **24** MB |
| 60,000-character answer, per frame (6 runs) | 0.47 / 0.48 / **0.47** ms |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame (6 runs) | 979 / 49 / **49** ms | 128 / 26 / **25** MB |

## Worse beyond noise

- Linux x64: RPC single answer · elapsed time, ms: 1.0.0 5.604 -> 1.4.9 5.962 (+6.4%), n=12/12, p=<0.001
- Linux x64: RPC single answer · client CPU, ms: 1.0.0 4.247 -> 1.4.9 4.8 (+13.0%), n=12/12, p=<0.001
- Linux x64: Post-answer idle CPU, ms/s: 1.4.1 0.4905 -> 1.4.9 0.886 (+80.6%), n=12/12, p=<0.001
- Linux x64: Large tree, find `readme*` in `pi -p`, elapsed ms: 1.4.1 56.48 -> 1.4.9 58.32 (+3.3%), n=12/12, p=<0.001

## Better than the previous release

- Linux x64: TUI single answer · final private memory, MiB: 1.4.1 15.2 -> 1.4.9 15.1 (-0.7%), n=12/12, p=0.013
- Linux x64: 101 interactive tool prompts · elapsed ms/prompt: 1.4.1 49.13 -> 1.4.9 48.01 (-2.3%), n=6/6, p=0.013
- Linux x64: 101 interactive tool prompts · client CPU ms/prompt: 1.4.1 21.76 -> 1.4.9 20.78 (-4.5%), n=6/6, p=0.005
- Linux x64: 101 interactive tool prompts · final private MiB: 1.4.1 59.95 -> 1.4.9 57.35 (-4.3%), n=6/6, p=0.005
- Linux x64: 6,000 restored messages in RPC · elapsed ms/prompt: 1.4.1 7.643 -> 1.4.9 5.87 (-23.2%), n=6/6, p=0.005
- Linux x64: 6,000 restored messages in RPC · client CPU ms/prompt: 1.4.1 3.786 -> 1.4.9 1.906 (-49.7%), n=6/6, p=0.005
- Linux x64: 6,000 restored messages in RPC · final private MiB: 1.4.1 49.6 -> 1.4.9 42 (-15.3%), n=6/6, p=0.005
- Linux x64: Post-answer idle private memory, MiB: 1.4.1 14.55 -> 1.4.9 13.8 (-5.2%), n=12/12, p=<0.001
- Linux x64: get_entries on a 12,000-entry session, CPU ms/query: 1.4.1 0.008918 -> 1.4.9 0.008236 (-7.6%), n=6/6, p=0.045
- Linux x64: linear session tree search, elapsed ms/keystroke: 1.4.1 3.455 -> 1.4.9 3.317 (-4.0%), n=6/6, p=0.005
- Linux x64: linear session tree search, client CPU ms/keystroke: 1.4.1 3.726 -> 1.4.9 3.593 (-3.6%), n=6/6, p=0.013
- Linux x64: branched session tree search, elapsed ms/keystroke: 1.4.1 1.017 -> 1.4.9 0.9815 (-3.4%), n=6/6, p=0.008
- Linux x64: branched session tree search, client CPU ms/keystroke: 1.4.1 1.093 -> 1.4.9 1.05 (-3.9%), n=6/6, p=0.020
- Linux x64: 8 Mi characters of nested edit text, private MiB at delivery: 1.4.1 30.65 -> 1.4.9 30.1 (-1.8%), n=18/18, p=<0.001
- Linux x64: grep tool, 7 searches of a source tree in `pi -p`, elapsed ms: 1.4.1 840.2 -> 1.4.9 150.1 (-82.1%), n=12/12, p=<0.001
- Linux x64: grep tool, 7 searches of a source tree in `pi -p`, client CPU ms: 1.4.1 1352 -> 1.4.9 437.4 (-67.6%), n=12/12, p=<0.001
- Linux x64: `pi -p`, typical home, peak private memory: 1.4.1 15.95 -> 1.4.9 15.8 (-0.9%), n=12/12, p=0.018
- Linux x64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, CPU: 1.4.1 67.87 -> 1.4.9 54.59 (-19.6%), n=12/12, p=<0.001
- Linux x64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, peak private memory: 1.4.1 28.2 -> 1.4.9 27.6 (-2.1%), n=12/12, p=<0.001
- Linux x64: resume, private memory settled: 1.4.1 26.45 -> 1.4.9 25.15 (-4.9%), n=6/6, p=0.005
- Linux x64: resume, CPU until settled: 1.4.1 64.5 -> 1.4.9 62.05 (-3.8%), n=6/6, p=0.008

## Not ahead of the previous release

- Linux x64: HEADLESS single answer · elapsed time, ms: 1.4.1 19.79 -> 1.4.9 19.86 (+0.3%), n=12/12, p=0.583
- Linux x64: HEADLESS single answer · client CPU, ms: 1.4.1 19.91 -> 1.4.9 20.07 (+0.8%), n=12/12, p=0.371
- Linux x64: RPC single answer · elapsed time, ms: 1.4.1 5.857 -> 1.4.9 5.962 (+1.8%), n=12/12, p=0.194
- Linux x64: RPC single answer · client CPU, ms: 1.4.1 4.712 -> 1.4.9 4.8 (+1.9%), n=12/12, p=0.214
- Linux x64: RPC single answer · final private memory, MiB: 1.4.1 11.1 -> 1.4.9 11.1 (+0.0%), n=12/12, p=1.000
- Linux x64: TUI single answer · elapsed time, ms: 1.4.1 13.44 -> 1.4.9 13.68 (+1.8%), n=12/12, p=0.285
- Linux x64: TUI single answer · client CPU, ms: 1.4.1 14.26 -> 1.4.9 14.49 (+1.6%), n=12/12, p=0.312
- Linux x64: Post-answer idle CPU, ms/s: 1.4.1 0.4905 -> 1.4.9 0.886 (+80.6%), n=12/12, p=<0.001
- Linux x64: get_session_stats on a 12,000-entry session, CPU ms/query: 1.4.1 0.008416 -> 1.4.9 0.008846 (+5.1%), n=6/6, p=0.230
- Linux x64: Large tree, grep `function` in `pi -p`, elapsed ms: 1.4.1 39.43 -> 1.4.9 40.63 (+3.0%), n=12/12, p=0.069
- Linux x64: Large tree, find `readme*` in `pi -p`, elapsed ms: 1.4.1 56.48 -> 1.4.9 58.32 (+3.3%), n=12/12, p=<0.001
- Linux x64: Large tree, find `readme*` in `pi -p`, client CPU ms: 1.4.1 101 -> 1.4.9 102.4 (+1.4%), n=12/12, p=0.004
- Linux x64: Interactive, 5 prompts, peak private memory: 1.4.1 23.6 -> 1.4.9 23.8 (+0.8%), n=12/12, p=0.617
