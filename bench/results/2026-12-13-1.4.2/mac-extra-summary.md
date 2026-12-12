
### Editor keys in long prompts (`editor_keys.py`, median of the keys of each run)

| Measurement | n | 1.4.1 / **candidate-ts** |
|---|---:|---|
| 1,000-line prompt: echo at the end, ms | 3 | 0.941 / **0.446** (-52.6%, p 0.216) |
| 1,000-line prompt: key at the end, instructions M | 3 | 11.54 / **1.46** (-87.4%, p 0.052) |
| 1,000-line prompt: key in the middle, instructions M | 3 | 11.31 / **1.29** (-88.6%, p 0.052) |

### Exit (`resume_quit.py`)

| Measurement | n | 1.4.1 / **candidate-ts** |
|---|---:|---|
| `/quit` new session (fullscreen), keypress to exit, ms | 6 | 56.0 / **4.8** (-91.3%*, p 0.005) |
| `/quit` new session (fullscreen), instructions M | 5 | 9 / **8** (-8.8%, p 0.398) |
| `/quit` after resuming 2,292 entries (fullscreen), keypress to exit, ms | 6 | 1,029 / **1,074** (+4.4%, p 0.689) |
| `/quit` after resuming 2,292 entries (fullscreen), instructions M | 2 | 5,934 / **6,014** (+1.3%, p -) |

### Per-turn cost against session length (`turn_cost.py`, paced 2 ms, per measured prompt / 5 model turns)

| Measurement | n | 1.4.1 / **candidate-ts** |
|---|---:|---|
| rpc, 10 turns in the session: instructions M per model turn | 8 | 26.63 / **25.75** (-3.3%, p 0.052) |
| rpc, 1,000 turns in the session: instructions M per model turn | 8 | 50.31 / **47.09** (-6.4%*, p 0.010) |
| rpc, 4,000 turns in the session: instructions M per model turn | 8 | 128.75 / **114.91** (-10.8%*, p 0.010) |
| fullscreen, 10 turns in the session: instructions M per model turn | 8 | 36.35 / **36.04** (-0.9%, p 0.431) |
| fullscreen, 1,000 turns in the session: instructions M per model turn | 8 | 67.18 / **58.00** (-13.7%, p 0.318) |
| fullscreen, 4,000 turns in the session: instructions M per model turn | 4 | 139.34 / **125.24** (-10.1%*, p 0.008) |
| fullscreen `/quit` after 10 turns, instructions M | 2 | 24.8 / **24.2** (-2.0%, p -) |
| fullscreen `/quit` after 1,000 turns, instructions M | 2 | 463.5 / **468.6** (+1.1%, p -) |
| fullscreen `/quit` after 4,000 turns, instructions M | 1 | 1,775 / **1,825** (+2.8%, p -) |

### Long session: 100 prompts, 500 model turns (`memory/account.py --scenario long`)

| Measurement | n | 1.4.1 / **candidate-ts** |
|---|---:|---|
| long session, own memory MB at prompt 20 | 4 | 40.5 / **36.2** (-10.5%*, p 0.030) |
| long session, own memory MB at prompt 60 | 4 | 50.3 / **34.4** (-31.7%*, p 0.030) |
| long session, own memory MB at prompt 100 | 4 | 56.5 / **38.9** (-31.1%, p 0.112) |
| long session, own memory MB at prompt 100, 12s | 4 | 56.5 / **37.6** (-33.4%, p 0.110) |
| long session, CPU ms at prompt 100 | 4 | 5,646 / **6,385** (+13.1%, p 0.112) |

### Search corpus (`search_bench.py`; `turn_ms`: tool call sent to Pi's next request)

| tree, condition | steps | median ms 1.4.1 / **candidate-ts** | geometric mean candidate-ts / 1.4.1 (p) | instructions candidate-ts / 1.4.1 (p) | same results |
|---|---:|---|---|---|---|
| pibolt, fresh | 83 | 296.1 / **176.7** | **0.46*** (p <0.001) | 0.60* (p 0.001) | 83 of 83 |
| pibolt, warm | 83 | 387.3 / **125.4** | **0.22*** (p <0.001) | 0.14* (p <0.001) | 83 of 83 |

### Worse beyond noise (> 3%, p < 0.05)

- none
