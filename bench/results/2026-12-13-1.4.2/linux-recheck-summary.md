| Recheck | n | 1.4.1 / **candidate** |
|---|---:|---|
| Large tree, grep `function` in `pi -p`, client CPU ms (24 runs) | 24 | 59.9 / **76.2** (+27.2%*, p <0.001) |
| Large tree, grep `function` in `pi -p`, elapsed ms (24 runs) | 24 | 40.2 / **43.9** (+9.4%*, p <0.001) |
| Large tree, grep `function` in `pi -p`, peak private MiB (24 runs) | 24 | 29.3 / **38.7** (+32.1%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, client CPU ms (24 runs) | 24 | 101.2 / **116.4** (+15.0%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, elapsed ms (24 runs) | 24 | 55.8 / **68.1** (+22.1%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, peak private MiB (24 runs) | 24 | 38.5 / **38.5** (+0.1%, p 0.678) |
| Large tree, grep `function` in `pi -p`, client CPU ms (pinned to one CPU: no search workers, 12 runs) | 12 | 45.9 / **47.1** (+2.7%*, p 0.009) |
| Large tree, grep `function` in `pi -p`, elapsed ms (pinned to one CPU: no search workers, 12 runs) | 12 | 47.5 / **48.1** (+1.3%, p 0.175) |
| Large tree, grep `function` in `pi -p`, peak private MiB (pinned to one CPU: no search workers, 12 runs) | 12 | 25.4 / **26.6** (+4.5%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, client CPU ms (pinned to one CPU: no search workers, 12 runs) | 12 | 72.4 / **81.8** (+13.0%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, elapsed ms (pinned to one CPU: no search workers, 12 runs) | 12 | 73.6 / **82.8** (+12.6%*, p <0.001) |
| Large tree, find `readme*` in `pi -p`, peak private MiB (pinned to one CPU: no search workers, 12 runs) | 12 | 34.8 / **35.7** (+2.4%*, p <0.001) |
| Large tree, find `readme*`, client CPU ms: 1.4.1 / **diagnostic build without kept-walk recording** (12 runs) | 12 | 101.8 / **101.6** (-0.2%, p 0.931) |
| Large tree, find `readme*`, client CPU ms: diagnostic build without kept-walk recording / **candidate** (12 runs) | 12 | 101.6 / **115.9** (+14.0%*, p <0.001) |
| Large tree, find `readme*`, elapsed ms: 1.4.1 / **diagnostic build without kept-walk recording** (12 runs) | 12 | 56.2 / **56.7** (+1.0%, p 0.507) |
| Large tree, find `readme*`, elapsed ms: diagnostic build without kept-walk recording / **candidate** (12 runs) | 12 | 56.7 / **68.5** (+20.7%*, p <0.001) |
| 60,000-character answer, CPU ms per frame (12 more orders) | 12 | 0.481 / **0.475** (-1.2%, p 0.561) |
| `/quit` after resuming 2,292 entries, keypress to exit, ms (pinned to one CPU, 12 runs) | 12 | 775.6 / **714.2** (-7.9%*, p <0.001) |
| `/quit` after resuming 2,292 entries, CPU ms (pinned to one CPU, 12 runs) | 12 | 690.2 / **679.5** (-1.6%*, p 0.006) |
| fullscreen `/quit` after 4,000 turns, CPU ms (10 runs) | 10 | 217.1 / **216.9** (-0.1%, p 0.880) |
| search memory, kernel corpus, holds to 120 s: start_mb | 4 | 9.7 / **9.8** (+1.2%*, p 0.029) |
| search memory, kernel corpus, holds to 120 s: peak_mb | 4 | 503.6 / **727.1** (+44.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: max_threads | 4 | 30.0 / **47.5** (+58.3%*, p 0.027) |
| search memory, kernel corpus, holds to 120 s: last_call_mb | 4 | 343.7 / **378.4** (+10.1%, p 0.885) |
| search memory, kernel corpus, holds to 120 s: calls_s | 4 | 14.8 / **3.4** (-77.3%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after1s_mb | 4 | 89.6 / **344.2** (+284.1%, p 0.061) |
| search memory, kernel corpus, holds to 120 s: after1s_threads | 4 | 30.0 / **47.5** (+58.3%*, p 0.028) |
| search memory, kernel corpus, holds to 120 s: after35s_mb | 4 | 25.8 / **95.3** (+269.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after35s_threads | 4 | 28.0 / **42.5** (+51.8%*, p 0.027) |
| search memory, kernel corpus, holds to 120 s: after60s_mb | 4 | 25.8 / **95.2** (+269.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after60s_threads | 4 | 28.0 / **41.5** (+48.2%*, p 0.027) |
| search memory, kernel corpus, holds to 120 s: after120s_mb | 4 | 25.8 / **95.2** (+269.4%*, p 0.030) |
| search memory, kernel corpus, holds to 120 s: after120s_threads | 4 | 28.0 / **41.5** (+48.2%*, p 0.027) |
| search memory, kernel corpus, pinned to one CPU: no search workers: start_mb | 4 | 9.6 / **9.6** (+0.6%, p 0.663) |
| search memory, kernel corpus, pinned to one CPU: no search workers: peak_mb | 4 | 357.9 / **571.3** (+59.6%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: max_threads | 4 | 6.0 / **6.0** (+0.0%, p 1.000) |
| search memory, kernel corpus, pinned to one CPU: no search workers: last_call_mb | 4 | 62.8 / **313.6** (+399.3%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: calls_s | 4 | 17.6 / **7.7** (-56.3%*, p 0.029) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after1s_mb | 4 | 49.5 / **117.3** (+137.1%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after1s_threads | 4 | 6.0 / **6.0** (+0.0%, p 1.000) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after35s_mb | 4 | 21.1 / **81.9** (+287.8%*, p 0.030) |
| search memory, kernel corpus, pinned to one CPU: no search workers: after35s_threads | 4 | 5.0 / **5.0** (+0.0%, p 1.000) |
