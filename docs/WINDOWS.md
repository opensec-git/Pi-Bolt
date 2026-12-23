# Pi-Bolt on Windows x64: design notes

How Pi-Bolt's executable is laid out on Windows, how it loads its libraries, and where its startup time and memory go. The
measurements were made on the port's machine (Intel Core i5-1335U, Windows 11 26200, Defender on). For installing and using Pi-Bolt
on Windows, see the README and [Troubleshooting: Windows](TROUBLESHOOTING.md#windows).

## The design

**The compiled program is in sections of the executable.** In the default build, `Bun.build` splits it into three parts:
read-only data, the code (readable and executable), and read-only data again. Windows' loader maps them with the rest of the
image, and the runtime uses the code where the loader put it. No part of the compiled program is writable, so its pages are the
executable's: processes share them, and no process is charged for them.

**A start reads ahead.** The runtime asks Windows for the pages a start needs all at once (`PrefetchVirtualMemory`), instead of
waiting for each one as it is first touched. The training's order files put those pages next to each other
([BUILDING.md](BUILDING.md#training-profiles)).

**The JavaScript heap is a reservation.** Each thread's heap has addresses of its own, which are committed as the heap grows.

**Stack walks go through compiled code.** The code has a `RUNTIME_FUNCTION` in the executable's exception directory, one for all
of it, so that stack walks and crash reports pass through compiled frames.

**DLLs come from System32.** The executable is linked with `/DEPENDENTLOADFLAG:0x800` (its imports from System32 only), and the
DLLs it delay-loads (USERENV for the home folder, dbghelp for a crash report, CRYPT32, IPHLPAPI, ...) go through a delay-load hook
(`__pfnDliNotifyHook2`, `c-bindings.cpp`) that loads them with `LOAD_LIBRARY_SEARCH_SYSTEM32`. `windowscodecs.dll` is loaded the
same way. What a program loads by name itself (`bun:ffi`, an addon's own libraries) is looked for as upstream has it.

## What was measured

A test executable with a 128 MB section appended after linking, with base relocations spread over its pages:

| | First run of a new file | Later runs |
|---|---:|---:|
| No pointers | 383–565 ms | 45 ms |
| 48,526 relocations, in 35% of the 16 KB pages | 431–513 ms | 43–46 ms |
| 2,097,152 relocations (one every 64 bytes) | 602–726 ms | 53–57 ms |

Reading every page of the section; 3 fresh copies each. (Clock-tick CPU times are too coarse to split further.)

- **The first run of a new file is dominated by reading it** (and by Defender, which scans a new executable once).
- **A read-only section is shared.** Every page of it was reported shared between the processes of the same file
  (`QueryWorkingSetEx`, share count above 1), and private bytes did not grow: 3.3 MB for the 128 MB section.
- **A writable section is charged to commit in full** when the image is mapped (131 MB of private bytes for the 128 MB section,
  nothing written). A read-only one is not. A page of an image cannot be decommitted afterwards (`VirtualFree` fails, error 87).
- **The loader refuses images of about 2 GB** ("not a valid application"); 1.7 GB loads.
- **An uninitialized section is charged to the system's commit in full, read-only or not, and for as long as the image is
  cached.** The process's private bytes do not show it; the system's commit charge (`GetPerformanceInfo`) does. Windows keeps an
  image section, and its charge, until the file changes or is deleted. `bench/image_commit.py` measures it per executable;
  `bench/winproc.py` reports the system's commit charge with every run.

## Where Windows startup time and memory go

`bench/ws_at_exit.py` shows what a run has resident when it ends, by section and reservation (it runs the program as its debugger,
which sees it at its exit).

- **The JavaScript stack is committed, not touched.** On Windows JavaScriptCore commits the stack down to its soft limit
  (`maxPerThreadStackUsage`, 5 MB) when a thread starts, because its frames can be bigger than the guard page that grows the
  stack. Touching every page would take about 1,260 guard-page faults, some 20 ms of a fresh thread. `preCommitStackMemory`
  (VM.cpp) commits the pages with one `VirtualAlloc` instead, and leaves the stack as the system leaves it when it grows: the guard
  page below them, and the thread's stack limit in its TEB lowered to them (exception dispatch and `_chkstk` read it). It checks
  afterwards that the stack is as the system would have left it, and touches the pages if it is not. None of them is resident until
  it is used.
- **The runtime's code is laid out in the order Pi enters it**, as on macOS: a page fault on the executable's image costs about
  1.5 µs once the file is in memory, and 44 µs on the first run after it is not. `scripts\train-runtime-hints.ps1` traces which
  runtime functions Pi enters, in first-entry order, from a headless and an interactive session against the local fake model, into
  `profiles\runtime-win32-x64.hints`, which `scripts\build-runtime.ps1` turns into the linker's order file. The list is of names: it
  holds from one runtime build to the next, and is made again when what Pi runs has changed much.
- **Commit charge** is what Windows promises a process, whether or not it touches it, and what "private bytes" shows. The stack
  commit in the executable's header is 256 KB, and JavaScriptCore commits what it needs itself (above). The inspector starts
  Winsock only when it is used. A pipe writer keeps 256 KB when it shrinks, so that drawing the screen does not allocate it again
  for every frame.
- **Looking up a program in PATH** costs 5 to 7 ms for one that is not there, with 38 directories in PATH (a probe for a missing
  file is 45 to 65 µs with Defender's filter). Pi looks for `rg`, `fd` and `fdfind` before its first frame. It looks them up in
  PATH's absolute directories, as `.exe` first and `.com` last, without starting any of them.
- **Other file probes at start.** Most are Pi looking up the directory tree for project resources (`.agents\skills`, `.git`,
  `AGENTS.md`, `CLAUDE.md`), which it does again on a reload.
- **A fresh home is slower to read.** A file just written is scanned by the on-access scanner when it is first opened (1 to
  15 ms here), so a benchmark that makes a new home for every run measures that, not Pi: the bench reuses one home per session.
