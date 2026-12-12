# Added rows, macOS arm64

## 1.4.1 / **1.4.9**

### Editor keys in long prompts (`editor_keys.py`, median of the keys of each run)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| 1,000-line prompt: echo at the end, ms | 6 | 0.965 / **0.517** (-46.4%*, p 0.013) |
| 1,000-line prompt: key at the end, instructions M | 6 | 11.53 / **1.47** (-87.3%*, p 0.005) |
| 1,000-line prompt: key in the middle, instructions M | 6 | 11.34 / **1.29** (-88.6%*, p 0.005) |

### Exit (`resume_quit.py`)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| `/quit` new session (fullscreen), keypress to exit, ms | 6 | 55.5 / **3.1** (-94.4%*, p 0.005) |
| `/quit` new session (fullscreen), instructions M | 4 | 9 / **9** (-3.9%, p 1.000) |
| `/quit` after resuming 2,292 entries (fullscreen), keypress to exit, ms | 6 | 544.8 / **71.8** (-86.8%*, p 0.005) |
| `/quit` after resuming 2,292 entries (fullscreen), instructions M | 5 | 5,977 / **1,025** (-82.8%*, p 0.012) |

### Per-turn cost against session length (`turn_cost.py`, paced 2 ms, per measured prompt / 5 model turns)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| rpc, 1,000 turns in the session: instructions M per model turn | 8 | 49.74 / **38.88** (-21.8%*, p <0.001) |
| rpc, 4,000 turns in the session: instructions M per model turn | 8 | 126.05 / **79.49** (-36.9%*, p <0.001) |
| fullscreen, 1,000 turns in the session: instructions M per model turn | 8 | 62.67 / **50.19** (-19.9%*, p <0.001) |
| fullscreen, 4,000 turns in the session: instructions M per model turn | 8 | 139.95 / **91.32** (-34.7%*, p <0.001) |
| fullscreen `/quit` after 1,000 turns, instructions M | 1 | 467.2 / **331.9** (-28.9%, p -) |
| fullscreen `/quit` after 4,000 turns, instructions M | 1 | 1,788 / **460.7** (-74.2%, p -) |

### Long session: 100 prompts, 500 model turns (`memory/account.py --scenario long`)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| long session, own memory MB at prompt 20 | 4 | 39.1 / **40.0** (+2.0%, p 0.885) |
| long session, own memory MB at prompt 60 | 4 | 43.5 / **40.7** (-6.5%, p 0.112) |
| long session, own memory MB at prompt 100 | 4 | 44.6 / **40.3** (-9.7%, p 0.112) |
| long session, own memory MB at prompt 100, 12s | 4 | 36.2 / **30.1** (-17.1%*, p 0.030) |
| long session, CPU ms at prompt 100 | 4 | 2,863 / **2,563** (-10.5%, p 0.665) |

### `opensec-pi-todo` over 50 prompts (`long_session.py --prompts 50 --every 10 --package`), medians (range)

| prompts | what | 1.4.1/todo | 1.4.1/todo-ro | 1.4.9/todo | 1.4.9/todo-ro | 1.4.9/none | 1.4.9/todo vs 1.4.1/todo | 1.4.9/todo-ro vs 1.4.9/todo | 1.4.9/todo-ro vs 1.4.1/todo-ro |
|---:|---|---:|---:|---:|---:|---:|---|---|---|
| 10 | instructions M per prompt | 90.8 (89.6-91.9), n 5 | 89.4 (86.8-90.0), n 5 | 91.0 (89.3-94.5), n 5 | 68.0 (67.5-70.4), n 10 | 55.0 (54.6-55.4), n 5 | 90.8 / **91.0** (+0.2%, p 0.835) | 91.0 / **68.0** (-25.3%*, p 0.003) | 89.4 / **68.0** (-23.9%*, p 0.003) |
| 20 | instructions M per prompt | 128.3 (126.9-136.0), n 5 | 126.6 (126.0-129.6), n 5 | 128.9 (127.3-133.0), n 5 | 80.7 (77.9-83.5), n 10 | 69.5 (68.0-69.9), n 5 | 128.3 / **128.9** (+0.5%, p 0.834) | 128.9 / **80.7** (-37.4%*, p 0.003) | 126.6 / **80.7** (-36.3%*, p 0.003) |
| 30 | instructions M per prompt | 177.5 (176.7-180.7), n 5 | 178.0 (175.6-181.7), n 5 | 176.7 (173.2-179.4), n 5 | 96.3 (92.1-99.2), n 10 | 83.2 (82.0-90.2), n 5 | 177.5 / **176.7** (-0.5%, p 0.116) | 176.7 / **96.3** (-45.5%*, p 0.003) | 178.0 / **96.3** (-45.9%*, p 0.003) |
| 40 | instructions M per prompt | 223.5 (219.3-230.7), n 5 | 226.2 (221.5-228.2), n 5 | 220.5 (218.5-224.0), n 5 | 112.1 (108.5-115.6), n 10 | 99.8 (97.7-105.6), n 5 | 223.5 / **220.5** (-1.3%, p 0.346) | 220.5 / **112.1** (-49.2%*, p 0.003) | 226.2 / **112.1** (-50.5%*, p 0.003) |
| 50 | instructions M per prompt | 271.4 (265.7-276.9), n 5 | 275.8 (274.0-277.6), n 5 | 269.9 (264.6-276.0), n 5 | 131.8 (123.9-138.8), n 10 | 114.5 (113.3-116.1), n 5 | 271.4 / **269.9** (-0.6%, p 0.676) | 269.9 / **131.8** (-51.2%*, p 0.003) | 275.8 / **131.8** (-52.2%*, p 0.003) |
| 50 | own memory MB | 51.8 (48.1-58.0), n 5 | 51.8 (50.8-55.7), n 5 | 49.8 (48.8-56.2), n 5 | 32.7 (31.2-33.6), n 10 | 24.3 (23.7-24.6), n 5 | 51.8 / **49.8** (-3.9%, p 0.402) | 49.8 / **32.7** (-34.3%*, p 0.003) | 51.8 / **32.7** (-36.9%*, p 0.003) |
| 50 | RSS MB | 116.6 (112.7-118.0), n 5 | 117.0 (115.9-121.1), n 5 | 118.6 (117.2-128.8), n 5 | 89.9 (88.5-90.9), n 10 | 65.8 (65.0-66.3), n 5 | 116.6 / **118.6** (+1.7%*, p 0.037) | 118.6 / **89.9** (-24.2%*, p 0.003) | 117.0 / **89.9** (-23.2%*, p 0.003) |

### `pi -p` with `opensec-pi-subagents` and `opensec-pi-todo`, starts in a new home (`ext_starts.py`)

| Measurement | n | 1.4.1 / **1.4.9** |
|---|---:|---|
| start 1 in a new home: instructions M | 8 | 580 / **572** (-1.3%, p 0.462) |
| start 1 in a new home: peak footprint MB | 8 | 39.8 / **40.1** (+0.8%, p 0.556) |
| start 2 in a new home: instructions M | 8 | 416 / **1,644** (+294.9%*, p <0.001) |
| start 2 in a new home: peak footprint MB | 8 | 31.6 / **44.3** (+40.3%*, p <0.001) |
| start 3 in a new home: instructions M | 8 | 417 / **322** (-22.8%*, p <0.001) |
| start 3 in a new home: peak footprint MB | 8 | 31.8 / **31.0** (-2.4%*, p 0.004) |

### Search corpus (`search_bench.py`; `turn_ms`: tool call sent to Pi's next request)

| tree, condition | steps | median ms 1.4.1 / **1.4.9** | geometric mean 1.4.9 / 1.4.1 (p) | instructions 1.4.9 / 1.4.1 (p) | same results |
|---|---:|---|---|---|---|
| pibolt, fresh | 83 | 84.9 / **43.8** | **0.51*** (p <0.001) | 0.54* (p <0.001) | 83 of 83 |
| pibolt, warm | 83 | 64.5 / **33.0** | **0.34*** (p <0.001) | 0.12* (p <0.001) | 83 of 83 |

### Worse beyond noise (> 3%, p < 0.05)

- none

## 1.0.0 / **1.4.9**

### Editor keys in long prompts (`editor_keys.py`, median of the keys of each run)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| 1,000-line prompt: echo at the end, ms | 6 | 0.971 / **0.517** (-46.8%*, p 0.013) |
| 1,000-line prompt: key at the end, instructions M | 6 | 11.87 / **1.47** (-87.6%*, p 0.005) |
| 1,000-line prompt: key in the middle, instructions M | 6 | 11.67 / **1.29** (-88.9%*, p 0.005) |

### Exit (`resume_quit.py`)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| `/quit` new session (fullscreen), keypress to exit, ms | 6 | 55.2 / **3.1** (-94.4%*, p 0.005) |
| `/quit` new session (fullscreen), instructions M | 4 | 7 / **9** (+24.3%*, p 0.014) |
| `/quit` after resuming 2,292 entries (fullscreen), keypress to exit, ms | 6 | 364.4 / **71.8** (-80.3%*, p 0.005) |
| `/quit` after resuming 2,292 entries (fullscreen), instructions M | 5 | 3,505 / **1,025** (-70.7%*, p 0.012) |

### Per-turn cost against session length (`turn_cost.py`, paced 2 ms, per measured prompt / 5 model turns)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| rpc, 1,000 turns in the session: instructions M per model turn | 8 | 80.49 / **38.88** (-51.7%*, p <0.001) |
| rpc, 4,000 turns in the session: instructions M per model turn | 8 | 226.80 / **79.49** (-65.0%*, p <0.001) |
| fullscreen, 1,000 turns in the session: instructions M per model turn | 8 | 117.15 / **50.19** (-57.2%*, p <0.001) |
| fullscreen, 4,000 turns in the session: instructions M per model turn | 8 | 279.52 / **91.32** (-67.3%*, p <0.001) |
| fullscreen `/quit` after 1,000 turns, instructions M | 1 | 562.8 / **331.9** (-41.0%, p -) |
| fullscreen `/quit` after 4,000 turns, instructions M | 1 | 2,127 / **460.7** (-78.3%, p -) |

### Long session: 100 prompts, 500 model turns (`memory/account.py --scenario long`)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| long session, own memory MB at prompt 20 | 4 | 48.6 / **40.0** (-17.9%*, p 0.030) |
| long session, own memory MB at prompt 60 | 4 | 52.1 / **40.7** (-21.9%*, p 0.030) |
| long session, own memory MB at prompt 100 | 4 | 56.2 / **40.3** (-28.3%*, p 0.030) |
| long session, own memory MB at prompt 100, 12s | 4 | 46.3 / **30.1** (-35.1%*, p 0.030) |
| long session, CPU ms at prompt 100 | 4 | 3,675 / **2,563** (-30.3%, p 0.112) |

### `opensec-pi-todo` over 50 prompts (`long_session.py --prompts 50 --every 10 --package`), medians (range)

| prompts | what | 1.0.0/todo | 1.4.9/todo | 1.4.9/todo-ro | 1.4.9/none | 1.4.9/todo vs 1.0.0/todo | 1.4.9/todo-ro vs 1.4.9/todo |
|---:|---|---:|---:|---:|---:|---|---|
| 10 | instructions M per prompt | 115.6 (114.0-119.5), n 5 | 91.0 (89.3-94.5), n 5 | 69.1 (68.0-70.4), n 5 | 55.0 (54.6-55.4), n 5 | 115.6 / **91.0** (-21.3%*, p 0.012) | 91.0 / **69.1** (-24.1%*, p 0.012) |
| 20 | instructions M per prompt | 158.3 (155.2-164.9), n 5 | 128.9 (127.3-133.0), n 5 | 79.9 (77.9-83.5), n 5 | 69.5 (68.0-69.9), n 5 | 158.3 / **128.9** (-18.6%*, p 0.012) | 128.9 / **79.9** (-38.0%*, p 0.012) |
| 30 | instructions M per prompt | 211.8 (209.0-219.3), n 5 | 176.7 (173.2-179.4), n 5 | 97.6 (93.1-99.2), n 5 | 83.2 (82.0-90.2), n 5 | 211.8 / **176.7** (-16.6%*, p 0.012) | 176.7 / **97.6** (-44.8%*, p 0.012) |
| 40 | instructions M per prompt | 265.1 (263.4-270.2), n 5 | 220.5 (218.5-224.0), n 5 | 108.9 (108.5-110.9), n 5 | 99.8 (97.7-105.6), n 5 | 265.1 / **220.5** (-16.8%*, p 0.012) | 220.5 / **108.9** (-50.6%*, p 0.012) |
| 50 | instructions M per prompt | 316.8 (314.4-319.5), n 5 | 269.9 (264.6-276.0), n 5 | 129.8 (123.9-132.3), n 5 | 114.5 (113.3-116.1), n 5 | 316.8 / **269.9** (-14.8%*, p 0.012) | 269.9 / **129.8** (-51.9%*, p 0.012) |
| 50 | own memory MB | 62.2 (59.3-69.2), n 5 | 49.8 (48.8-56.2), n 5 | 32.0 (31.2-33.0), n 5 | 24.3 (23.7-24.6), n 5 | 62.2 / **49.8** (-19.9%*, p 0.012) | 49.8 / **32.0** (-35.7%*, p 0.012) |
| 50 | RSS MB | 143.7 (135.5-148.3), n 5 | 118.6 (117.2-128.8), n 5 | 88.9 (88.5-90.2), n 5 | 65.8 (65.0-66.3), n 5 | 143.7 / **118.6** (-17.5%*, p 0.012) | 118.6 / **88.9** (-25.0%*, p 0.012) |

### `pi -p` with `opensec-pi-subagents` and `opensec-pi-todo`, starts in a new home (`ext_starts.py`)

| Measurement | n | 1.0.0 / **1.4.9** |
|---|---:|---|
| start 1 in a new home: instructions M | 8 | 733 / **572** (-22.0%*, p <0.001) |
| start 1 in a new home: peak footprint MB | 8 | 42.2 / **40.1** (-5.1%*, p <0.001) |
| start 2 in a new home: instructions M | 8 | 640 / **1,644** (+156.8%*, p <0.001) |
| start 2 in a new home: peak footprint MB | 8 | 40.0 / **44.3** (+10.9%*, p <0.001) |
| start 3 in a new home: instructions M | 8 | 640 / **322** (-49.7%*, p <0.001) |
| start 3 in a new home: peak footprint MB | 8 | 40.0 / **31.0** (-22.6%*, p <0.001) |

### Search corpus (`search_bench.py`; `turn_ms`: tool call sent to Pi's next request)

| tree, condition | steps | median ms 1.0.0 / **1.4.9** | geometric mean 1.4.9 / 1.0.0 (p) | instructions 1.4.9 / 1.0.0 (p) | same results |
|---|---:|---|---|---|---|
| pibolt, fresh | 83 | 78.9 / **43.8** | **0.52*** (p <0.001) | 0.53* (p <0.001) | 75 of 83 |
| pibolt, warm | 83 | 63.3 / **33.0** | **0.33*** (p <0.001) | 0.12* (p <0.001) | 75 of 83 |

### Worse beyond noise (> 3%, p < 0.05)

- macOS `/quit` new session (fullscreen), instructions M: 7 -> 9 (+24.3%, n=6/4, p=0.014)
