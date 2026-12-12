## Workloads, Linux x64

Changes marked * have p < 0.05 (two-sided Mann-Whitney U).

| Measurement | n | 1.4.1 | candidate | candidate vs 1.4.1 |
|---|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 17.29 | **17.07** | -1.3% |
| HEADLESS single answer · elapsed time, ms | 12 | 18.55 | **18.05** | -2.7% |
| HEADLESS single answer · client CPU, ms | 12 | 18.46 | **18.04** | -2.2%* |
| RPC single answer · elapsed time, ms | 12 | 5.72 | **5.68** | -0.6% |
| RPC single answer · client CPU, ms | 12 | 4.59 | **4.68** | +1.9% |
| RPC single answer · final private memory, MiB | 12 | 10.9 | **10.9** | +0.0% |
| TUI single answer · elapsed time, ms | 12 | 12.89 | **12.87** | -0.2% |
| TUI single answer · client CPU, ms | 12 | 13.64 | **13.76** | +0.9% |
| TUI single answer · final private memory, MiB | 12 | 14.9 | **15.0** | +0.3% |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 49.23 | **48.19** | -2.1% |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 21.72 | **21.05** | -3.1% |
| 101 interactive tool prompts · final private MiB | 6 | 59.80 | **57.30** | -4.2%* |
| 6,000 restored messages in RPC · elapsed ms/prompt | 6 | 7.66 | **7.17** | -6.4%* |
| 6,000 restored messages in RPC · client CPU ms/prompt | 6 | 3.86 | **3.32** | -14.0%* |
| 6,000 restored messages in RPC · final private MiB | 6 | 49.50 | **44.25** | -10.6%* |
| Post-answer idle CPU, ms/s | 12 | 0.469 | **0.883** | +88.1%* |
| Post-answer idle private memory, MiB | 12 | 14.6 | **13.7** | -6.2%* |

| Special operation | n | 1.4.1 | candidate | candidate vs 1.4.1 |
|---|---:|---:|---:|---:|
| get_entries on a 12,000-entry session, CPU ms/query | 6 | 0.0086 | **0.0084** | -2.7% |
| get_session_stats on a 12,000-entry session, CPU ms/query | 6 | 0.0088 | **0.0087** | -0.9% |
| linear session tree search, elapsed ms/keystroke | 6 | 3.42 | **3.46** | +1.2% |
| linear session tree search, client CPU ms/keystroke | 6 | 3.72 | **3.75** | +0.8% |
| branched session tree search, elapsed ms/keystroke | 6 | 1.01 | **1.01** | +0.9% |
| branched session tree search, client CPU ms/keystroke | 6 | 1.06 | **1.08** | +1.4% |
| 8 Mi characters of nested edit text, private MiB at delivery | 18 | 30.5 | **30.1** | -1.3%* |
| 8 Mi characters of nested edit text, client CPU ms | 18 | 17.7 | **17.6** | -0.7% |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 18 | 18.6 | **18.5** | -0.3% |
| 32 Mi characters of nested edit text, private MiB at delivery | 18 | 35.1 | **34.4** | -2.0%* |
| 32 Mi characters of nested edit text, client CPU ms | 18 | 34.3 | **34.4** | +0.3% |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 18 | 40.0 | **40.3** | +0.6% |
| grep tool, 7 searches of a source tree in `pi -p`, elapsed ms | 12 | 842 | **142** | -83.1%* |
| grep tool, 7 searches of a source tree in `pi -p`, client CPU ms | 12 | 1330 | **391** | -70.6%* |
| Large tree, grep `function` in `pi -p`, elapsed ms | 12 | 40 | **44** | +8.4%* |
| Large tree, grep `function` in `pi -p`, client CPU ms | 12 | 59 | **75** | +27.3%* |
| Large tree, find `readme*` in `pi -p`, elapsed ms | 12 | 56 | **67** | +20.0%* |
| Large tree, find `readme*` in `pi -p`, client CPU ms | 12 | 101 | **116** | +15.0%* |

## Codemode, Linux x64

| Codemode, N scripts at once | Build | Completed runs | CPU ms | Elapsed ms | Peak memory MB |
|---|---|---:|---:|---:|---:|
| N = 4 | 1.4.1 | 6 of 6 | 11183 | 2835 | 32.5 |
| N = 4 | candidate | 6 of 6 | 11236 | 2852 | 32.3 |
| N = 20 | 1.4.1 | 6 of 6 | 158147 | 8013 | 118.7 |
| N = 20 | candidate | 6 of 6 | 159105 | 8088 | 116.6 |


## Standard set, Linux x64

Measured on Linux x86-64 (an AMD EPYC 9355P, shared with other work), 1.4.1 / **candidate**, medians of 12 runs, builds interleaved:

| | n | CPU | Peak memory |
|---|---:|---|---|
| `pi --version` | 12 | 4 / **4** ms (-3.1%) | 2 / **2** MB (-2.2%) |
| `pi -p` (5 model turns), blank home | 12 | 26 / **26** ms (-1.6%) | 15 / **15** MB (-0.3%) |
| `pi -p`, typical home | 12 | 27 / **27** ms (+1.0%) | 16 / **16** MB (-1.2%*) |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 12 | 67 / **68** ms (+1.4%) | 28 / **28** MB (-1.8%*) |
| Interactive, 5 prompts | 12 | 85 / **85** ms (-0.0%) | 24 / **24** MB (-0.4%) |
| 60,000-character answer, per frame | 6 | 0.48 / **0.55** ms (+15.1%) |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 48 / **48** ms (+0.2%) | 26 / **25** MB (-5.3%*) |
| Resuming, until drawing settles | 6 | 62 / **61** ms (-1.6%) |  |

## Standard set for the release notes, Linux x64

Measured on Linux x86-64 (an AMD EPYC 9355P, shared with other work), 1.4.1 / **candidate**, medians of 12 runs, builds interleaved:

| | CPU | Peak memory |
|---|---|---|
| `pi --version` | 4 / **4** ms | 2 / **2** MB |
| `pi -p` (5 model turns), blank home | 26 / **26** ms | 15 / **15** MB |
| `pi -p`, typical home | 27 / **27** ms | 16 / **16** MB |
| `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo` | 67 / **68** ms | 28 / **28** MB |
| Interactive, 5 prompts | 85 / **85** ms | 24 / **24** MB |
| 60,000-character answer, per frame (6 runs) | 0.48 / **0.55** ms |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame (6 runs) | 48 / **48** ms | 26 / **25** MB |

## Worse beyond noise

- Linux x64: Post-answer idle CPU, ms/s: 1.4.1 0.4695 -> candidate 0.883 (+88.1%), n=12/12, p=<0.001
- Linux x64: Large tree, grep `function` in `pi -p`, elapsed ms: 1.4.1 40.48 -> candidate 43.9 (+8.4%), n=12/12, p=<0.001
- Linux x64: Large tree, grep `function` in `pi -p`, client CPU ms: 1.4.1 59.14 -> candidate 75.29 (+27.3%), n=12/12, p=<0.001
- Linux x64: Large tree, find `readme*` in `pi -p`, elapsed ms: 1.4.1 56.04 -> candidate 67.23 (+20.0%), n=12/12, p=<0.001
- Linux x64: Large tree, find `readme*` in `pi -p`, client CPU ms: 1.4.1 100.8 -> candidate 115.9 (+15.0%), n=12/12, p=<0.001

## Better than the previous release

- Linux x64: HEADLESS single answer · client CPU, ms: 1.4.1 18.46 -> candidate 18.04 (-2.2%), n=12/12, p=0.046
- Linux x64: 101 interactive tool prompts · final private MiB: 1.4.1 59.8 -> candidate 57.3 (-4.2%), n=6/6, p=0.008
- Linux x64: 6,000 restored messages in RPC · elapsed ms/prompt: 1.4.1 7.657 -> candidate 7.166 (-6.4%), n=6/6, p=0.013
- Linux x64: 6,000 restored messages in RPC · client CPU ms/prompt: 1.4.1 3.856 -> candidate 3.317 (-14.0%), n=6/6, p=0.005
- Linux x64: 6,000 restored messages in RPC · final private MiB: 1.4.1 49.5 -> candidate 44.25 (-10.6%), n=6/6, p=0.005
- Linux x64: Post-answer idle private memory, MiB: 1.4.1 14.6 -> candidate 13.7 (-6.2%), n=12/12, p=<0.001
- Linux x64: 8 Mi characters of nested edit text, private MiB at delivery: 1.4.1 30.5 -> candidate 30.1 (-1.3%), n=18/18, p=0.033
- Linux x64: 32 Mi characters of nested edit text, private MiB at delivery: 1.4.1 35.1 -> candidate 34.4 (-2.0%), n=18/18, p=<0.001
- Linux x64: grep tool, 7 searches of a source tree in `pi -p`, elapsed ms: 1.4.1 841.7 -> candidate 142 (-83.1%), n=12/12, p=<0.001
- Linux x64: grep tool, 7 searches of a source tree in `pi -p`, client CPU ms: 1.4.1 1330 -> candidate 391.1 (-70.6%), n=12/12, p=<0.001
- Linux x64: codemode N=4, peak memory: 1.4.1 32.45 -> candidate 32.3 (-0.5%), n=6/6, p=0.038
- Linux x64: `pi -p`, typical home, peak private memory: 1.4.1 16 -> candidate 15.8 (-1.2%), n=12/12, p=0.020
- Linux x64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, peak private memory: 1.4.1 28.3 -> candidate 27.8 (-1.8%), n=12/12, p=<0.001
- Linux x64: resume, private memory settled: 1.4.1 26.4 -> candidate 25 (-5.3%), n=6/6, p=0.005

## Not ahead of the previous release

- Linux x64: RPC single answer · client CPU, ms: 1.4.1 4.593 -> candidate 4.679 (+1.9%), n=12/12, p=0.312
- Linux x64: RPC single answer · final private memory, MiB: 1.4.1 10.9 -> candidate 10.9 (+0.0%), n=12/12, p=0.166
- Linux x64: TUI single answer · client CPU, ms: 1.4.1 13.64 -> candidate 13.76 (+0.9%), n=12/12, p=0.436
- Linux x64: TUI single answer · final private memory, MiB: 1.4.1 14.95 -> candidate 15 (+0.3%), n=12/12, p=0.052
- Linux x64: Post-answer idle CPU, ms/s: 1.4.1 0.4695 -> candidate 0.883 (+88.1%), n=12/12, p=<0.001
- Linux x64: linear session tree search, elapsed ms/keystroke: 1.4.1 3.422 -> candidate 3.465 (+1.2%), n=6/6, p=0.173
- Linux x64: linear session tree search, client CPU ms/keystroke: 1.4.1 3.718 -> candidate 3.746 (+0.8%), n=6/6, p=0.689
- Linux x64: branched session tree search, elapsed ms/keystroke: 1.4.1 1.005 -> candidate 1.014 (+0.9%), n=6/6, p=0.575
- Linux x64: branched session tree search, client CPU ms/keystroke: 1.4.1 1.063 -> candidate 1.078 (+1.4%), n=6/6, p=0.093
- Linux x64: 32 Mi characters of nested edit text, client CPU ms: 1.4.1 34.29 -> candidate 34.38 (+0.3%), n=18/18, p=0.169
- Linux x64: 32 Mi characters of nested edit text, elapsed ms to delivery: 1.4.1 40.03 -> candidate 40.26 (+0.6%), n=18/18, p=0.091
- Linux x64: Large tree, grep `function` in `pi -p`, elapsed ms: 1.4.1 40.48 -> candidate 43.9 (+8.4%), n=12/12, p=<0.001
- Linux x64: Large tree, grep `function` in `pi -p`, client CPU ms: 1.4.1 59.14 -> candidate 75.29 (+27.3%), n=12/12, p=<0.001
- Linux x64: Large tree, find `readme*` in `pi -p`, elapsed ms: 1.4.1 56.04 -> candidate 67.23 (+20.0%), n=12/12, p=<0.001
- Linux x64: Large tree, find `readme*` in `pi -p`, client CPU ms: 1.4.1 100.8 -> candidate 115.9 (+15.0%), n=12/12, p=<0.001
- Linux x64: codemode N=4, CPU: 1.4.1 1.118e+04 -> candidate 1.124e+04 (+0.5%), n=6/6, p=0.378
- Linux x64: codemode N=4, elapsed: 1.4.1 2835 -> candidate 2852 (+0.6%), n=6/6, p=0.471
- Linux x64: codemode N=20, CPU: 1.4.1 1.581e+05 -> candidate 1.591e+05 (+0.6%), n=6/6, p=0.230
- Linux x64: codemode N=20, elapsed: 1.4.1 8013 -> candidate 8088 (+0.9%), n=6/6, p=0.031
- Linux x64: `pi -p`, typical home, CPU: 1.4.1 27.01 -> candidate 27.3 (+1.0%), n=12/12, p=0.665
- Linux x64: `pi -p`, typical home with `opensec-pi-subagents` and `opensec-pi-todo`, CPU: 1.4.1 67.42 -> candidate 68.35 (+1.4%), n=12/12, p=0.977
- Linux x64: 60,000-character answer, CPU per frame: 1.4.1 0.477 -> candidate 0.5489 (+15.1%), n=6/6, p=0.808
- Linux x64: resume, CPU to the first frame: 1.4.1 48.25 -> candidate 48.35 (+0.2%), n=6/6, p=0.873
