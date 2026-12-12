# Startup round: where a start goes, and three changes

Builds: `perf/round-142` (62f33fd10, "base") and the same with this round's three Pi commits ("cand"), both built with
`scripts/build-pi.sh` on the released 1.4.1 runtimes (engine `710691eb0ea6cd84`): the changes are TypeScript only. Hosts: the
M5 (shared with other agents, load 20-50: instruction counts are used, not times) and the EPYC Linux host (CPU time).
Every run uses a fresh Pi home from the drivers, `TMPDIR` set to an empty folder (see below), and no `TERM_PROGRAM`.

## Files

- `mac-ab/`, `linux-ab/`: `benchmark.py` of `../2026-12-10-1.4.1/drivers` (startup, headless, interactive), blank and
  realistic homes and the realistic home with `opensec-pi-subagents` 0.20.12 and `opensec-pi-todo` 2.13.1, builds in
  alternating order (macOS 4 calls x 3 runs, Linux 20 x 3). `absum.py DIR [columns]` prints medians, change and a two-sided
  Mann-Whitney p.
- `mac-probe/`: marks of probe builds (`bench/startup/make-probe.sh`) of base: `pi --version`, `pi -p` blank, the
  extensions row, the terminal UI with 5 prompts. `bench/startup/analyze.py --overhead 3000 FILE` reads them.
- `mac-long-session/`: `bench/long_session.py` (50 prompts, every 10) with an extension list added to the home, base build,
  without an extension and with `opensec-pi-todo`, two sessions each, with the instructions per prompt.
- `linux-trace/`: the startup trace (`PI_TTI_TRACE`, with CPU time) of `pi -p` blank and with the two extensions, and
  `strace -c -f` / `strace -f -e trace=file-ish` of the same.
- `sclone.mjs`: what `structuredClone` of a conversation costs per request (JIT off, `pm.node` marks).

## Results

macOS, instructions (M), medians of 12 per build:

| Row | base | cand | change | p |
|---|---:|---:|---:|---:|
| `pi --version` | 58.95 | 59.15 | +0.3% | 0.80 |
| `pi -p`, blank home | 173.15 | 169.40 | -2.2% | 0.002 |
| `pi -p`, realistic home | 189.60 | 188.55 | -0.6% | 0.18 |
| `pi -p`, with the two extensions | 412.60 | 408.55 | -1.0% | 0.07 |
| TUI, 5 prompts, blank home | 443.2 | 439.7 | -0.8% | 0.47 |

`pi -p` blank again, 3 x 8 interleaved runs per build (`bench/startup/run1.py`): medians 173.8, 173.8, 169.9 against 169.5,
165.1, 167.2. `pi --version`, 3 x 15 runs (`icount.py`): minimums 54.4-54.9 against 54.0-54.1.

Linux, CPU ms, medians of 60 per build: `pi -p` blank 25.33 -> 25.17 (-0.6%, p=0.09), realistic 27.28 -> 26.58 (-2.6%,
p=0.07), with extensions 67.99 -> 67.64 (-0.5%, p=0.26); private memory at peak of `pi -p` -1.1% to -1.7% (p <= 0.001);
TUI rows unchanged (+0.1% to +0.6%, p >= 0.3).

Long session, macOS, instructions per prompt (two sessions each): at 10 prompts 61-73 M without an extension, 96-106 M
with `opensec-pi-todo`; at 30, 111-131 against 204-206; at 50 (2.8 M tokens), 150-191 against 317-340.

## Measuring notes

- Bun's resolver lists every directory above the working directory and above an extension the first time a module is
  loaded from disk (about 7,000 instructions per entry). The drivers' working directories are in `TMPDIR`; on the M5 it held
  5,752 entries, which added 38 M instructions to the extension row (488 against 451 M in the same build).
- The 1.4.1 drivers' `harness.py` passes `TERM_PROGRAM` on; in Apple Terminal that makes the TUI's first Enter load the
  native modifier helper (+45 to +50 M instructions). Unset it, or use `bench/harness.py`.
