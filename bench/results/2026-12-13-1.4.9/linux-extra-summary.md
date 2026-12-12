# Added rows, Linux x64

## 1.4.1 / **1.4.9** (1.0.0 as the third build in the search table)

### Editor keys in long prompts (`editor_keys.py`, median of the keys of each run)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| 1,000-line prompt: key at the end, CPU ms | 6 | 0.946 / **0.464** (-50.9%*, p 0.005) |
| 1,000-line prompt: key in the middle, CPU ms | 6 | 0.846 / **0.425** (-49.8%*, p 0.005) |
| 1,000-line prompt: up arrow in the middle, CPU ms | 6 | 2.734 / **0.490** (-82.1%*, p 0.005) |
| 1,000-line prompt: echo at the end, ms | 6 | 0.891 / **0.402** (-54.9%*, p 0.005) |
| 3,000-line prompt: key at the end, CPU ms | 5 | 1.916 / **0.598** (-68.8%*, p 0.008) |
| 3,000-line prompt: key in the middle, CPU ms | 5 | 1.924 / **0.508** (-73.6%*, p 0.008) |
| 3,000-line prompt: up arrow in the middle, CPU ms | 5 | 50.058 / **0.791** (-98.4%*, p 0.008) |
| 3,000-line prompt: echo at the end, ms | 5 | 1.822 / **0.546** (-70.0%*, p 0.008) |

### Exit (`resume_quit.py`)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| `/quit` new session (fullscreen), keypress to exit, ms | 12 | 55.4 / **5.7** (-89.7%*, p <0.001) |
| `/quit` new session (fullscreen), CPU ms | 12 | 5.7 / **5.6** (-0.9%, p 0.582) |
| `/quit` after resuming 2,292 entries (fullscreen), keypress to exit, ms | 12 | 689.0 / **126.1** (-81.7%*, p <0.001) |
| `/quit` after resuming 2,292 entries (fullscreen), CPU ms | 12 | 693.5 / **132.4** (-80.9%*, p <0.001) |

### Per-turn cost against session length (`turn_cost.py`, paced 2 ms, per measured prompt / 5 model turns)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| rpc, 1,000 turns in the session: CPU ms per model turn | 16 | 11.07 / **9.43** (-14.8%*, p <0.001) |
| rpc, 4,000 turns in the session: CPU ms per model turn | 16 | 20.93 / **15.66** (-25.1%*, p <0.001) |
| tui, 1,000 turns in the session: CPU ms per model turn | 16 | 14.29 / **12.25** (-14.3%*, p <0.001) |
| tui, 4,000 turns in the session: CPU ms per model turn | 16 | 25.87 / **19.41** (-25.0%*, p <0.001) |
| fullscreen, 1,000 turns in the session: CPU ms per model turn | 16 | 14.70 / **12.87** (-12.5%*, p <0.001) |
| fullscreen, 4,000 turns in the session: CPU ms per model turn | 16 | 25.36 / **19.06** (-24.8%*, p <0.001) |
| fullscreen `/quit` after 1,000 turns, CPU ms | 4 | 55.3 / **44.1** (-20.3%*, p 0.030) |
| fullscreen `/quit` after 4,000 turns, CPU ms | 4 | 225.5 / **64.9** (-71.2%*, p 0.029) |

### Long session: 100 prompts, 500 model turns (`memory/account.py --scenario long`)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| long session, own memory MB at prompt 20 | 6 | 43.0 / **43.5** (+0.9%, p 0.810) |
| long session, own memory MB at prompt 60 | 6 | 57.0 / **45.1** (-20.9%*, p 0.005) |
| long session, own memory MB at prompt 100 | 6 | 75.2 / **49.0** (-34.7%*, p 0.005) |
| long session, own memory MB at prompt 100, 12s | 6 | 55.4 / **33.3** (-39.8%*, p 0.005) |
| long session, CPU ms at prompt 100 | 6 | 3,656 / **3,289** (-10.0%*, p 0.005) |

### `opensec-pi-todo` over 50 prompts (`long_session.py --prompts 50 --every 10 --package`), medians (range)

| prompts | what | 1.4.1/todo | 1.4.1/todo-ro | 1.4.9/todo | 1.4.9/todo-ro | 1.4.9/none | 1.4.9/todo vs 1.4.1/todo | 1.4.9/todo-ro vs 1.4.9/todo | 1.4.9/todo-ro vs 1.4.1/todo-ro |
|---:|---|---:|---:|---:|---:|---:|---|---|---|
| 10 | CPU ms per prompt | 14.5 (14.2-14.8), n 5 | 14.7 (14.4-14.9), n 5 | 14.8 (14.5-14.9), n 5 | 13.1 (12.5-13.6), n 10 | 11.0 (10.5-11.4), n 5 | 14.5 / **14.8** (+2.1%, p 0.101) | 14.8 / **13.1** (-11.5%*, p 0.003) | 14.7 / **13.1** (-10.9%*, p 0.003) |
| 20 | CPU ms per prompt | 21.1 (19.2-21.4), n 5 | 19.1 (18.1-20.5), n 5 | 20.4 (18.4-21.3), n 5 | 15.1 (14.2-16.4), n 10 | 12.4 (11.4-13.4), n 5 | 21.1 / **20.4** (-3.3%, p 0.398) | 20.4 / **15.1** (-26.2%*, p 0.003) | 19.1 / **15.1** (-21.2%*, p 0.003) |
| 30 | CPU ms per prompt | 28.9 (28.2-29.3), n 5 | 24.5 (23.3-29.1), n 5 | 28.7 (23.2-29.5), n 5 | 20.0 (17.6-21.5), n 10 | 17.0 (16.0-18.2), n 5 | 28.9 / **28.7** (-0.7%, p 1.000) | 28.7 / **20.0** (-30.3%*, p 0.003) | 24.5 / **20.0** (-18.4%*, p 0.003) |
| 40 | CPU ms per prompt | 34.0 (32.3-36.4), n 5 | 30.4 (29.9-35.9), n 5 | 34.9 (30.0-36.4), n 5 | 22.9 (19.1-24.6), n 10 | 20.2 (20.0-20.8), n 5 | 34.0 / **34.9** (+2.6%, p 0.917) | 34.9 / **22.9** (-34.5%*, p 0.003) | 30.4 / **22.9** (-24.8%*, p 0.003) |
| 50 | CPU ms per prompt | 39.9 (36.3-42.1), n 5 | 37.9 (34.2-43.2), n 5 | 41.0 (34.6-43.0), n 5 | 25.5 (21.0-28.8), n 10 | 21.6 (19.9-22.3), n 5 | 39.9 / **41.0** (+2.8%, p 0.835) | 41.0 / **25.5** (-37.9%*, p 0.003) | 37.9 / **25.5** (-32.8%*, p 0.003) |
| 50 | own memory MB | 58.1 (55.7-59.0), n 5 | 56.6 (55.9-63.4), n 5 | 56.5 (54.6-57.1), n 5 | 31.6 (30.4-32.2), n 10 | 23.6 (22.6-23.8), n 5 | 58.1 / **56.5** (-2.8%, p 0.095) | 56.5 / **31.6** (-44.2%*, p 0.003) | 56.6 / **31.6** (-44.3%*, p 0.003) |
| 50 | RSS MB | 156.3 (153.9-157.0), n 5 | 154.5 (112.6-161.4), n 5 | 157.6 (155.8-158.1), n 5 | 132.6 (109.2-133.2), n 10 | 98.5 (97.5-98.7), n 5 | 156.3 / **157.6** (+0.8%, p 0.060) | 157.6 / **132.6** (-15.9%*, p 0.003) | 154.5 / **132.6** (-14.2%, p 0.057) |

### `pi -p` with `opensec-pi-subagents` and `opensec-pi-todo`, starts in a new home (`ext_starts.py`)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| start 1 in a new home: CPU ms | 12 | 96.9 / **93.2** (-3.8%*, p 0.010) |
| start 1 in a new home: wall ms | 12 | 89.1 / **86.2** (-3.2%*, p 0.014) |
| start 1 in a new home: peak private MB | 12 | 35.8 / **36.2** (+1.0%*, p <0.001) |
| start 2 in a new home: CPU ms | 12 | 69.7 / **205.5** (+195.0%*, p <0.001) |
| start 2 in a new home: wall ms | 12 | 65.3 / **200.6** (+207.2%*, p <0.001) |
| start 2 in a new home: peak private MB | 12 | 28.3 / **41.9** (+48.1%*, p <0.001) |
| start 3 in a new home: CPU ms | 12 | 70.6 / **54.9** (-22.2%*, p <0.001) |
| start 3 in a new home: wall ms | 12 | 65.4 / **50.7** (-22.5%*, p <0.001) |
| start 3 in a new home: peak private MB | 12 | 28.2 / **27.7** (-1.9%*, p <0.001) |

### Search corpus (`search_bench.py`; `turn_ms`: tool call sent to Pi's next request)

| tree, condition | steps | median ms 1.4.1 / **1.4.9** / 1.0.0 | geometric mean 1.4.9 / 1.4.1 (p) | CPU 1.4.9 / 1.4.1 (p) | 1.4.9 / 1.0.0 | 1.4.1 / 1.0.0 | same results |
|---|---:|---|---|---|---|---|---|
| linux, cold | 26 | 56.7 / **24.0** / 57.4 | **0.47*** (p <0.001) | 0.38* (p <0.001) | 0.40 | 0.84 | 26 of 26 |
| linux, fresh | 26 | 50.4 / **18.9** / 50.5 | **0.50*** (p <0.001) | 0.61* (p <0.001) | 0.40 | 0.80 | 26 of 26 |
| linux, warm | 26 | 50.5 / **6.4** / 50.3 | **0.22*** (p <0.001) | 0.14* (p <0.001) | 0.18 | 0.83 | 26 of 26 |
| pibolt, cold | 83 | 62.2 / **33.6** / 69.5 | **0.37*** (p <0.001) | 0.43* (p <0.001) | 0.36 | 0.98 | 83 of 83 |
| pibolt, fresh | 83 | 51.0 / **23.2** / 48.0 | **0.42*** (p <0.001) | 0.54* (p <0.001) | 0.42 | 1.00 | 83 of 83 |
| pibolt, warm | 83 | 52.6 / **20.3** / 48.6 | **0.21*** (p <0.001) | 0.23* (p <0.001) | 0.22 | 1.03 | 83 of 83 |

### Memory with the search workers and kept walks (`scripts/search_memory.py`, Private_Dirty)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| linux: started, before the first call, private MiB | 6 | 9.7 / **9.8** (+0.5%, p 0.624) |
| linux: peak during the calls, private MiB | 6 | 509.2 / **703.2** (+38.1%*, p 0.005) |
| linux: at the request after the last call, private MiB | 6 | 406.3 / **525.6** (+29.4%*, p 0.020) |
| linux: 1 s after the last call, private MiB | 6 | 157.3 / **307.0** (+95.1%*, p 0.020) |
| linux: 12 s after, private MiB | 6 | 45.9 / **87.9** (+91.6%*, p 0.005) |
| linux: 35 s after (workers idle-ended), private MiB | 6 | 27.1 / **31.6** (+16.7%*, p 0.005) |
| linux: threads, most during the calls | 6 | 30 / **48** (+61.7%*, p 0.005) |
| linux: threads 35 s after | 6 | 28.0 / **44.5** (+58.9%*, p 0.005) |
| linux: seconds for all calls | 6 | 14.7 / **3.5** (-76.2%*, p 0.005) |
| pibolt: started, before the first call, private MiB | 6 | 10.0 / **10.1** (+1.0%, p 0.377) |
| pibolt: peak during the calls, private MiB | 6 | 269.5 / **323.4** (+20.0%*, p 0.005) |
| pibolt: at the request after the last call, private MiB | 6 | 211.3 / **303.9** (+43.8%*, p 0.005) |
| pibolt: 1 s after the last call, private MiB | 6 | 57.3 / **104.0** (+81.4%, p 0.128) |
| pibolt: 12 s after, private MiB | 6 | 52.2 / **92.2** (+76.5%, p 0.230) |
| pibolt: 35 s after (workers idle-ended), private MiB | 6 | 24.9 / **25.6** (+3.2%, p 0.936) |
| pibolt: threads, most during the calls | 6 | 29 / **37** (+27.6%*, p 0.006) |
| pibolt: threads 35 s after | 6 | 27.0 / **33.0** (+22.2%*, p 0.046) |
| pibolt: seconds for all calls | 6 | 21.7 / **1.6** (-92.4%*, p 0.005) |

### Worse beyond noise (> 3%, p < 0.05)

- Linux search memory linux: peak during the calls, private MiB: 509.2 -> 703.2 (+38.1%, n=6/6, p=0.005)
- Linux search memory linux: at the request after the last call, private MiB: 406.3 -> 525.6 (+29.4%, n=6/6, p=0.020)
- Linux search memory linux: 1 s after the last call, private MiB: 157.3 -> 307.0 (+95.1%, n=6/6, p=0.020)
- Linux search memory linux: 12 s after, private MiB: 45.9 -> 87.9 (+91.6%, n=6/6, p=0.005)
- Linux search memory linux: 35 s after (workers idle-ended), private MiB: 27.1 -> 31.6 (+16.7%, n=6/6, p=0.005)
- Linux search memory pibolt: peak during the calls, private MiB: 269.5 -> 323.4 (+20.0%, n=6/6, p=0.005)
- Linux search memory pibolt: at the request after the last call, private MiB: 211.3 -> 303.9 (+43.8%, n=6/6, p=0.005)

## 1.0.0 / **1.4.9**

### Editor keys in long prompts (`editor_keys.py`, median of the keys of each run)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| 1,000-line prompt: key at the end, CPU ms | 6 | 1.128 / **0.464** (-58.9%*, p 0.005) |
| 1,000-line prompt: key in the middle, CPU ms | 6 | 1.067 / **0.425** (-60.2%*, p 0.005) |
| 1,000-line prompt: up arrow in the middle, CPU ms | 6 | 2.768 / **0.490** (-82.3%*, p 0.005) |
| 1,000-line prompt: echo at the end, ms | 6 | 1.034 / **0.402** (-61.1%*, p 0.005) |
| 3,000-line prompt: key at the end, CPU ms | 5 | 2.226 / **0.598** (-73.1%*, p 0.012) |
| 3,000-line prompt: key in the middle, CPU ms | 5 | 2.106 / **0.508** (-75.9%*, p 0.012) |
| 3,000-line prompt: up arrow in the middle, CPU ms | 5 | 50.073 / **0.791** (-98.4%*, p 0.012) |
| 3,000-line prompt: echo at the end, ms | 5 | 2.099 / **0.546** (-74.0%*, p 0.012) |

### Exit (`resume_quit.py`)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| `/quit` new session (fullscreen), keypress to exit, ms | 12 | 55.0 / **5.7** (-89.6%*, p <0.001) |
| `/quit` new session (fullscreen), CPU ms | 12 | 5.3 / **5.6** (+4.7%, p 0.450) |
| `/quit` after resuming 2,292 entries (fullscreen), keypress to exit, ms | 12 | 464.1 / **126.1** (-72.8%*, p <0.001) |
| `/quit` after resuming 2,292 entries (fullscreen), CPU ms | 12 | 437.3 / **132.4** (-69.7%*, p <0.001) |

### Per-turn cost against session length (`turn_cost.py`, paced 2 ms, per measured prompt / 5 model turns)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| rpc, 1,000 turns in the session: CPU ms per model turn | 16 | 13.90 / **9.43** (-32.1%*, p <0.001) |
| rpc, 4,000 turns in the session: CPU ms per model turn | 16 | 31.81 / **15.66** (-50.8%*, p <0.001) |
| tui, 1,000 turns in the session: CPU ms per model turn | 16 | 21.94 / **12.25** (-44.2%*, p <0.001) |
| tui, 4,000 turns in the session: CPU ms per model turn | 16 | 53.18 / **19.41** (-63.5%*, p <0.001) |
| fullscreen, 1,000 turns in the session: CPU ms per model turn | 16 | 19.80 / **12.87** (-35.0%*, p <0.001) |
| fullscreen, 4,000 turns in the session: CPU ms per model turn | 16 | 39.14 / **19.06** (-51.3%*, p <0.001) |
| fullscreen `/quit` after 1,000 turns, CPU ms | 4 | 71.0 / **44.1** (-37.9%*, p 0.030) |
| fullscreen `/quit` after 4,000 turns, CPU ms | 4 | 271.4 / **64.9** (-76.1%*, p 0.029) |

### Long session: 100 prompts, 500 model turns (`memory/account.py --scenario long`)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| long session, own memory MB at prompt 20 | 6 | 53.3 / **43.5** (-18.5%*, p 0.005) |
| long session, own memory MB at prompt 60 | 6 | 80.5 / **45.1** (-44.0%*, p 0.005) |
| long session, own memory MB at prompt 100 | 6 | 104.8 / **49.0** (-53.2%*, p 0.005) |
| long session, own memory MB at prompt 100, 12s | 6 | 75.2 / **33.3** (-55.7%*, p 0.005) |
| long session, CPU ms at prompt 100 | 6 | 4,496 / **3,289** (-26.8%*, p 0.005) |

### `opensec-pi-todo` over 50 prompts (`long_session.py --prompts 50 --every 10 --package`), medians (range)

| prompts | what | 1.0.0/todo | 1.4.9/todo | 1.4.9/todo-ro | 1.4.9/none | 1.4.9/todo vs 1.0.0/todo | 1.4.9/todo-ro vs 1.4.9/todo |
|---:|---|---:|---:|---:|---:|---|---|
| 10 | CPU ms per prompt | 17.7 (17.5-17.8), n 5 | 14.8 (14.5-14.9), n 5 | 13.1 (13.0-13.3), n 5 | 11.0 (10.5-11.4), n 5 | 17.7 / **14.8** (-16.4%*, p 0.012) | 14.8 / **13.1** (-11.5%*, p 0.012) |
| 20 | CPU ms per prompt | 22.2 (21.6-23.2), n 5 | 20.4 (18.4-21.3), n 5 | 15.3 (14.4-16.4), n 5 | 12.4 (11.4-13.4), n 5 | 22.2 / **20.4** (-8.1%*, p 0.012) | 20.4 / **15.3** (-25.0%*, p 0.012) |
| 30 | CPU ms per prompt | 27.0 (26.2-30.4), n 5 | 28.7 (23.2-29.5), n 5 | 20.3 (18.1-21.5), n 5 | 17.0 (16.0-18.2), n 5 | 27.0 / **28.7** (+6.3%, p 1.000) | 28.7 / **20.3** (-29.3%*, p 0.012) |
| 40 | CPU ms per prompt | 37.4 (32.1-41.1), n 5 | 34.9 (30.0-36.4), n 5 | 23.0 (19.3-24.6), n 5 | 20.2 (20.0-20.8), n 5 | 37.4 / **34.9** (-6.7%, p 0.210) | 34.9 / **23.0** (-34.1%*, p 0.012) |
| 50 | CPU ms per prompt | 46.2 (40.1-50.2), n 5 | 41.0 (34.6-43.0), n 5 | 24.8 (21.7-26.8), n 5 | 21.6 (19.9-22.3), n 5 | 46.2 / **41.0** (-11.3%, p 0.095) | 41.0 / **24.8** (-39.5%*, p 0.012) |
| 50 | own memory MB | 73.0 (71.0-76.9), n 5 | 56.5 (54.6-57.1), n 5 | 31.4 (31.2-31.8), n 5 | 23.6 (22.6-23.8), n 5 | 73.0 / **56.5** (-22.6%*, p 0.012) | 56.5 / **31.4** (-44.4%*, p 0.012) |
| 50 | RSS MB | 179.6 (177.4-183.3), n 5 | 157.6 (155.8-158.1), n 5 | 132.4 (132.3-132.8), n 5 | 98.5 (97.5-98.7), n 5 | 179.6 / **157.6** (-12.2%*, p 0.012) | 157.6 / **132.4** (-16.0%*, p 0.012) |

### `pi -p` with `opensec-pi-subagents` and `opensec-pi-todo`, starts in a new home (`ext_starts.py`)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| start 1 in a new home: CPU ms | 12 | 108.5 / **93.2** (-14.1%*, p <0.001) |
| start 1 in a new home: wall ms | 12 | 98.8 / **86.2** (-12.7%*, p <0.001) |
| start 1 in a new home: peak private MB | 12 | 42.8 / **36.2** (-15.4%*, p <0.001) |
| start 2 in a new home: CPU ms | 12 | 93.6 / **205.5** (+119.5%*, p <0.001) |
| start 2 in a new home: wall ms | 12 | 85.8 / **200.6** (+133.8%*, p <0.001) |
| start 2 in a new home: peak private MB | 12 | 40.1 / **41.9** (+4.5%*, p <0.001) |
| start 3 in a new home: CPU ms | 12 | 93.5 / **54.9** (-41.3%*, p <0.001) |
| start 3 in a new home: wall ms | 12 | 85.2 / **50.7** (-40.5%*, p <0.001) |
| start 3 in a new home: peak private MB | 12 | 40.1 / **27.7** (-31.0%*, p <0.001) |

### Search corpus (`search_bench.py`; `turn_ms`: tool call sent to Pi's next request)

| tree, condition | steps | median ms 1.0.0 / **1.4.9** / none | geometric mean 1.4.9 / 1.0.0 (p) | CPU 1.4.9 / 1.0.0 (p) | 1.4.9 / none | 1.0.0 / none | same results |
|---|---:|---|---|---|---|---|---|
| linux, cold | 26 | 57.4 / **24.0** / - | **0.40*** (p <0.001) | 0.33* (p 0.027) | - | - | 21 of 26 |
| linux, fresh | 26 | 50.5 / **18.9** / - | **0.40*** (p <0.001) | 0.49* (p <0.001) | - | - | 21 of 26 |
| linux, warm | 26 | 50.3 / **6.4** / - | **0.18*** (p <0.001) | 0.12* (p <0.001) | - | - | 21 of 26 |
| pibolt, cold | 83 | 69.5 / **33.6** / - | **0.36*** (p <0.001) | 0.47* (p 0.005) | - | - | 75 of 83 |
| pibolt, fresh | 83 | 48.0 / **23.2** / - | **0.42*** (p <0.001) | 0.58* (p <0.001) | - | - | 75 of 83 |
| pibolt, warm | 83 | 48.6 / **20.3** / - | **0.22*** (p <0.001) | 0.26* (p <0.001) | - | - | 75 of 83 |

### Worse beyond noise (> 3%, p < 0.05)

- none
