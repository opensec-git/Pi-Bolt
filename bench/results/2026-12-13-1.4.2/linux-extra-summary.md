
### Editor keys in long prompts (`editor_keys.py`, median of the keys of each run)

| Measurement | n | 1.4.1 / **candidate** |
|---|---:|---|
| 1,000-line prompt: key at the end, CPU ms | 6 | 0.864 / **0.423** (-51.0%*, p 0.005) |
| 1,000-line prompt: key in the middle, CPU ms | 6 | 0.844 / **0.381** (-54.9%*, p 0.005) |
| 1,000-line prompt: up arrow in the middle, CPU ms | 6 | 2.307 / **0.454** (-80.3%*, p 0.005) |
| 1,000-line prompt: echo at the end, ms | 6 | 0.830 / **0.374** (-54.9%*, p 0.005) |
| 3,000-line prompt: key at the end, CPU ms | 6 | 1.913 / **0.644** (-66.3%*, p 0.005) |
| 3,000-line prompt: key in the middle, CPU ms | 6 | 1.904 / **0.567** (-70.2%*, p 0.005) |
| 3,000-line prompt: up arrow in the middle, CPU ms | 6 | 50.073 / **0.858** (-98.3%*, p 0.005) |
| 3,000-line prompt: echo at the end, ms | 6 | 1.845 / **0.540** (-70.7%*, p 0.005) |

### Exit (`resume_quit.py`)

| Measurement | n | 1.4.1 / **candidate** |
|---|---:|---|
| `/quit` new session (fullscreen), keypress to exit, ms | 12 | 55.0 / **5.0** (-90.8%*, p <0.001) |
| `/quit` new session (fullscreen), CPU ms | 12 | 5.3 / **5.1** (-4.7%, p 0.644) |
| `/quit` after resuming 2,292 entries (fullscreen), keypress to exit, ms | 12 | 702.6 / **746.3** (+6.2%, p 0.157) |
| `/quit` after resuming 2,292 entries (fullscreen), CPU ms | 12 | 707.2 / **820.9** (+16.1%, p 0.751) |

### Per-turn cost against session length (`turn_cost.py`, paced 2 ms, per measured prompt / 5 model turns)

| Measurement | n | 1.4.1 / **candidate** |
|---|---:|---|
| rpc, 10 turns in the session: CPU ms per model turn | 16 | 7.78 / **7.70** (-1.1%, p 0.925) |
| rpc, 1,000 turns in the session: CPU ms per model turn | 16 | 10.99 / **11.01** (+0.2%, p 0.692) |
| rpc, 4,000 turns in the session: CPU ms per model turn | 16 | 21.46 / **20.12** (-6.3%*, p 0.002) |
| tui, 10 turns in the session: CPU ms per model turn | 16 | 11.57 / **10.46** (-9.6%, p 0.147) |
| tui, 1,000 turns in the session: CPU ms per model turn | 16 | 21.18 / **13.87** (-34.5%*, p <0.001) |
| tui, 4,000 turns in the session: CPU ms per model turn | 16 | 26.99 / **25.49** (-5.5%*, p 0.030) |
| fullscreen, 10 turns in the session: CPU ms per model turn | 16 | 11.47 / **11.48** (+0.0%, p 0.749) |
| fullscreen, 1,000 turns in the session: CPU ms per model turn | 16 | 14.74 / **14.41** (-2.2%, p 0.925) |
| fullscreen, 4,000 turns in the session: CPU ms per model turn | 16 | 25.70 / **25.35** (-1.4%*, p 0.040) |
| fullscreen `/quit` after 10 turns, CPU ms | 4 | 7.4 / **7.5** (+0.7%, p 1.000) |
| fullscreen `/quit` after 1,000 turns, CPU ms | 4 | 53.5 / **55.8** (+4.1%, p 0.194) |
| fullscreen `/quit` after 4,000 turns, CPU ms | 4 | 210.8 / **218.8** (+3.8%*, p 0.030) |

### Long session: 100 prompts, 500 model turns (`memory/account.py --scenario long`)

| Measurement | n | 1.4.1 / **candidate** |
|---|---:|---|
| long session, own memory MB at prompt 20 | 6 | 45.5 / **41.4** (-9.2%*, p 0.045) |
| long session, own memory MB at prompt 60 | 6 | 58.3 / **45.2** (-22.6%*, p 0.005) |
| long session, own memory MB at prompt 100 | 6 | 71.4 / **46.0** (-35.6%*, p 0.005) |
| long session, own memory MB at prompt 100, 12s | 6 | 54.5 / **32.2** (-40.9%*, p 0.005) |
| long session, CPU ms at prompt 100 | 6 | 3,888 / **3,650** (-6.1%, p 0.378) |

### Search corpus (`search_bench.py`; `turn_ms`: tool call sent to Pi's next request)

| tree, condition | steps | median ms 1.4.1 / **candidate** / rg | geometric mean candidate / 1.4.1 (p) | CPU candidate / 1.4.1 (p) | candidate / rg | 1.4.1 / rg | same results |
|---|---:|---|---|---|---|---|---|
| fd, warm | 10 | 1.8 / **1.5** / 6.3 | **0.82*** (p 0.006) | 0.12 (p -) | 0.25 | 0.30 | 10 of 10 |
| linux, cold | 26 | 60.6 / **25.6** / 23.7 | **0.47*** (p <0.001) | 0.41* (p <0.001) | 1.06 | 2.24 | 26 of 26 |
| linux, fresh | 26 | 50.4 / **17.7** / 11.1 | **0.54*** (p <0.001) | 0.70* (p 0.003) | 1.80 | 3.34 | 26 of 26 |
| linux, warm | 26 | 57.2 / **9.3** / 13.3 | **0.24*** (p <0.001) | 0.19* (p <0.001) | 0.90 | 3.77 | 26 of 26 |
| pibolt, cold | 83 | 62.0 / **35.1** / 24.5 | **0.38*** (p <0.001) | 0.56* (p <0.001) | 0.73 | 1.94 | 83 of 83 |
| pibolt, fresh | 83 | 51.4 / **28.7** / 13.9 | **0.44*** (p <0.001) | 0.62* (p <0.001) | 1.56 | 3.56 | 83 of 83 |
| pibolt, warm | 83 | 52.9 / **20.5** / 11.4 | **0.21*** (p <0.001) | 0.17* (p <0.001) | 0.87 | 4.05 | 83 of 83 |

### Memory with the search workers and kept walks (`scripts/search_memory.py`, Private_Dirty)

| Measurement | n | 1.4.1 / **candidate** |
|---|---:|---|
| linux: started, before the first call, private MiB | 6 | 9.7 / **9.8** (+0.4%, p 0.294) |
| linux: peak during the calls, private MiB | 6 | 503.6 / **776.3** (+54.1%*, p 0.005) |
| linux: at the request after the last call, private MiB | 6 | 353.3 / **325.8** (-7.8%, p 0.575) |
| linux: 1 s after the last call, private MiB | 6 | 123.6 / **286.8** (+132.1%*, p 0.005) |
| linux: 12 s after, private MiB | 6 | 46.1 / **127.0** (+175.4%*, p 0.005) |
| linux: 35 s after (workers idle-ended), private MiB | 6 | 26.4 / **97.7** (+270.8%*, p 0.005) |
| linux: threads, most during the calls | 6 | 30 / **48** (+64.4%*, p 0.005) |
| linux: threads 35 s after | 6 | 27.5 / **43.5** (+58.2%*, p 0.005) |
| linux: seconds for all calls | 6 | 14.7 / **3.3** (-77.3%*, p 0.005) |
| pibolt: started, before the first call, private MiB | 6 | 10.0 / **9.9** (-0.2%, p 1.000) |
| pibolt: peak during the calls, private MiB | 6 | 280.8 / **343.3** (+22.2%*, p 0.013) |
| pibolt: at the request after the last call, private MiB | 6 | 223.6 / **316.7** (+41.6%*, p 0.008) |
| pibolt: 1 s after the last call, private MiB | 6 | 40.3 / **98.5** (+144.4%*, p 0.005) |
| pibolt: 12 s after, private MiB | 6 | 36.8 / **89.3** (+142.4%*, p 0.005) |
| pibolt: 35 s after (workers idle-ended), private MiB | 6 | 30.0 / **39.2** (+30.5%*, p 0.031) |
| pibolt: threads, most during the calls | 6 | 29 / **45** (+55.2%*, p 0.013) |
| pibolt: threads 35 s after | 6 | 26.5 / **40.0** (+50.9%, p 0.050) |
| pibolt: seconds for all calls | 6 | 21.6 / **1.7** (-92.2%*, p 0.005) |

### Worse beyond noise (> 3%, p < 0.05)

- Linux fullscreen `/quit` after 4,000 turns, CPU ms: 210.8 -> 218.8 (+3.8%, n=4/4, p=0.030)
- Linux search memory linux: peak during the calls, private MiB: 503.6 -> 776.3 (+54.1%, n=6/6, p=0.005)
- Linux search memory linux: 1 s after the last call, private MiB: 123.6 -> 286.8 (+132.1%, n=6/6, p=0.005)
- Linux search memory linux: 12 s after, private MiB: 46.1 -> 127.0 (+175.4%, n=6/6, p=0.005)
- Linux search memory linux: 35 s after (workers idle-ended), private MiB: 26.4 -> 97.7 (+270.8%, n=6/6, p=0.005)
- Linux search memory pibolt: peak during the calls, private MiB: 280.8 -> 343.3 (+22.2%, n=6/6, p=0.013)
- Linux search memory pibolt: at the request after the last call, private MiB: 223.6 -> 316.7 (+41.6%, n=6/6, p=0.008)
- Linux search memory pibolt: 1 s after the last call, private MiB: 40.3 -> 98.5 (+144.4%, n=6/6, p=0.005)
- Linux search memory pibolt: 12 s after, private MiB: 36.8 -> 89.3 (+142.4%, n=6/6, p=0.005)
- Linux search memory pibolt: 35 s after (workers idle-ended), private MiB: 30.0 -> 39.2 (+30.5%, n=6/6, p=0.031)
