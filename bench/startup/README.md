# Where a start goes (macOS)

Tools that account for the instructions of a Pi-Bolt start, to its first frame and its first answer, on macOS. Linux has the
startup trace (`PI_TTI_TRACE`, with CPU time per event) and `strace -c -f`.

## The startup trace

`PI_TTI_TRACE=FILE` (or `=1` for stderr) on any build writes one line per startup event: wall time since the runtime
started, time since the event before, CPU time used so far (`cpu=`, all threads), the event. Events: `main.entered`,
`args.parsed`, `settings.loaded`, `session.ready`, `services.start`, `models.loaded`, `extension.imported`/`extension.ready`
per extension, `resources.loaded`, `models.refreshed`, `session.created`, `theme.ready`, in the terminal UI
`interactive.created`, `colors.*`, `header.added`, `tools.checked`, `session.bound`, `startup.done`, `frame.written N`, and
for each model request `request.start N`, `response.headers N STATUS`, `response.first-event N`. Untraced, an event costs a
comparison.

## A probe build: instructions per module and per phase

`make-probe.sh SCRATCH OUT` clones the tree, adds to every module of the bundle (the inputs of `bun build --metafile`) a mark
at the start and at the end of its top-level code, marks at the trace events, around each extension's load and around
each model request (`marks.py`), and a JavaScript sampling profiler started by the first module (`prof-hook.js`), and builds
it. A mark calls `pm.node` (Node-API), which records the main thread's instruction count (`thread_selfcounts`, no root
needed) and writes the records at exit to `PM_OUT`. A mark costs about 3,500 instructions; `analyze.py --overhead 3000`
takes that off each module.

```sh
bench/startup/make-probe.sh /tmp/probe out/probe
python3 bench/startup/run1.py $PWD/out/probe/pi --n 10 --env PM_ADDON=/tmp/probe/pm.node --env PM_OUT=$PWD/pm.txt
python3 bench/startup/analyze.py --overhead 3000 pm.txt 40          # events, modules by package and by module
python3 bench/startup/window.py pm.txt ext.jitiLoaded ext.virtualModules   # the modules evaluated between two events
```

`run1.py BUILD [--home realistic] [--ext DIR,DIR] [--env K=V] [--version]` runs `pi -p` (5 model turns) or `pi --version`
against the fake model in a throwaway home, as `benchmark.py` does, and prints the instructions of each run.

With `PM_PROF=FILE BUN_JSC_sampleInterval=50` the probe also writes JSC's sampling profile. The profiler costs far more
instructions than it samples, so take the instructions from runs without it: `phases2.py PM_PLAIN PM_SAMPLED PROF` splits the
samples by the trace events (both clocks are mach time) and estimates each frame's instructions in a phase as its share of
the phase's samples times the phase's instructions from the plain runs.

## Calls the runtime makes, with instruction counts

`sysl-shim.sh BUILD COPY` rebuilds the copy's `libsystem/libSystem.B.dylib` with `sysl.c` in it, which interposes the file
system, `mmap`, `getenv`, `dlopen` and `pthread_create` calls (including Bun's `$NOCANCEL` variants) and logs each with the
main thread's instruction count to `SYSL_OUT`. `merge.py PM SYSL [FROM] [TO]` interleaves those calls with a probe's marks.
`SYSL_EXIT_AT=N` ends the process at the Nth logged call, so that `icount.py` gives the process's instructions up to it.
Interposing costs about 12 M instructions at launch (dyld binds every image's imports through it), so compare such runs
with each other only.

## Things that change what is measured

- `TMPDIR`: Bun's resolver reads every directory above the working directory and above an extension the first time a module
  is loaded from disk, at about 7,000 instructions per entry; the benchmarks' working directories are in `TMPDIR`. A
  `TMPDIR` with thousands of entries adds tens of millions of instructions to the extension row. Use a small one.
- `TERM_PROGRAM=Apple_Terminal` makes the first Enter load the native modifier-key helper (about 50 M instructions);
  `bench/harness.py` removes it, the 1.4.1 drivers' copy does not.
- Builds on the USB SSD: wall time of the file system calls; instructions are not affected.
