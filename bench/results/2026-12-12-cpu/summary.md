## Workloads, macOS arm64

Changes marked * have p < 0.05 (two-sided Mann-Whitney U).

| Measurement | n | base | cpu | cpu vs base |
|---|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 32.14 | **31.60** | -1.7% |
| HEADLESS single answer · elapsed time, ms | 12 | 33.28 | **33.04** | -0.7% |
| HEADLESS single answer · client CPU, ms | 12 | 28.29 | **27.91** | -1.4% |
| RPC single answer · elapsed time, ms | 12 | 6.54 | **6.74** | +3.1% |
| RPC single answer · client CPU, ms | 12 | 4.60 | **4.68** | +1.5% |
| RPC single answer · instructions, M | 12 | 23.86 | **23.94** | +0.3% |
| RPC single answer · final private memory, MiB | 12 | 14.1 | **14.1** | +0.0% |
| TUI single answer · elapsed time, ms | 12 | 35.68 | **36.43** | +2.1% |
| TUI single answer · client CPU, ms | 12 | 21.85 | **22.19** | +1.6% |
| TUI single answer · instructions, M | 12 | 136.47 | **136.20** | -0.2% |
| TUI single answer · final private memory, MiB | 12 | 19.6 | **19.6** | -0.3% |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 133.44 | **159.40** | +19.5% |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 53.13 | **53.33** | +0.4% |
| 101 interactive tool prompts · final private MiB | 6 | 58.45 | **55.35** | -5.3% |

| Special operation | n | base | cpu | cpu vs base |
|---|---:|---:|---:|---:|

## Codemode, macOS arm64


## Standard set, macOS arm64

Measured on macOS on Apple silicon (an M5), base / **cpu**, medians of  runs, builds interleaved:

| | n | Instructions | CPU | Peak memory |
|---|---:|---|---|---|
| `pi --version` | 0 |  |  |  |
| `pi -p` (5 model turns), blank home | 0 |  |  |  |
| `pi -p`, typical home | 0 |  |  |  |
| Interactive, 5 prompts | 0 |  |  |  |
| 60,000-character answer, per frame | 0 |  |  |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 0 |  |  |  |
| Resuming, until drawing settles | 0 |  |  |  |
## Workloads, Linux x64

Changes marked * have p < 0.05 (two-sided Mann-Whitney U).

| Measurement | n | base | cpu | cpu vs base |
|---|---:|---:|---:|---:|
| Blank-home launch to visible typing, ms | 30 | 17.01 | **17.01** | +0.0% |
| HEADLESS single answer · elapsed time, ms | 12 | 18.42 | **17.96** | -2.5% |
| HEADLESS single answer · client CPU, ms | 12 | 18.36 | **18.03** | -1.8% |
| RPC single answer · elapsed time, ms | 12 | 5.70 | **5.66** | -0.7% |
| RPC single answer · client CPU, ms | 12 | 4.59 | **4.60** | +0.1% |
| RPC single answer · final private memory, MiB | 12 | 10.9 | **10.9** | +0.0% |
| TUI single answer · elapsed time, ms | 12 | 12.64 | **12.34** | -2.4%* |
| TUI single answer · client CPU, ms | 12 | 13.45 | **13.08** | -2.8%* |
| TUI single answer · final private memory, MiB | 12 | 15.0 | **15.0** | +0.0% |
| 101 interactive tool prompts · elapsed ms/prompt | 6 | 49.01 | **48.48** | -1.1% |
| 101 interactive tool prompts · client CPU ms/prompt | 6 | 21.88 | **21.22** | -3.0% |
| 101 interactive tool prompts · final private MiB | 6 | 59.25 | **59.90** | +1.1% |
| 6,000 restored messages in RPC · elapsed ms/prompt | 6 | 8.89 | **8.25** | -7.2% |
| 6,000 restored messages in RPC · client CPU ms/prompt | 6 | 4.54 | **4.19** | -7.8% |
| 6,000 restored messages in RPC · final private MiB | 6 | 49.40 | **48.90** | -1.0% |
| Post-answer idle CPU, ms/s | 12 | 0.450 | **0.473** | +5.2% |
| Post-answer idle private memory, MiB | 12 | 14.6 | **14.6** | +0.0% |

| Special operation | n | base | cpu | cpu vs base |
|---|---:|---:|---:|---:|
| get_entries on a 12,000-entry session, CPU ms/query | 6 | 0.0087 | **0.0087** | -0.3% |
| get_session_stats on a 12,000-entry session, CPU ms/query | 6 | 0.0083 | **0.0083** | -0.5% |
| linear session tree search, elapsed ms/keystroke | 6 | 3.36 | **3.32** | -1.4%* |
| linear session tree search, client CPU ms/keystroke | 6 | 3.64 | **3.55** | -2.3%* |
| branched session tree search, elapsed ms/keystroke | 6 | 0.99 | **0.99** | -0.7% |
| branched session tree search, client CPU ms/keystroke | 6 | 1.06 | **1.05** | -1.1% |
| 8 Mi characters of nested edit text, private MiB at delivery | 18 | 32.5 | **32.6** | +0.2% |
| 8 Mi characters of nested edit text, client CPU ms | 18 | 19.1 | **19.1** | -0.1% |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 18 | 20.3 | **20.4** | +0.8% |
| 32 Mi characters of nested edit text, private MiB at delivery | 18 | 31.7 | **31.7** | +0.0% |
| 32 Mi characters of nested edit text, client CPU ms | 18 | 36.2 | **36.0** | -0.6% |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 18 | 43.5 | **43.8** | +0.7% |

## Codemode, Linux x64


## Standard set, Linux x64

Measured on Linux x86-64 (an AMD EPYC 9355P, shared with other work), base / **cpu**, medians of 12 runs, builds interleaved:

| | n | CPU | Peak memory |
|---|---:|---|---|
| `pi --version` | 12 | 4 / **4** ms (-7.1%) | 2 / **2** MB (+2.3%) |
| `pi -p` (5 model turns), blank home | 12 | 25 / **25** ms (+0.8%) | 15 / **15** MB (+0.0%) |
| `pi -p`, typical home | 12 | 28 / **28** ms (-1.5%) | 16 / **16** MB (+0.9%) |
| Interactive, 5 prompts | 12 | 83 / **83** ms (+0.8%) | 24 / **23** MB (-0.4%) |
| 60,000-character answer, per frame | 6 | 0.49 / **0.51** ms (+5.3%) |  |
| Resuming a 2,292-entry session (`pi -c`, fullscreen), until the first frame | 6 | 49 / **48** ms (-1.9%) | 26 / **27** MB (+0.9%) |
| Resuming, until drawing settles | 6 | 63 / **62** ms (-1.4%) |  |

## Worse beyond noise

None.

## Better than the previous release

- Linux x64: TUI single answer · elapsed time, ms: base 12.64 -> cpu 12.34 (-2.4%), n=12/12, p=0.035
- Linux x64: TUI single answer · client CPU, ms: base 13.45 -> cpu 13.08 (-2.8%), n=12/12, p=0.040
- Linux x64: linear session tree search, elapsed ms/keystroke: base 3.364 -> cpu 3.315 (-1.4%), n=6/6, p=0.045
- Linux x64: linear session tree search, client CPU ms/keystroke: base 3.635 -> cpu 3.55 (-2.3%), n=6/6, p=0.045

## Not ahead of the previous release

- macOS arm64: RPC single answer · elapsed time, ms: base 6.541 -> cpu 6.744 (+3.1%), n=12/12, p=0.795
- macOS arm64: RPC single answer · client CPU, ms: base 4.605 -> cpu 4.675 (+1.5%), n=12/12, p=0.583
- macOS arm64: RPC single answer · instructions, M: base 23.86 -> cpu 23.94 (+0.3%), n=12/12, p=0.772
- macOS arm64: RPC single answer · final private memory, MiB: base 14.1 -> cpu 14.1 (+0.0%), n=12/12, p=0.193
- macOS arm64: TUI single answer · elapsed time, ms: base 35.68 -> cpu 36.43 (+2.1%), n=12/12, p=0.403
- macOS arm64: TUI single answer · client CPU, ms: base 21.85 -> cpu 22.19 (+1.6%), n=12/12, p=0.977
- macOS arm64: 101 interactive tool prompts · elapsed ms/prompt: base 133.4 -> cpu 159.4 (+19.5%), n=6/6, p=0.810
- macOS arm64: 101 interactive tool prompts · client CPU ms/prompt: base 53.13 -> cpu 53.33 (+0.4%), n=6/6, p=0.810
- Linux x64: Blank-home launch to visible typing, ms: base 17.01 -> cpu 17.01 (+0.0%), n=30/30, p=0.877
- Linux x64: RPC single answer · client CPU, ms: base 4.591 -> cpu 4.595 (+0.1%), n=12/12, p=0.624
- Linux x64: RPC single answer · final private memory, MiB: base 10.9 -> cpu 10.9 (+0.0%), n=12/12, p=0.580
- Linux x64: TUI single answer · final private memory, MiB: base 15 -> cpu 15 (+0.0%), n=12/12, p=0.386
- Linux x64: 101 interactive tool prompts · final private MiB: base 59.25 -> cpu 59.9 (+1.1%), n=6/6, p=0.936
- Linux x64: Post-answer idle CPU, ms/s: base 0.4495 -> cpu 0.473 (+5.2%), n=12/12, p=0.371
- Linux x64: Post-answer idle private memory, MiB: base 14.6 -> cpu 14.6 (+0.0%), n=12/12, p=0.579
- Linux x64: 8 Mi characters of nested edit text, private MiB at delivery: base 32.55 -> cpu 32.6 (+0.2%), n=18/18, p=0.353
- Linux x64: 8 Mi characters of nested edit text, elapsed ms to delivery: base 20.29 -> cpu 20.45 (+0.8%), n=18/18, p=0.367
- Linux x64: 32 Mi characters of nested edit text, private MiB at delivery: base 31.7 -> cpu 31.7 (+0.0%), n=18/18, p=0.163
- Linux x64: 32 Mi characters of nested edit text, elapsed ms to delivery: base 43.51 -> cpu 43.79 (+0.7%), n=18/18, p=0.125
- Linux x64: `pi --version`, peak private memory: base 2.2 -> cpu 2.25 (+2.3%), n=12/12, p=0.294
- Linux x64: `pi -p` (5 model turns), blank home, CPU: base 25.05 -> cpu 25.26 (+0.8%), n=12/12, p=0.371
- Linux x64: `pi -p` (5 model turns), blank home, peak private memory: base 15.2 -> cpu 15.2 (+0.0%), n=12/12, p=0.430
- Linux x64: `pi -p`, typical home, peak private memory: base 15.85 -> cpu 16 (+0.9%), n=12/12, p=0.413
- Linux x64: Interactive, 5 prompts, CPU: base 82.79 -> cpu 83.49 (+0.8%), n=12/12, p=0.665
- Linux x64: 60,000-character answer, CPU per frame: base 0.487 -> cpu 0.513 (+5.3%), n=6/6, p=0.149
- Linux x64: resume, private memory settled: base 26.4 -> cpu 26.65 (+0.9%), n=6/6, p=0.167

## mac-followup

| Measurement (mac) | Build | n | Median | Change from the first build | p |
|---|---|---:|---:|---:|---:|
| 8 Mi characters of nested edit text, private MiB at delivery | 1.4.0 | 24 | 36.7 | | |
| | 1.4.1 | 24 | 36.8 | +0.3% | 0.027 |
| 8 Mi characters of nested edit text, client CPU ms | 1.4.0 | 24 | 11.0 | | |
| | 1.4.1 | 24 | 11.1 | +0.6% | 0.024 |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 1.4.0 | 24 | 19.2 | | |
| | 1.4.1 | 24 | 19.2 | -0.1% | 0.877 |
| 8 Mi characters of nested edit text, peak MiB | 1.4.0 | 24 | 74.2 | | |
| | 1.4.1 | 24 | 73.6 | -0.7% | <0.001 |
| 32 Mi characters of nested edit text, private MiB at delivery | 1.4.0 | 24 | 40.2 | | |
| | 1.4.1 | 24 | 40.3 | +0.2% | <0.001 |
| 32 Mi characters of nested edit text, client CPU ms | 1.4.0 | 24 | 27.2 | | |
| | 1.4.1 | 24 | 27.1 | -0.3% | 0.959 |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 1.4.0 | 24 | 35.3 | | |
| | 1.4.1 | 24 | 34.9 | -1.0% | 0.877 |
| 32 Mi characters of nested edit text, peak MiB | 1.4.0 | 24 | 77.6 | | |
| | 1.4.1 | 24 | 77.1 | -0.7% | <0.001 |

## linux-followup

| Measurement (linux) | Build | n | Median | Change from the first build | p |
|---|---|---:|---:|---:|---:|
| 8 Mi characters of nested edit text, private MiB at delivery | 1.4.0 | 24 | 30.4 | | |
| | 1.4.1 | 24 | 32.5 | +6.9% | <0.001 |
| | 1.4.1-profile-a47c1b715 | 24 | 32.5 | +6.7% | <0.001 |
| | 1.4.1-profile-1.7.0 | 24 | 32.5 | +6.7% | <0.001 |
| 8 Mi characters of nested edit text, client CPU ms | 1.4.0 | 24 | 18.2 | | |
| | 1.4.1 | 24 | 19.0 | +4.9% | <0.001 |
| | 1.4.1-profile-a47c1b715 | 24 | 19.0 | +4.7% | <0.001 |
| | 1.4.1-profile-1.7.0 | 24 | 19.0 | +4.5% | <0.001 |
| 8 Mi characters of nested edit text, elapsed ms to delivery | 1.4.0 | 24 | 19.2 | | |
| | 1.4.1 | 24 | 20.0 | +4.2% | <0.001 |
| | 1.4.1-profile-a47c1b715 | 24 | 20.1 | +4.5% | <0.001 |
| | 1.4.1-profile-1.7.0 | 24 | 19.9 | +3.7% | <0.001 |
| 8 Mi characters of nested edit text, peak MiB | 1.4.0 | 24 | 113.5 | | |
| | 1.4.1 | 24 | 113.5 | +0.0% | 0.934 |
| | 1.4.1-profile-a47c1b715 | 24 | 113.5 | +0.0% | 0.959 |
| | 1.4.1-profile-1.7.0 | 24 | 113.5 | +0.0% | 0.893 |
| 32 Mi characters of nested edit text, private MiB at delivery | 1.4.0 | 24 | 31.1 | | |
| | 1.4.1 | 24 | 31.7 | +1.9% | <0.001 |
| | 1.4.1-profile-a47c1b715 | 24 | 31.7 | +1.9% | <0.001 |
| | 1.4.1-profile-1.7.0 | 24 | 31.7 | +1.9% | <0.001 |
| 32 Mi characters of nested edit text, client CPU ms | 1.4.0 | 24 | 35.4 | | |
| | 1.4.1 | 24 | 35.8 | +1.0% | 0.015 |
| | 1.4.1-profile-a47c1b715 | 24 | 35.9 | +1.4% | 0.003 |
| | 1.4.1-profile-1.7.0 | 24 | 36.0 | +1.7% | <0.001 |
| 32 Mi characters of nested edit text, elapsed ms to delivery | 1.4.0 | 24 | 42.9 | | |
| | 1.4.1 | 24 | 43.1 | +0.7% | 0.042 |
| | 1.4.1-profile-a47c1b715 | 24 | 43.3 | +1.0% | <0.001 |
| | 1.4.1-profile-1.7.0 | 24 | 43.1 | +0.6% | 0.031 |
| 32 Mi characters of nested edit text, peak MiB | 1.4.0 | 24 | 285.8 | | |
| | 1.4.1 | 24 | 285.8 | +0.0% | 1.000 |
| | 1.4.1-profile-a47c1b715 | 24 | 285.8 | +0.0% | 1.000 |
| | 1.4.1-profile-1.7.0 | 24 | 285.8 | +0.0% | 1.000 |
