# Architecture

This document explains what a Pi-Bolt executable contains, how it is built, and what happens when it starts.

- [The executable](#the-executable)
- [Build pipeline](#build-pipeline)
- [The ahead-of-time compiler](#the-ahead-of-time-compiler)
- [Launch](#launch)
- [JIT off and JIT on](#jit-off-and-jit-on)
- [Pi-Bolt's changes to the engine](#pi-bolts-changes-to-the-engine)
- [The macOS ARM64 port](#the-macos-arm64-port)
- [The Linux ARM64 port](#the-linux-arm64-port)
- [Limitations](#limitations)

## The executable

A Pi-Bolt executable is a Bun single-file executable, with Pi compiled to machine code inside it:

```
┌──────────────────────────────┐
│ Bun runtime                  │  Bun + JavaScriptCore, statically linked, without the parts Pi does not use
├──────────────────────────────┤
│ Compiled program: data       │  read-only tables: strings, object layouts, what each function needs
├──────────────────────────────┤
│ Compiled program: code       │  machine code for Pi's functions and regular expressions
├──────────────────────────────┤
│ Embedded files               │  what the program carries as files
└──────────────────────────────┘
```

The compiled program is page-aligned, for pages of up to 64 KB, so that its code and data are mapped directly from the file. This
is the default build. The `-jit` build holds the program as bytecode instead of the two compiled parts.

## Build pipeline

`scripts/build-pi.sh` (`scripts\build-pi.ps1` on Windows) calls `Bun.build` with the Pi-Bolt runtime. The entry points are
`src/bun/cli.ts` and Pi's workers (image resizing, search, codemode). The settings are:

| Setting | Effect |
|---|---|
| `compile.aot` | Compile the program to machine code. The default build; `--jit on` sets `bytecode` instead. |
| `compile.aotAllowCodeFromDisk` | Let the program load code from files, such as run-time extensions. That code is interpreted. |
| `compile.aotOrder` | Lay out the compiled program in the order the training sessions first used it (`profiles/.../aot-*.order`). |
| `compile.trim` | Leave out Bun's developer tools: the linter, the formatter, the type checker, the ahead-of-time compiler and others. The default build also leaves out the JIT and `bun:ffi`. What extensions may use stays, also where Pi does not use it (SQLite, Bun's shell, the bundler, YAML and others, listed in `scripts/build-pi.sh`), and so does the package manager. |
| `BUN_JSC_aotRegExpsPath=profiles/.../regexps.txt` | Compile regular expressions that Pi builds from strings at run time, as well as its literals. |

The steps are:

1. **Bundle.** Bun resolves Pi's module graph from the entry points and links it. Code that the entry points share is split into
   chunks of its own.
2. **Compile.** The ahead-of-time compiler turns the program into machine code and the tables that go with it.
3. **Write.** The compiled program goes into a copy of the runtime, which is trimmed to what the program can use.

## The ahead-of-time compiler

The compiler is Bun's own (`bun build --compile --aot`). Its front end, in Bun, resolves and parses the program, checks types and
lowers it to an intermediate representation (IR). Its other half, in JavaScriptCore
([oven-sh/WebKit](https://github.com/oven-sh/WebKit), `Source/JavaScriptCore/aot`), turns the IR into machine code:

```mermaid
flowchart LR
    SRC[Source] --> IR[IR]
    IR --> S[Scan<br/>a summary of<br/>each function]
    S --> L[Link<br/>who calls whom,<br/>what fields hold]
    L --> P[Plan<br/>object layouts,<br/>calling conventions]
    P --> W[Walk<br/>optimize each<br/>function]
    W --> E[Emit<br/>registers,<br/>machine code]
    E --> I[Image]
```

A JIT learns what types flow through the code by watching it run. The AOT compiler has no such feedback, so it works from what
it can prove:

- **Whole-program facts**: what is reached, who calls whom, and what fields and results hold.
- **Guards** for what it assumes but cannot prove. A declared TypeScript type is such an assumption: it never removes a check. When
  a guard fails, a slower version of the code runs and gives the same result.
- **Object layouts**: an object that the program's own code creates has its fields in fixed places, so reading one is a single
  load where the compiler knows the object.
- **Direct calls** where the callee is known, which can be inlined.
- **Stubs**: shared machine-code routines for the generic paths, such as looking a property up at run time.
- **Built-in objects** are read-only in a compiled program, which is what makes `[].map` knowable. Assigning to one of their
  methods (`Array.prototype.push = ...`) throws a `TypeError`; adding a method that is not there works.
- **Regular expressions**: compiled into the same image. This covers literals, plus patterns the training profile recorded being
  built at run time. A pattern the image has no code for (one made from a string at run time, such as the grep tool's) runs in
  the regular-expression interpreter.

The compiler runs none of the program's code and takes no profile of it. The order files change only where code and data are
placed.

## Launch

When the executable starts:

1. The runtime finds the compiled program in its own executable and checks it: it must be whole, made by the compiler that belongs
   to this runtime, and built with the engine options this process uses.
2. **The code is mapped.** On Linux it is mapped from the executable's file, wherever the kernel has room, and the part a start
   needs is read ahead. On macOS and Windows the system's loader has mapped it with the rest of the executable. The code is never
   writable. The program's data is read-only.
3. **Addresses are reserved for the JavaScript heap**: a range of up to 32 GB for each thread's objects, and up to 4 GB for the
   Structures that describe them. These are addresses, not memory. Where a process has fewer addresses to give, the ranges are
   smaller.
4. Pi's modules run, then its `main()`. Nothing of them is parsed or compiled at run time. Their top-level code runs at every
   start, as it would without Pi-Bolt, only compiled.

If a check fails, or an address-space limit (`ulimit -v`) leaves too little room, the executable prints one line that says why and
exits with status 1. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md#errors-at-startup).

### Where the memory goes

- **Code and the program's tables are file-backed.** Pages that are only read are shared with the page cache, and the kernel can
  drop them under memory pressure. A process's own memory (private dirty pages) is what it writes.
- **No JIT.** With the JIT off there are no compiler threads, no JIT code caches and no profiling data.
- **Workers share the code.** Each worker has a JavaScript heap of its own, in a range of its own.

## JIT off and JIT on

| | JIT off (default) | JIT on (`--jit on`) |
|---|---|---|
| Pi's own code | AOT machine code | bytecode from the executable, then baseline JIT, DFG and FTL as it warms up |
| Code loaded at run time (run-time plugins, `eval`) | interpreter | interpreter, then baseline JIT, DFG and FTL as it warms up |
| Memory | lowest | higher once the JIT has compiled anything |
| Choose it for | Pi with compiled-in plugins | heavy use of run-time-loaded plugins, `bun:ffi` |

## Pi-Bolt's changes to the engine

Pi-Bolt's runtime is Bun and its WebKit at pinned commits ([`sources.json`](../sources.json)), with two small sets of patches.

**[WebKit patch](../patches/webkit.patch)**

- Regular expressions from a recorded list are compiled into the image, and a compiled program can record those it has no code for
  (`BUN_JSC_aotRegExpsPath`, `BUN_JSC_aotRecordRegExpsPath`).
- Windows: how a thread's stack is committed, and when the inspector starts Winsock ([WINDOWS.md](WINDOWS.md)).

**[Bun patch](../patches/bun.patch)**

- `fetch`: an idle connection is kept for 4 seconds by default, a request body made of several `Blob`s is sent without a copy and
  freed once it is sent, and parts of a streamed answer can be delivered together (`deliveryInterval`).
- The garbage collector's timer collects only when something was allocated. The first full collection of an idle program comes
  after 30 seconds.
- Code inside the executable resolves no packages from the working directory.
- `module.enableCompileCache()` works for bundles that a compiled executable loads from disk.
- A crash prints Pi-Bolt's message and link. A crash report is sent only when it is asked for
  ([TROUBLESHOOTING.md](TROUBLESHOOTING.md#a-crash)).
- Build and link changes for macOS, Linux and Windows, described with each platform.

The Linux builds are portable: they are linked against a glibc 2.17 sysroot with static ICU.

## The macOS ARM64 port

**Where the program is.** The compiled program's data is in the `__BUN` segment of the Mach-O executable, and its code in a
segment of its own, `__BUN_CODE`, which is mapped readable and executable. Both start on a 16 KB page of the file.

**Executable code without a JIT.** On Apple silicon every executable page must be covered by a code signature. The build signs the
whole executable, compiled code included (ad hoc), so dyld maps the code like the rest of the program: no writable code and no
`MAP_JIT`. The hardened runtime (which notarization requires) does not change that. Under it, macOS loads only libraries signed by
Apple or by the executable's own team: for the ad hoc signed ones beside the executable (`native/`, `libsystem/`) and in
extensions, the executable needs the entitlement `com.apple.security.cs.disable-library-validation`.

**Binding libSystem's imports.** dyld looks each of the executable's ~480 libSystem imports up in libSystem's 39 re-exported
libraries one after another until one exports it. The runtime loads `@rpath/libSystem.B.dylib`, with the rpaths
`@executable_path/libsystem` and `/usr/lib` ([`scripts/build-runtime.sh`](../scripts/build-runtime.sh)), and the build puts a
`libsystem/libSystem.B.dylib` beside `pi` ([`scripts/lib/darwin_libsystem.py`](../scripts/lib/darwin_libsystem.py)): no code, it
re-exports the 11 of those libraries that export about 98% of the imports, those with the most first, then libSystem itself. That
saves some 17 million instructions at every start. The binary names no library of libSystem's, so nothing depends on how a macOS
splits libSystem: a symbol that moves to another of its libraries is found through libSystem; a library that is gone is replaced
by an empty one from `libsystem/fallback`; without `libsystem/` (a copied `pi`, the runtime on its own) dyld loads
`/usr/lib/libSystem.B.dylib`. libSystem's libraries export no name twice, so each import binds to the same address either way; the
build checks that with a program importing the same symbols, with, without and through the fallback, and stops if one address
differs.

**The runtime.** Built natively against Xcode's SDK, for macOS 13 and later and `-mcpu=apple-m1`, with ICU from the system
(`libicucore`). It is linked with LLVM's `ld64.lld`, with what trimming needs, and with an order file: the functions a Pi session
enters, in the order it first enters them (traced from sessions of Pi,
[`profiles/runtime-darwin-arm64.hints`](../profiles/runtime-darwin-arm64.hints)), then those Bun's own workloads enter, placed
together at the front of the code, so that Pi maps and keeps fewer of the executable's pages.

## The Linux ARM64 port

The Linux ARM64 port is about the many kinds of ARM64 Linux machine, and Android.

**Address space.** Many ARM64 kernels give a process 512 GB of addresses (39-bit: Android's, the Raspberry Pi 3's and 4's) or
4 TB (42-bit, with 64 KB pages). The compiled code and the JavaScript heap have no fixed address: they go where the kernel has
room, and the heap's range is smaller where there is less. `tests/termux` runs Pi-Bolt with 512 GB of addresses.

**Page size.** ARM64 kernels use 4, 16 or 64 KB pages. The compiled program is laid out in 64 KB pages (as are the executable's
segments), so one executable maps on all three.

**One build for every ARM64 CPU.** The runtime and the compiled code are built for ARMv8.0 with CRC, so the same code runs on a
Raspberry Pi 3 and on Graviton 4. The JIT build's JIT still uses what the CPU has.

**Android.** Android's libc is not glibc. In Termux, Pi-Bolt runs as the Linux build with Termux's glibc: the executable's loader
path (PT_INTERP) is the usual one with room after it, which the installer overwrites with Termux's
(`$PREFIX/glibc/lib/ld-linux-aarch64.so.1`), so nothing in the file moves. Android's system call filter stops an app's process
with SIGSYS for calls it does not allow, where other Linux kernels return ENOSYS. The runtime's SIGSYS handler returns ENOSYS for
such a call, and the runtime falls back as on an older kernel; `openat2` is not tried on Android at all. The installer's launcher
starts Pi-Bolt without Termux's `LD_PRELOAD`, which glibc's loader cannot load, and Pi gives it back to the programs it starts.

## Limitations

- **Linux x86-64 and ARM64 (Android too, in Termux), macOS on Apple silicon and Windows x64.** Windows on ARM64 runs the x64
  build in emulation.
- **Code loaded at run time is not compiled ahead of time.** With the JIT off it is interpreted. Compile plugins in
  ([PLUGINS.md](PLUGINS.md)) or use the JIT-on build.
- **No type feedback.** A warmed-up JIT specializes on the types it actually observes, and the AOT compiler works from what it can
  prove. Code written so that types are predictable gets the fast paths ([PLUGINS.md](PLUGINS.md#performance-guide)).
  Pi itself, including the long streaming phases, uses less CPU than stock Bun's warmed-up JIT
  ([BENCHMARKS.md](BENCHMARKS.md)).
- Each executable is built for one Pi version and one engine. The executable checks at launch that its compiled code belongs to its
  runtime.
