# Memory of Pi-Bolt 1.4.1, by kind, and three fixes

Where a Pi-Bolt process's memory goes, measured with `bench/memory` (see its README), and the branch's three Pi changes against
the unmodified tree. Both builds are `scripts/build-pi.sh` (JIT off, profile `pi-1.9.0`) on the released 1.4.1 runtimes, at
642f5d914 (`base`) and with the three commits (`fix2`; `fix1` is the first two). Linux builds: `git archive` of the tree with
`npm ci --ignore-scripts`, plus the `dist/` folders and generated catalog modules built on the Mac from the same sources.

Own memory is the macOS physical footprint (`footprint -v`: dirty + compressed) or Linux Private_Dirty (`/proc/PID/smaps`).
Medians; builds interleaved, the order reversed every round; `*` = p < 0.05 (two-sided Mann-Whitney U). Hosts: an M5 MacBook Air
(16 GB, macOS 27.2, AC power; other builds on the machine kept the load average at 20-30, so macOS CPU times are noisy) and the
shared AMD EPYC 9355P (Linux 7.0, load 3-14).

## The long session

`account.py --scenario long --prompts 100 --every 20`: 100 prompts, each 4 tool calls with large outputs (`seq 1 60000`, a
250 KB file read, a grep, a short command) and a 4 KB Markdown answer, back to back (500 model turns without a pause). n = 6.

| Own memory, MB | Linux base | Linux fix2 | change | macOS base | macOS fix2 | change |
|---|---:|---:|---:|---:|---:|---:|
| prompt 20 | 41.0 | 42.0 | +2.7% | 43.4 | 40.7 | -6.3% |
| prompt 60 | 58.1 | 46.1 | -20.7%* | 54.1 | 39.4 | -27.1% |
| prompt 100 | 73.2 | 49.0 | -33.1%* | 65.1 | 44.3 | -31.9%* |
| 12 s after prompt 100 | 54.1 | 32.5 | -39.9%* | 61.4 | 38.5 | -37.4%* |
| CPU at prompt 100, ms | 3,794 | 3,769 | -0.7% | 6,259 | 5,486 | -12.3% |

With a 1 s pause after every answer, 60 prompts, n = 3, 12 s after the last: Linux 27.0 -> 25.6 MB (-5.2%), macOS 44.6 ->
28.7 MB (-35.6%*).

## Other scenarios and the 1.4.1 round's rows

The other six scenarios do not change (`acct-base-fix2`, n = 3; Linux: idle +0.0%, `pi -p` +0.7%, 5 prompts +0.9%, the
60,000-character answer +0.5%, resume -5.3%*, codemode +0.2%; macOS: within +-5%, none with p < 0.05).

`../2026-12-10-1.4.1/measure.sh base fix2` (steps startup, modes, session, idle, special, standard; Linux also restored and
codemode): macOS, no row worse beyond noise and instructions flat (`pi -p` -0.1%, interactive 5 prompts +0.0%, a frame of the
60,000-character answer -0.7%, resume to the first frame -7.2%). Linux: 101 interactive tool prompts final private memory
-2.5%*, resume private memory -5.3%* and CPU -4.6%*; the tree search rows +4.5%* and +3.1%* elapsed (CPU +5.9% / +1.7%, not
significant), which macOS does not show (+0.5% / -1.3%); the host ran another agent's measure.sh at the same time.

```sh
python3 ../2026-12-10-1.4.1/summarize.py --mac measure-mac --linux measure-linux
```

## Files

- `mac/`, `linux/`: `account.py` JSONL (one record per checkpoint: own memory by kind, CPU, and with the probe the JavaScript
  heap's figures). `long-base-fix1`, `long-base-fix2`: the table above; `long-think-*`: with pauses; `acct-base-fix2`,
  `linux/acct-codemode`: the other six scenarios; `gopt*`: `BUN_JSC_heapGrowthMaxIncrease` 1 / 0.5 / 0.25 (`g1`, `g05`,
  `g025`); `linux/gc-p5-opts`: GC timer settings; `linux/idlegc-p5*`: `BUN_IDLE_GC_SECONDS=10,590` against the
  default (and a wrapper control); `linux/live-growth`: live heap after a full collection at every 20th prompt; `linux/long-141`:
  the 1.4.1 release archive; `linux/gclog-*.txt`, `linux/gc-*.txt`: `BUN_JSC_logGC=1` logs (`gclog.py`).
- `measure-mac/`, `measure-linux/`: the 1.4.1 round's `measure.sh` on base and fix2 (steps startup, modes, session, idle,
  special, standard; Linux also restored and codemode). Summarize with `../2026-12-10-1.4.1/summarize.py`.

To repeat:

```sh
bench/memory/compare.sh out.jsonl 6 base=out/base/pi fix2=out/fix2/pi -- --scenario long --prompts 100 --every 20
bench/memory/summarize.py out.jsonl
```
