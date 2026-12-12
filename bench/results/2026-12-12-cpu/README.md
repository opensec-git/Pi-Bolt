# Where Pi-Bolt 1.4.1 spends CPU, and two fixes

We profiled Pi-Bolt 1.4.1 (Pi 1.9.0, engine `710691eb0ea6cd84`) as built by `scripts/build-pi.sh` from `642f5d914` on the
released runtimes, found where its time goes, fixed two places in the TUI, and measured the base build against the build with
both fixes (`research/cpu` at `c1cb47ce9`, here "cpu"). All model traffic went to local fake model servers.

Hosts: an Apple M5 MacBook Air (10 cores, 16 GB, macOS 27.2) shared with other jobs (load average 10 to 50, so its times are
not comparable with earlier rounds: its rows here are instructions), and the AMD EPYC 9355P (64 threads, Linux 7.0) shared with
other users (load average 6 to 12), which gives no access to hardware counters: its rows are CPU time.

## The fixes

| Measurement (Linux x64, medians) | n | base | cpu | change |
|---|---:|---:|---:|---:|
| A key typed at the end of a 1,000-line prompt, CPU ms | 3 x 30 keys | 0.891 | **0.407** | -54% |
| A key typed in the middle of a 1,000-line prompt, CPU ms | 3 x 30 | 0.997 | **0.467** | -53% |
| An up arrow in the middle of a 1,000-line prompt, CPU ms | 3 x 30 | 2.45 | **0.437** | -82% |
| A key typed in the middle of a 3,000-line prompt, CPU ms | 3 x 30 | 2.038 | **0.450** | -78% |
| An up arrow in the middle of a 3,000-line prompt, CPU ms | 3 x 30 | 50.08 | **0.864** | -98% |
| Key to echo at the end of a 3,000-line prompt, ms | 3 x 30 | 1.823 | **0.572** | -69% |
| `/quit` in a new session, keypress to exit, ms | 6 | 54.3 | **5.65** | -90% |
| `/quit` after resuming 2,292 entries (fullscreen), keypress to exit, ms | 6 | 694.2 | **640.1** | -8% |

| Measurement (macOS arm64, medians) | n | base | cpu | change |
|---|---:|---:|---:|---:|
| A key typed at the end of a 1,000-line prompt, instructions, M | 2 x 20 keys | 11.50 | **1.42** | -88% |
| A key typed in the middle of a 1,000-line prompt, instructions, M | 2 x 20 | 11.32 | **1.30** | -89% |
| A key typed at the end of a 300-line prompt, instructions, M | 2 x 20 | 3.83 | **0.83** | -78% |

- **Editor** (`a16ecfe7f`): every frame and every up or down arrow measured every line of the prompt again (an arrow three
  times), so a key cost time in proportion to the length of the prompt. Each line's layout is now kept until the line changes,
  and the first and last visual line checks look at the cursor's line only. `bench/editor_keys.py` fills the editor through
  bracketed pastes of 9 lines and types at the end and in the middle; `packages/tui/test/editor-keys-bench.ts` is the
  same for the component alone (Node: 3,000 lines, a key 676 -> 49 us, an arrow 2,255 -> 84 us). The two builds behave the
  same on 9,000 random keys (arrows, page up and down, Enter, Backspace, history) at three widths, with CJK and wrapped lines
  (the same digest of every cursor position and every frame).
- **Exit** (`c1cb47ce9`): before exiting, Pi drops the input still on its way, so that Kitty key events do not reach the shell.
  It waited until no input had arrived for 50 ms, at every exit. After turning the keyboard protocols off it now asks the
  terminal for its device attributes (DA1) and stops when every DA1 query written so far has been answered: terminals answer in
  order, so nothing after that reply is a Kitty event. A terminal that does not answer ends it after 50 ms of quiet as before.

`drivers/resume_quit.py` resumes an N-entry session (the fixture of `long_transcript.py`) and times `/quit`. On the Mac
(`extra/quit-mac.txt`, 3 rounds): a new session 56.6 -> 3.7 ms to the exit; after 2,292 entries the exit takes 6.04-6.07 G
instructions in both builds (its CPU time there depends on the order the builds ran in, `extra/quit-mac-reversed.txt`: with the
order reversed, 1.43-1.55 G cycles for both).

## Standard rows

`measure.sh` of `2026-12-10-1.4.1` with the steps startup, modes, session (macOS) and startup, modes, session, restored, idle,
special, standard (Linux); raw results in `mac/` and `linux/`, all tables in `summary.md` (that folder's `summarize.py --mac mac
--linux linux`). No row is worse beyond noise. Better with p < 0.05 (Linux): TUI single answer, CPU 13.45 -> 13.08 ms (-2.8%) and
elapsed 12.64 -> 12.34 ms (-2.4%), whose prompt is typed into the editor; linear session tree search, CPU 3.64 -> 3.55 ms per key
(-2.3%). The Linux 60,000-character answer, 0.49 -> 0.51 ms CPU per frame (p = 0.15), is two runs in six on a slow core for each
build; on macOS the same answers take 1.47 -> 1.41 M (20,000 characters) and 1.27 -> 1.28 M (60,000) instructions per frame.

The macOS rows ran on a Mac shared with other jobs (load average 10 to 50): their times are not comparable with earlier rounds,
their instruction counts are. They ran with `TERM_PROGRAM=Apple_Terminal` from the environment, so the TUI single answer is
136 M instructions for both builds against 83 M in the 1.4.1 notes: in Apple Terminal the first Enter loads Pi's native
modifier-key helper (AppKit) and makes its first window-server call (84 M without `TERM_PROGRAM`, 136-141 M with it, 4 runs
each). `bench/harness.py` now removes `TERM_PROGRAM*` from the environment it starts Pi with (the drivers of
`2026-12-10-1.4.1` keep their own copy of it, unchanged).

## Profiles

- `../../stub_profile.py` attributes macOS `sample` call trees of a Pi-Bolt process to the compiled functions and to the
  stubs of the generic paths, from the image map (`BUN_JSC_aotMapFilePath`), the stub offsets in the verbose build log
  (`BUN_JSC_verboseAOTCompilation=1`) and the module graph of `pi-bin` (a function's module ID is its module's bytecode offset
  in the graph plus one).
- JavaScript stacks come from JSC's sampling profiler (`bun:jsc` `startSamplingProfiler()` / `samplingProfilerStackTraces()`),
  started by a module imported first in `dist/bun/cli.js` for a profiling build. (Loaded as an extension instead, it turns off
  the providers' request cache, which only runs while no extension is loaded, and so profiles a different program.)
- `micro/` has the loop shapes below, compiled ahead of time as `build-pi.sh` compiles Pi (`micro/aotbuild.sh`, Linux), with
  their output on the Linux host in `micro/results-linux.txt`.

What the profiles show, main thread, busy samples:

| Workload (macOS) | in a stub | in what a stub called | compiled code | top stub family |
|---|---:|---:|---:|---|
| Streaming a 60,000-character answer | 25% | 42% (15% `write`) | 11% | GetById 6.9% |
| 75 prompts, 4.2 M tokens, 300 tool calls | 25% | 55% (15% `write`) | 11% | GetById 7.9% |
| `/quit` after 2,292 entries | 23% | 65% (22% `write`; 23% runtime operations, mostly regular expressions: 11% in their compiled code, 12% around it) | 12% | GetById 3.9% |

The generic paths are spread thin: no compiled function causes more than 2.4% of the samples in stubs.

## Loop shapes (Linux x64, `micro/loop-bounds.ts`, `loop-shapes.ts`)

A scan of 2,000 lines 200 times (42.6 M characters) with `charCodeAt`, ahead of time (JIT off) and on the same runtime's JIT:

| Loop | AOT, ms | JIT, ms |
|---|---:|---:|
| `for (let i = 0; i < s.length; i++)` | 51 | 27 |
| `const n = s.length; for (let i = 0; i < n; i++)` | 131 | 27 |
| the same with `n = s.length \| 0`, or after `typeof s === "string"` | 128-132 | 26-28 |
| bound as a parameter, or `i` starting at a parameter | 128-141 | 25-27 |
| `while (i < s.length)` from 0 | 63-75 | 26 |
| `s.codePointAt(i)` in the canonical loop | 246-250 | 39 |
| `s[i] > "@"` in the canonical loop | 563 | 169 |

In the canonical loop the compiler reads `s.length` again in the loop's pre-header behind a guard, which gives it an Int32 and
the induction variable an Int32 range; with the bound read before the loop (type Top) or a start of unknown type it gives the
induction variable a Number range, and the method lookup and call of `charCodeAt` stay in the loop (`BUN_JSC_dumpAOTGraph=1`).
