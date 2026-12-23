# Troubleshooting

- [Is the compiled code being used?](#is-the-compiled-code-being-used)
- [Errors at startup](#errors-at-startup)
- [Environment variables](#environment-variables)
- [Common problems](#common-problems)
- [macOS](#macos)
- [Windows](#windows)
- [Reporting a problem](#reporting-a-problem)

## Is the compiled code being used?

```bash
BUN_AOT_VERBOSE=1 pi-bolt --version
```

```
[aot] image: 54067200 bytes, 43781444 of code at 0x10dba4000
[aot] module: /$bunfs/root/dist/bun/cli.js
Pi-Bolt 1.7.0, Pi 1.11.0, darwin-arm64, JIT off
```

The `[aot] image` line means Pi runs its ahead-of-time compiled code. Without the variable, the executable prints nothing extra.
The `-jit` build has no such line: it runs Pi from bytecode with the JIT.

## Errors at startup

When the compiled code cannot be used, the executable prints one line on stderr and exits with status 1:

```
error: can't run this executable's compiled code: <reason>
```

| Reason | Cause | What to do |
|---|---|---|
| `the file is truncated. Copy or download it again`, `the file is corrupt (...)`, `the code isn't page-aligned. Something modified the executable after it was built` | A damaged or modified executable. | Download the release again and check `SHA256SUMS`. |
| `its code could not be mapped as executable memory`, `... The system refuses to map the file as executable memory` | A system that forbids executable file mappings. | Allow them for the folder Pi-Bolt is in, or install it in another. Report it if it persists. |
| `it was built with different engine options than this process uses. ...`, `compiled code is disabled (BUN_JSC_useAOT=0)` | A `BUN_JSC_*` variable is set in the environment. | Unset it. |
| `the compiler that built it doesn't match the runtime in this executable. Rebuild it` | A build whose compiled code belongs to another runtime. | Build Pi again with the runtime it is to run on, or install a release. |

An address-space limit (`ulimit -v`, `RLIMIT_AS`) that leaves too little room gives its own message, which says how much is
needed:

```
error: this executable needs N MB of address space to start, and the limit on address space (ulimit -v) leaves N MB. Raise the limit.
```

Raise or remove the limit. The addresses are reserved, not used, so they cost no memory.

## Environment variables

These are read by the executable at run time.

| Variable | Effect |
|---|---|
| `BUN_AOT_VERBOSE=1` | Report the compiled code the executable runs. |
| `PI_TIMING=1` | Pi's own startup timings, including each extension's factory. |
| `BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT=N` | How many seconds an idle connection to a server waits to be used again when the server does not say (default 4, as in Node). Longer saves a handshake after a pause; a connection that went dead while it waited makes the next request wait for its timeout. |
| `PI_TUI_SCROLL_ROWS=0` | Fullscreen mode draws every row that changed instead of scrolling the rows that only moved. For a terminal that does not scroll a region of the screen correctly; tmux, zmx, xterm, kitty, Ghostty and VTE terminals do. |
| `BUN_JSC_numberOfGCMarkers=N` | Threads that mark during a garbage collection (default 2; the engine's own default is up to 8). More shorten collections of a very large heap and cost wake-ups on every small one. |
| `MIMALLOC_PURGE_HOLES_MIN_INTERVAL=N` | Milliseconds between two sweeps that give freed memory back to the system (default 100). Lower gives memory back sooner for more CPU while Pi is busy. |
| `BUN_ENABLE_CRASH_REPORTING=1` | Send a report when Pi-Bolt crashes ([A crash](#a-crash)). |
| `BUN_CRASH_REPORT_URL=URL` | Send a report to this address when Pi-Bolt crashes. |
| `JITI_FS_CACHE=false` | Do not keep the transformed source of run-time extensions (it is kept in `cache/jiti` of the agent directory). |

Pi's own variables (`PI_CODING_AGENT_DIR`, `PI_OFFLINE`, ...) work as documented by Pi.

A `.env` file in the working directory is not read. Pi's own Bun binary loads one into its environment, as Bun does for
any program; Pi on Node does not, and a project's `.env` (its API keys, its proxy settings) is the project's, not Pi's. Set what
Pi should see in the shell that starts it.

The settings of the build are in `scripts/build-pi.sh`. See [ARCHITECTURE.md](ARCHITECTURE.md#build-pipeline).

## Common problems

**`pi-bolt: command not found` after installing.** `~/.local/bin` is not on your `PATH`. Add
`export PATH="$HOME/.local/bin:$PATH"` to your shell profile.

**`GLIBC_2.xx not found` or `No such file or directory` when starting.** The system is older than glibc 2.17, or a glibc
build is on a musl system (Alpine). Pi-Bolt needs glibc 2.17 or later (CentOS 7, Debian 8, Ubuntu 14.04 and anything newer),
or on musl its musl builds (`PIBOLT_VARIANT` x64-musl, x64-musl-baseline or x64-musl-jit, which the installer picks there by
itself) and `libstdc++` (`apk add libstdc++`). Alpine on ARM64 is not supported.

**`Illegal instruction` when starting.** The CPU has no SSE4.2 (older than Intel Nehalem, 2008, or AMD Bulldozer, 2011). No
build runs on it; the installer says so.

**A theme, the HTML export or image tools are missing.** The executable was moved away from the files around it. Keep the whole
folder together, and link or alias the executable instead of copying it.

**`bun:ffi requires the JIT`.** The extension calls into a native library through `bun:ffi`, which works only on the JIT build.
The message names the extension and gives the command that installs the JIT build
([installation guide](https://pi-bolt.opensec.in/docs/installation.html#builds)); `pi-bolt doctor` lists every extension that uses `bun:ffi`.

**A plugin works with stock Pi but not when compiled in.** See the [compatibility checklist](PLUGINS.md#compatibility-checklist):
usually a dynamic import, or a file read from next to the plugin's source.

**`pi-bolt compile` says an extension is "not compiled in".** It could not build that extension (a static `import` or
`require()` that does not resolve: the line names it and the installed file), or it fails in the new build as it starts and not from its files (it reads the copy the build was made from, which is
gone). The others are compiled in, and that one loads from its files as Pi loads it: it works there, or fails with
Pi's own error. Nothing to do; to compile it in, install what it imports, or fix what it reads.

Pi-Bolt 1.0.1 and earlier added the top-level code of every extension to the program's, about 200 KB of which is Pi's: there a
few extensions together passed the limit, and leaving out any one of them did not help (#129). Pi-Bolt 1.0.2 compiled each
module on its own, but stopped at an extension with an `await` at its top level (#142). Pi-Bolt 1.0.3 compiles each
extension on its own, `await` or not.

**`pi-bolt compile` says an `import()` "does not resolve: left to run time".** The extension loads a package it does not
declare with `import()`, usually for a feature that needs that package (#160). The build goes on, and when that code runs the
`import()` finds the package from where the extension is installed, or fails as it does without Pi-Bolt. Nothing to do unless
you want that feature: then install the package where the extension finds it. An extension with a static `import` of a package
that is not there is left out of the build (above).

**Every `pi-bolt` command stops with an extension's error (Pi-Bolt 1.0.4 and earlier, after `pi-bolt compile`).** Those builds
ran every compiled-in extension's top-level code before Pi started, so one that threw stopped every command, `pi-bolt update
--rollback` included. Put the build before back by hand: in the installation folder (`~/.pi-bolt`), replace the build folder
(`pi-bolt-<platform>`) with `pi-bolt-<platform>.previous`, or run the installer again. Pi-Bolt 1.0.5 runs an extension's code only
when Pi loads it.

**`pi-bolt compile` stops with `Could not resolve` or another error of the bundler in an extension.** Below the bundler's
error, `pi-bolt compile` names the extension it is in and gives the `pi-bolt compile --exclude <name>` that leaves it out: it
then loads from its files, as it does without `pi-bolt compile`. `--exclude` takes the names `pi-bolt compile --list` gives,
such as `pi-system-prompt` in `pi-system-prompt (package): compiling`, or the package's name or the extension's file, not a
package the extension imports: one that names no extension stops the compile and lists the names there are. Pi-Bolt 1.0.4 and earlier also stopped at Pi's older names for its modules, such as
`@mariozechner/pi-tui` (#174); later releases compile those in ([what it copies](PLUGINS.md#what-it-copies)).

**A run-time plugin is slow.** On the default build, plugins loaded at run time are interpreted. Compile them in
([PLUGINS.md](PLUGINS.md)) or use the `linux-x64-jit` build.

**In a container (Docker).** Pi-Bolt needs nothing from the image but glibc 2.17 or later, and runs in tmux or zmx there as
anywhere. With a memory limit, count the executable too: its code is file-backed memory that the kernel charges to the
container and has to read again when the limit pushes it out. Pi-Bolt works from a limit of about 100 MB, at twice the CPU and
with pauses of a second; 256 MB or more leaves it alone. A CPU limit (`--cpus`) lowers the number of threads Pi-Bolt starts.

**A Herdr restart does not reopen the Pi-Bolt session.** Herdr runs the restore command with its server's `PATH`, which must
include `pi-bolt`: start Herdr from a terminal, not with `brew services`. Agents that pi-herdr starts in other panes run stock
Pi (`pi`), which must be installed.

**`herdr agent list` shows the Pi-Bolt pane without a session.** Herdr stores an agent's session (`agent_session`) only for
the integrations it ships, and Pi-Bolt is not one of them. The pane's state and its resume command are stored anyway, so the
sidebar and a Herdr restart work; what is missing is the session, which automation reading `herdr agent list` or
`herdr pane get` does not find. Start Pi-Bolt in the pane with `pi-bolt --herdr-pi`, which reports as Herdr's own Pi
integration so the session is stored ([integrations](https://pi-bolt.opensec.in/docs/integrations.html)). The flag needs the running process to be named `pi`: on
Linux and macOS Pi-Bolt re-executes itself with `pi` as its command name, and on Windows the process has to start from a
file named `pi.exe`, a hardlink or a copy. When that did not happen, a startup warning says so and Pi-Bolt reports as
`pi-bolt` after all. On Windows the session is stored only for the run started as `pi.exe`: the reported resume command
starts `pi-bolt`, so a restored pane reports as `pi-bolt` again.

**Pi-Bolt does not show up in a Herdr pane where another agent ran.** When another agent's Herdr integration (Cursor's, for
example) left its session on the pane, Herdr keeps the pane for that session: it takes a report from another agent only when
the agent it sees in the pane's foreground is one it ships an integration for, and Pi-Bolt is not one of them. Pi-Bolt's
reports reach Herdr but do not take the pane; Herdr refuses the resume command (`resume_not_accepted` in Herdr's log), and
Pi-Bolt sends its state without it, offering the command again at most every 10 minutes, so it is recorded soon after the
pane becomes free. Start Pi-Bolt in a new pane, or start it with `pi-bolt --herdr-pi` (above), which Herdr lets take the pane
from the other agent.

**Startup is slower than expected.** Check that the compiled code is used (above). Check `PI_TIMING=1` for slow extension
factories. A cold page cache (the first start after boot or install) adds the time to read the executable from disk.

## macOS

**"pi" is killed at once (`zsh: killed`), or macOS says it cannot verify the developer.** The executable carries a quarantine
attribute: it was downloaded with a browser (or unpacked by something that keeps the attribute). Pi-Bolt's executables are signed
ad hoc, which Gatekeeper does not accept for quarantined files. Install with the installer or npm, which do not quarantine, or
remove the attribute from the unpacked folder: `xattr -dr com.apple.quarantine pi-bolt-darwin-arm64`.

**"Pi-Bolt runs on Macs with Apple silicon only".** Pi-Bolt has no build for Intel Macs. From a terminal that runs under Rosetta on
an Apple silicon Mac, the installer installs the ARM64 build, which runs natively.

**Re-signing the executable.** `codesign` may re-sign it, keeping the whole file covered: Pi-Bolt maps its compiled code from the
file. With the hardened runtime (`-o runtime`), add the entitlement `com.apple.security.cs.disable-library-validation`: without
it macOS does not load the ad hoc signed libraries beside the executable (`native/`, `libsystem/`) or an extension's native
modules. The `-jit` build also needs `com.apple.security.cs.allow-jit` for its JIT.

**`libsystem/`.** The folder beside `pi` makes starting faster ([ARCHITECTURE.md](ARCHITECTURE.md#the-macos-arm64-port)). Link `pi`
(as the installer does) rather than copy it alone.

## Windows

**`pi-bolt` is not found after installing.** The installer adds `%USERPROFILE%\.pi-bolt\pi-bolt-win32-x64` to your user PATH,
which terminals opened afterwards have: open a new one. With `npm install -g pi-bolt`, npm's global folder (`npm prefix -g`) must
be on PATH, and npm must run the package's install script (`npm install -g pi-bolt --allow-scripts=pi-bolt` on npm 11.19 and
later).

**The bash tool says "No bash shell found", or answers "Windows Subsystem for Linux has no installed distributions".** Pi's
bash tool runs Git Bash. Install [Git for Windows](https://git-scm.com/download/win); Pi-Bolt finds it in Program Files, in
`%LOCALAPPDATA%\Programs\Git` (installed for one user), scoop's, or through the `git.exe` on PATH (a portable Git). WSL's
`bash.exe` is used only when there is no other bash. Or set `shellPath` in `~\.pi\agent\settings.json` to a `bash.exe` of your
choice. The PowerShell tool needs nothing.

**Pasting several lines sends each line as its own prompt.** The console window of Windows 10 (conhost) does not mark a paste as
one, so Pi sees the lines as typed, each ending with Enter. Use Windows Terminal (the default on Windows 11; on Windows 10 from
the Microsoft Store), or VS Code's terminal, which do.

**Characters like `é` from a Windows program come out as `?` through the bash tool.** Programs such as `cmd.exe` write in the
console's code page, not UTF-8, and the bash tool reads UTF-8. The PowerShell tool reads them correctly.

**A program in your project folder is not run by its name.** A command named without a path (`git`, `npm`) is looked up on
PATH only, never in the working directory, so a repository cannot put its own `git.cmd` in front of yours. Run a program of the
project by its path: `.\tools\build.cmd`. The same holds in the tools' shells, so an npm script that runs `gradlew` or `build`
of the project's folder by name fails inside Pi; have the script name it by its path (`.\gradlew`).

**A program keeps running after Escape or the bash tool's timeout.** Stopping a command ends the processes it started. On the
default build, though, a native program whose own parent has already exited (a dev server a launcher started and left) is not
found, and keeps running: end it in Task Manager, or use the `-jit` build (`$env:PIBOLT_VARIANT = "x64-jit"` before installing),
which ends those too.

**The first start after installing or updating an extension takes seconds.** Microsoft Defender checks each file of a newly
installed package the first time it is read (about 15-20 ms a file; a large extension has hundreds), and the extension's
TypeScript is compiled once into `~\.pi\agent\cache\jiti`. Later starts use that cache and read files Defender has already
checked: pi-subagents, for one, loads in about 0.5 s instead of 8. This is Defender doing its job; do not exclude Pi's folders
from it.

**The bash tool says `shellPath` "is not a bash".** `shellPath` names the bash the bash tool runs (Git Bash's `bash.exe`, say).
`cmd.exe` and PowerShell are not one; PowerShell commands go through the PowerShell tool.

**SmartScreen warns about `pi-bolt.exe` downloaded with a browser.** The executable has no Authenticode signature yet. The
installers check the release's own signature and do not mark what they download; install with them rather than from the browser.

**A crash on Windows.** The text Pi-Bolt prints includes an `Args:` line with the whole command line, `-p` prompt included:
remove anything private from it before you post it.

## Reporting a problem

Please [open an issue](https://github.com/opensec-git/Pi-Bolt/issues/new) with:

- the output of `pi-bolt doctor` (the build, installation, extensions and packages, and the problems it finds; no keys or
  tokens, and your home folder shown as `~`);
- on Linux, `ldd --version | head -1`; on Windows, the terminal (Windows Terminal, the console window, VS Code);
- whether the problem also happens with the `-jit` build ([installation guide](https://pi-bolt.opensec.in/docs/installation.html#builds)), and with stock Pi.

If it does not happen with stock Pi, it is a Pi-Bolt bug. If it also happens with stock Pi, report it to
[Pi](https://github.com/earendil-works/pi/issues).

### A crash

When Pi-Bolt crashes it prints "Pi-Bolt has crashed", some lines about the system, and a link that starts with
`https://pi-bolt.opensec.in/crash/`. The link holds an encoded stack trace and nothing else: no file names, paths or data of
yours. Nothing is sent, unless you set `BUN_ENABLE_CRASH_REPORTING=1` or `BUN_CRASH_REPORT_URL`. Please include the link in the
issue, with what you were doing. Pi-Bolt's maintainers decode it against the symbols of that release. (In Pi-Bolt 0.3.0 and
earlier the message named Bun and the link went to bun.report, which cannot decode Pi-Bolt traces: report those here too.)
