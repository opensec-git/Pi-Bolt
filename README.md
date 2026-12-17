<a href="https://pi-bolt.opensec.in">
  <img alt="Pi-Bolt: Pi, the coding agent, compiled to native code" src="docs/images/readme-banner.webp" width="100%">
</a>

<p align="center">
  <b>The <a href="https://github.com/earendil-works/pi">Pi</a> coding agent, compiled ahead of time to one native executable.</b><br>
  Linux, macOS, Windows and Android. No Node.js, no Bun, no JIT. Your Pi setup works unchanged.
</p>

<p align="center">
  <a href="https://github.com/opensec-git/Pi-Bolt/releases/latest"><img alt="Latest release" src="https://img.shields.io/npm/v/pi-bolt?style=flat-square&label=release&color=f7c04a&labelColor=1c1a17" /></a>
  <a href="sources.json"><img alt="The Pi release Pi-Bolt is built on" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fopensec-git%2FPi-Bolt%2Fpi-bolt%2Fsources.json&query=%24.pi.tag&label=built%20on%20pi&color=4c96ea&labelColor=1c1a17&style=flat-square" /></a>
  <a href="https://www.npmjs.com/package/pi-bolt"><img alt="npm downloads" src="https://img.shields.io/npm/dm/pi-bolt?style=flat-square&label=downloads&color=4c96ea&labelColor=1c1a17" /></a>
  <a href="https://github.com/opensec-git/Pi-Bolt/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/opensec-git/Pi-Bolt/ci.yml?branch=pi-bolt&event=push&style=flat-square&label=ci&labelColor=1c1a17" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2fbf71?style=flat-square&labelColor=1c1a17" /></a>
</p>

<p align="center">
  <a href="https://pi-bolt.opensec.in"><b>Website</b></a> &nbsp;·&nbsp;
  <a href="#install"><b>Install</b></a> &nbsp;·&nbsp;
  <a href="#features"><b>Features</b></a> &nbsp;·&nbsp;
  <a href="#benchmarks"><b>Benchmarks</b></a> &nbsp;·&nbsp;
  <a href="https://pi-bolt.opensec.in/docs/"><b>Docs</b></a> &nbsp;·&nbsp;
  <a href="https://opensec.in/arcova"><b>Mac app</b></a>
</p>

<p align="center">
  <a href="https://github.com/opensec-git/Pi-Bolt"><img alt="Star Pi-Bolt on GitHub" src="https://img.shields.io/github/stars/opensec-git/Pi-Bolt?style=for-the-badge&logo=github&logoColor=white&label=Star%20Pi-Bolt&labelColor=1c1a17&color=f7c04a" height="36"></a>
  &nbsp;
  <a href="https://buymeacoffee.com/REPLACE-WITH-YOUR-PAGE"><img alt="Buy me a coffee" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" height="36"></a>
</p>

<br>

<p align="center">
  <img alt="Pi-Bolt in a terminal on the vercel/ms repository: two background agents have added compound durations, so ms('1h 30m') returns 5400000, with tests and README docs, and all 175 tests pass" src="site/assets/hero/pibolt-poster-1984.webp" width="920">
</p>

<a id="quick-start"></a>

## Install

```bash
curl -fsSL https://pi-bolt.opensec.in/install.sh | sh        # Linux, macOS, Android (Termux)
```

```powershell
irm https://pi-bolt.opensec.in/install.ps1 | iex             # Windows (PowerShell)
```

Then run `pi-bolt` in any project. New to Pi? `/login` connects a provider; your `~/.pi/agent` is used as is.

<details>
<summary><b>Homebrew, Scoop, npm, Bun, mise, AUR</b></summary>

- Command Prompt: `powershell -c "irm https://pi-bolt.opensec.in/install.ps1 | iex"`
- Homebrew (macOS on Apple silicon, Linux): `brew install opensec-git/tap/pi-bolt`, updated with `brew upgrade pi-bolt`
- Scoop (Windows): `scoop bucket add opensec-git https://github.com/opensec-git/scoop-bucket`, then
  `scoop install opensec-git/pi-bolt`, updated with `scoop update pi-bolt`
- mise: `github:opensec-git/Pi-Bolt` with the options in the
  [installation guide](https://pi-bolt.opensec.in/docs/installation.html), updated with
  `mise upgrade --bump github:opensec-git/Pi-Bolt`
- npm: `npm install -g --allow-scripts=pi-bolt pi-bolt`, updated with `npm install -g --allow-scripts=pi-bolt pi-bolt@latest`
- Bun: `bun add -g --trust pi-bolt`
- Arch Linux: the community AUR package [`pi-bolt-bin`](https://aur.archlinux.org/packages/pi-bolt-bin) (the x86-64
  baseline and ARM64 builds), `paru -S pi-bolt-bin`, or [`pi-bolt-avx2-bin`](https://aur.archlinux.org/packages/pi-bolt-avx2-bin)
  for the x86-64 AVX2 build; both check the download against the release's checksum

</details>

<details>
<summary><b>Updates and rollback</b></summary>

```bash
pi-bolt update                  # install the latest release
pi-bolt update --rollback       # put back the build it replaced
pi-bolt update --channel beta   # take pre-releases too
```

These update the installer's installations. To have Pi-Bolt install new releases in the background as a session starts (at
most once a day; they start next time), turn on **Automatic updates** in `/settings`, which is off by default;
`PIBOLT_NO_AUTO_UPDATE=1` turns it off for scripts and CI. After `pi-bolt update --rollback`, automatic updates leave the
release you went back from alone and install only a newer one; `pi-bolt update` installs the latest and ends that. For an npm install, `pi-bolt update` asks the npm registry for the latest version
and prints the npm command that installs it; `pi-bolt update --rollback` says to install the version you want with
`npm install -g --allow-scripts=pi-bolt pi-bolt@<version>`. Homebrew, Scoop and mise installs are updated with their own
commands, which `pi-bolt update` prints.

New to Pi? Run `/login` to connect a provider. Your Pi configuration in `~/.pi/agent` is used as is. Pi-Bolt installs next to Pi as `pi-bolt`, so both can stay installed;
running the installer again updates, reinstalls or uninstalls it.

The Google AI Ultra plan sign-in (`/login google-ai-ultra`) uses a Google OAuth client registered for Pi-Bolt, which it
reads from `PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_ID` and `PI_BOLT_GOOGLE_AI_ULTRA_CLIENT_SECRET`. Without both, the sign-in stops
with an error naming them, before a browser opens.

</details>

<details>
<summary><b>Optional extensions the installer offers</b></summary>

The installer verifies the release signature and offers three optional extensions by OpenSec:

- [`opensec-pi-subagents`](https://www.npmjs.com/package/opensec-pi-subagents): specialized agents in separate sessions,
  parallel workflows and scheduled jobs.
- [`opensec-pi-todo`](https://www.npmjs.com/package/opensec-pi-todo): a todo list for the model, shown as a live panel above the
  editor.
- [`opensec-pi-fff`](https://www.npmjs.com/package/opensec-pi-fff): pi-fff's fast fuzzy find, grep and `@`-mentions, at full
  speed on the default build.

</details>

<details>
<summary><a id="jit-build-for-heavy-plugins"></a><b>JIT build, for heavy plugins</b></summary>

The default build has no JIT: Pi's own code is compiled machine code, and an extension loaded at run time is interpreted. Light
extensions don't notice. For extensions that do heavy work (search, parsing) or use `bun:ffi`, install the JIT build. Pi itself
stays compiled, so it is within about 5% of the default.

With npm or Bun on macOS, Linux or Termux, select the JIT build for one session. The launcher downloads the matching signed
build on first use and reuses it on later runs.

```bash
PIBOLT_VARIANT=jit pi-bolt --extension ./word-count.ts
```

With the standalone installer, put the JIT build alongside your usual command and run it directly.

```bash
curl -fsSL https://pi-bolt.opensec.in/install.sh | PIBOLT_VARIANT=jit PIBOLT_NO_PATH=1 sh
~/.pi-bolt/pi-bolt-jit --extension ./word-count.ts
```

Omit `PIBOLT_NO_PATH=1` to make the JIT build your `pi-bolt` command. On Windows, set `$env:PIBOLT_VARIANT = "jit"` before
running the PowerShell installer or installing the npm package. For a side-by-side PowerShell install, also set
`$env:PIBOLT_NO_PATH = "1"` and run `& "$env:USERPROFILE\.pi-bolt\pi-bolt-win32-x64-jit\pi-bolt.exe"`.
Use `--version` with the selected command to confirm that it reports `JIT on`.

On the default build, an extension that needs the JIT (it calls into a native library through `bun:ffi`) fails with a line that
names the extension and gives the command that switches to the JIT build.

</details>

<details>
<summary><b>Manual download</b></summary>

Download a build from the [latest release](https://github.com/opensec-git/Pi-Bolt/releases/latest), check it against
`SHA256SUMS`, unpack it and run `./pi` (on Windows, `pi-bolt.exe`).

| Download | For |
|---|---|
| `pi-bolt-linux-x64.tar.xz` | **Linux**, CPUs with AVX2 (Intel Haswell, AMD Zen and later) |
| `pi-bolt-linux-x64-baseline.tar.xz` | Linux, any x86-64 CPU |
| `pi-bolt-linux-arm64.tar.xz` | **Linux** ARM64, any 64-bit ARM CPU (Raspberry Pi 3 and later, AWS Graviton, Ampere) |
| `pi-bolt-darwin-arm64.tar.xz` | **macOS**, Apple silicon |
| `pi-bolt-win32-x64.zip` | **Windows** x64; compiled code on CPUs with AVX2, bytecode on others |

`-jit` builds are for heavy use of plugins loaded at run time; the runtime and kit archives are what `pi-bolt compile` builds
with ([compiling plugins in](docs/PLUGINS.md)). In Termux, use the installer: it sets the executable's loader to Termux's glibc
([Android](#android-termux)).

</details>

<details>
<summary><a id="android-termux"></a><b>Android (Termux)</b></summary>

In [Termux](https://termux.dev) from F-Droid or GitHub (the Google Play version has no glibc packages), run the same
`curl ... | sh` command. Pi-Bolt is a glibc program and Android's libc is not glibc, so the installer first installs Termux's
glibc (`pkg install glibc-repo && pkg install glibc`, after asking), sets it as the executable's loader, and links `pi-bolt`
into `$PREFIX/bin`.

`pi-bolt` is a small launcher that starts Pi-Bolt in Android's time zone and without Termux's `LD_PRELOAD` (a library of
Android's libc, which glibc cannot load); the programs Pi-Bolt starts get it back. The installer copies Termux's `resolv.conf`
and `hosts` to `$PREFIX/glibc/etc`, where Termux's glibc reads them.

</details>

<details>
<summary><a id="requirements"></a><b>Requirements</b></summary>

- **Linux** x86-64 or ARM64 with glibc 2.17 or later (Ubuntu 20.04+, Debian 11+, RHEL/Rocky 8+, Amazon Linux 2, Raspberry Pi
  OS 64-bit), or x86-64 with musl (Alpine 3.23 or later, with `libstdc++`: `apk add libstdc++`). The installer and the npm
  package pick the musl builds there by themselves.
- **Android** 7 or later on 64-bit ARM, in Termux.
- **macOS** 13 or later on Apple silicon. Install with the installer, Homebrew, mise or npm
  ([Troubleshooting](docs/TROUBLESHOOTING.md#macos)).
- **Windows** 10 (1809) or later, or Windows 11, on x64. Install with the installer, Scoop, mise or npm; for problems, see
  [Troubleshooting: Windows](docs/TROUBLESHOOTING.md#windows).
- Windows on ARM64 runs the x64 build, in Windows 11's x64 emulation.

</details>

## Why Pi-Bolt

| | Pi on Node&nbsp;24 | Pi&#8209;Bolt |
|---|---:|---:|
| Ready to type | 423 ms | **41 ms**<br><sub>10×&nbsp;sooner</sub> |
| Writing a 400 KB file through a tool call | 143.7 s | **1.2 s**<br><sub>120×&nbsp;faster</sub> |
| CPU while a long answer streams | 18.6 s | **2.3 s**<br><sub>8×&nbsp;less</sub> |
| CPU per prompt, 40 prompts into a session | 352 ms | **46 ms**<br><sub>7.7×&nbsp;less</sub> |
| Memory after 40 prompts | 521 MB | **117 MB**<br><sub>4.5×&nbsp;less</sub> |

<sub>Pi-Bolt 1.0.0 against Pi 1.4.0 as released, Linux x86-64, one CPU. Every platform: [Benchmarks](#benchmarks).</sub>

<img alt="Pi-Bolt 1.0.0 against Pi 1.4.0 as released, Linux x86-64: writing a 400 KB file 120 times faster than on Node 24 (162 times than on Bun), 8 times less CPU while a long answer streams, 7.1 times less CPU over an interactive session, 4.5 times less memory after 40 prompts" src="docs/images/pi-bolt-benchmarks.png" width="100%">

## Features

<table>
<tr>
<td width="33%" valign="top">

### Subagents
Parallel agents, each in its own session, streaming live under the prompt.

`pi-bolt install npm:opensec-pi-subagents`

</td>
<td width="33%" valign="top">

### Every Pi model
Your logins, models, settings and sessions from `~/.pi/agent`.

`pi-bolt --model sonnet:high`

</td>
<td width="33%" valign="top">

### Compiled extensions
Every Pi extension runs unchanged; compiled in, one loads in under a millisecond.

`pi-bolt compile`

</td>
</tr>
<tr>
<td valign="top">

### Built-in search
`grep` and `find` in-process, following `.gitignore`. No ripgrep or fd to install.

</td>
<td valign="top">

### Editors and agents
The agent panel of Zed, JetBrains IDEs, VS Code and Neovim; an MCP server for other agents.

`pi-bolt --acp` · `pi-bolt --mcp`

</td>
<td valign="top">

### Remote control
Follow and steer a session from the Android app, over your LAN, Tailscale or a Cloudflare tunnel.

`pi-bolt remote-control enable`

</td>
</tr>
</table>

<details>
<summary><b>Every feature in detail</b></summary>

- **Editors:** `pi-bolt --acp` runs Pi-Bolt in the agent panel of Zed, JetBrains IDEs, VS Code, Neovim and other
  [ACP](https://agentclientprotocol.com) editors, with your Pi settings, extensions, skills and sessions. [Setup](docs/ACP.md)
- **Other agents:** `pi-bolt --mcp` is an [MCP](https://modelcontextprotocol.io) server; other agents give Pi-Bolt a task with
  its `prompt` tool and continue the session in later calls. [Setup](docs/MCP.md)
- **Built-in search:** the `grep` and `find` tools are on by default and search in-process (a large tree on worker
  threads), following `.gitignore`, with nothing to install. A `grep` pattern that could backtrack for long on a line (several `.*` on a minified line, nested
  repeats) is searched with ripgrep instead, as Pi searches, found or downloaded as Pi does; without it, the other lines are
  searched and the result names the lines left out. With [`opensec-pi-fff`](https://www.npmjs.com/package/opensec-pi-fff)
  or `@ff-labs/pi-fff` loaded, FFF's search tools are used instead. To turn them off (for an extension with search tools of
  its own), set `"defaultTools": ["-grep", "-find"]` in `~/.pi/agent/settings.json`.
- **Compiled plugins:** `pi-bolt compile` compiles the extensions installed on this machine into your Pi-Bolt (Linux and macOS)
  with the release's own compiler, where they run as machine code. `pi-bolt update` installs the release's build, where they
  load from their files until `pi-bolt compile` compiles them in again.
  [Plugins](docs/PLUGINS.md)
- **Doctor:** `pi-bolt doctor` prints a plain-text report of your installation to paste into an issue. [Details](#pi-bolt-doctor)
- **Updates:** `pi-bolt update` installs the latest release, and `--rollback` puts back the build it replaced; automatic
  updates, when on, do not install the release rolled back from again.
- **Herdr:** Pi-Bolt shows its state in a [Herdr](https://herdr.dev) pane, and a Herdr restart reopens the conversation.
  [Details](#herdr)
- **Paseo:** [Paseo](https://paseo.sh) runs Pi-Bolt as a provider of its own next to Pi, or in place of it.
  [Details](#paseo)
- **ARM64 and Android:** Linux ARM64 builds, and the same installer in Termux. [Android](#android-termux)

Pi extensions work unchanged. The default build has no JIT, so an extension loaded at run time is interpreted; compile the ones
you use every day into Pi-Bolt with `pi-bolt compile`, or use the [JIT build](#jit-build-for-heavy-plugins).

</details>

<details>
<summary><b>Setup in Zed and Claude Code</b></summary>

In Zed's `settings.json` ([other editors](docs/ACP.md)):

```json
"agent_servers": {
  "Pi-Bolt": { "type": "custom", "command": "/full/path/to/pi-bolt", "args": ["--acp"], "env": {} }
}
```

In Claude Code ([other clients](docs/MCP.md)):

```bash
claude mcp add pi-bolt -- /full/path/to/pi-bolt --mcp
```

</details>

<details>
<summary><a id="pi-and-pi-bolt-side-by-side"></a><b>Pi and Pi-Bolt side by side</b></summary>

Pi-Bolt uses Pi's agent directory (`~/.pi/agent`) and shared `packages` list. Ordinary `pi-bolt install` and `pi-bolt remove`
update that shared list, just as Pi does, and drop Pi-Bolt's own entry for that package, so both load what the shared list
declares. Add `--pi-bolt` to change only Pi-Bolt's overrides. Using fictional package names:

```bash
pi-bolt install --pi-bolt npm:@example/bolt-tools
pi-bolt remove --pi-bolt npm:@example/shared-tools
```

`piBolt.packages` extends the shared list. A `-source` entry excludes an inherited package from Pi-Bolt without changing Pi;
other shared packages remain inherited. See [Configuration](https://pi-bolt.opensec.in/docs/configuration.html).

```json
{
  "packages": ["npm:@juicesharp/rpiv-todo"],
  "piBolt": { "packages": ["-npm:@juicesharp/rpiv-todo", "npm:opensec-pi-todo"] }
}
```

</details>

<details>
<summary><a id="pi-bolt-doctor"></a><b>pi-bolt doctor</b></summary>

`pi-bolt doctor` prints a report of your installation, in plain text to paste into an issue: the build and how it was installed,
whether the release's signature verifies, which extensions are compiled in, run at run time or fail to load, how Pi's `packages`
and `piBolt.packages` differ, the Herdr and editor setup, and the problems it finds, such as another `pi-bolt` earlier on your
`PATH`. It prints no keys or tokens, and shows your home folder as `~`. `pi-bolt doctor --offline` leaves out the release
signature and the check for a newer version.

</details>

<details>
<summary><a id="herdr"></a><b>Herdr</b></summary>

In a [Herdr](https://herdr.dev) pane, Pi-Bolt shows up as `pi-bolt` (idle, working or blocked), and a Herdr restart reopens the
same conversation in the same pane. There is nothing to install; `"-builtin:herdr"` in the `extensions` setting turns it off.
Restoring a session needs Herdr 0.9.2 or later. To start other agents in Herdr panes from Pi-Bolt, install
[pi-herdr](https://www.npmjs.com/package/@andrewjacop/pi-herdr): `pi-bolt install npm:@andrewjacop/pi-herdr`.

For a pane's agent Herdr tracks its state, the command that reopens its session, and the session itself (`agent_session`); it
saves the last two for a server restart. A `pi-bolt` pane reports its state and that command, so the sidebar works and a
restart reopens the conversation, but Herdr stores the session only for the agents it ships, so `herdr agent list` and
`herdr pane get` show none.

The reported command opens the session file with the same `--agent-dir` and the same restriction and resource flags
(`--tools`, `--no-extensions` and so on) the session was started with. When those flags were typed in another directory than
the session's, no command is reported, so a restart does not bring the session back without them.

`pi-bolt --herdr-pi` reports as Herdr's own Pi integration (`source=herdr:pi`, `agent=pi`), which is one of them, so the
session is stored. Restoring does not depend on the flag: Herdr runs the resume command Pi-Bolt reports either way, and that
command carries `--herdr-pi`, so on Linux and macOS a restored session reports the same way. Herdr identifies an agent by
the command name of the foreground process, so the flag re-execs an interactive Pi-Bolt with `pi` as that name, and
a display-only metadata report keeps the sidebar naming `Pi-Bolt`. Windows has no `exec`: start Pi-Bolt through a file named
`pi.exe`, a hardlink or a copy, and pass `--herdr-pi`; a process named otherwise gets a startup warning and reports as
`pi-bolt`. The resume command starts `pi-bolt` either way, so on Windows a restored pane reports as `pi-bolt` again and only
the run started as `pi.exe` stores the session.

</details>

<details>
<summary><a id="paseo"></a><b>Paseo</b></summary>

[Paseo](https://paseo.sh) starts Pi with `pi --mode rpc`, and Pi-Bolt takes the same arguments and speaks the same protocol.
The shell installer offers to add Pi-Bolt next to Pi when it detects Paseo. Set `PIBOLT_PASEO=yes` to add it without asking
where Paseo is installed, or `PIBOLT_PASEO=no` to skip; unattended installs skip it by default. It uses the installed
command's full path in `${PASEO_HOME:-$HOME/.paseo}/config.json`, leaves an existing `pi-bolt` provider unchanged, and does
not reload or restart Paseo. Run `paseo reload` for that home afterward. Uninstalling Pi-Bolt leaves Paseo's configuration in
place.

To add it manually, merge this into `~/.paseo/config.json` (or `$PASEO_HOME/config.json`):

```json
{
  "agents": {
    "providers": {
      "pi-bolt": { "extends": "pi", "label": "Pi-Bolt", "command": ["pi-bolt"] }
    }
  }
}
```

`"extends": "pi"` tells Paseo to drive it the way it drives Pi; `command` only changes the executable. Use the full path that
`command -v pi-bolt` prints if Paseo's daemon does not have `pi-bolt` on its `PATH`. Run `paseo reload` or restart Paseo, then
pick Pi-Bolt in the app or run `paseo run --provider pi-bolt "your task"`. `paseo provider diagnostic pi-bolt` shows the
executable and version Paseo found.

To run every Pi agent on Pi-Bolt instead, change the command of the `pi` provider:
`{ "agents": { "providers": { "pi": { "command": ["pi-bolt"] } } } }`.

Pi-Bolt reads Pi's settings, sign-ins and sessions, so there is nothing else to configure.

</details>

## Benchmarks

Pi-Bolt 1.0.0 against Pi 1.4.0 as released on npm, run by stock Bun 1.4.4 and by Node 24, doing the same work against the same
local model; lower is better.

<details open>
<summary><b>Linux x86-64</b></summary>

| Benchmark | Pi-Bolt | Pi on Bun | Pi on Node 24 |
|---|---:|---:|---:|
| Writing a 400 KB file through a tool call, s | **1.2** | 194.8 | 143.7 |
| CPU, streaming a 60,000-character answer, s | **2.34** | 21.92 | 18.62 |
| CPU per prompt, prompts 21 to 40 of a session, ms | **46** | 328 | 352 |
| CPU, interactive session, ms | **167** | 1,087 | 1,180 |
| Memory after 40 prompts, MB | **117** | 309 | 521 |
| Ready to type, ms | **41** | 366 | 423 |

</details>

<details>
<summary><b>Linux ARM64</b></summary>

| Benchmark | Pi-Bolt | Pi on Bun | Pi on Node 24 |
|---|---:|---:|---:|
| Writing a 400 KB file through a tool call, s | **1.3** | 164.1 | 134.5 |
| CPU, streaming a 60,000-character answer, s | **2.32** | 18.82 | 18.19 |
| CPU per prompt, prompts 21 to 40 of a session, ms | **42** | 280 | 299 |
| CPU, interactive session, ms | **156** | 1,021 | 1,099 |
| Memory after 40 prompts, MB | **120** | 299 | 640 |
| Ready to type, ms | **37** | 334 | 390 |

</details>

<details>
<summary><b>macOS (Apple M5)</b></summary>

| Benchmark | Pi-Bolt | Pi on Bun | Pi on Node 24 |
|---|---:|---:|---:|
| Writing a 400 KB file through a tool call, s | **0.6** | 76.2 | 96.7 |
| CPU, streaming a 60,000-character answer, s | **1.35** | 7.10 | 6.47 |
| CPU per prompt, prompts 21 to 40 of a session, ms | **17** | 111 | 149 |
| CPU, interactive session, ms | **80** | 485 | 523 |
| Memory after 40 prompts, MB | **89** | 746 | 1,363 |
| Ready to type, ms | **24** | 120 | 151 |

</details>

<details>
<summary><b>Windows x64</b></summary>

| Benchmark | Pi-Bolt | Pi on Bun | Pi on Node 24 |
|---|---:|---:|---:|
| Writing a 400 KB file through a tool call, s | **1.8** | 131.0 | 110.1 |
| CPU, streaming a 60,000-character answer, s | **2.69** | 44.86 | 39.01 |
| CPU per prompt, prompts 21 to 40 of a session, ms | **53** | 278 | 379 |
| CPU, interactive session, ms | **213** | 1,266 | 1,286 |
| Memory after 40 prompts, MB | **79** | 286 | 378 |
| Ready to type, ms | **78** | 300 | 363 |

</details>

GitHub's runners for Linux (pinned to one CPU) and Windows (2 cores; memory there is the working set); macOS on an Apple M5,
not pinned. Node 22, the method and the raw data: [`bench/results/2026-10-23-stock-bun-1.0.0`](bench/results/2026-10-23-stock-bun-1.0.0).

Against [PiG](https://github.com/MichaelKinsy/PiG) 0.5.1 (Pi ported to Go):
[Pi-Bolt against PiG](docs/BENCHMARKS.md#100-against-pig-051-and-099). Every other result, and the method:
[docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## How it works

1. **Bun bundles Pi** and compiles it to JavaScriptCore bytecode.
2. **An ahead-of-time compiler** turns every function into optimized x86-64 or ARM64 machine code, through B3, the back end of
   JavaScriptCore's top-tier JIT.
3. **A prebuilt heap** holds Pi's modules already loaded, and is mapped from the executable at launch.
4. **A training profile** orders the code so that startup touches as few pages as possible.

<details>
<summary><b>Diagram and sources</b></summary>
<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-works-dark.svg">
  <img alt="Build time: Pi is bundled and compiled to bytecode by bun build, then every function is compiled to machine code by the AOT compiler, guided by a training profile. The result is one executable holding the Bun runtime, a prebuilt heap and the machine code. At launch, pi maps the code and heap from the file and runs main()." src="docs/images/how-it-works-light.svg">
</picture>

The compiler builds on [oven-sh/WebKit#743](https://github.com/oven-sh/WebKit/pull/743). Pi-Bolt ports it to x86-64 and macOS
and adds its own code generation and runtime work ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)). `packages/` is the Pi release
named in [`sources.json`](sources.json) with Pi-Bolt's changes on top; the engine changes are in `patches/`.

</details>

## Documentation

- [Architecture](docs/ARCHITECTURE.md): what the executable contains, how it is built, what happens at launch
- [Building](docs/BUILDING.md): building the runtime and Pi from source, training profiles, tests
- [Benchmarks](docs/BENCHMARKS.md): method, results and raw data
- [Plugins](docs/PLUGINS.md): porting Pi extensions and writing them for AOT
- [Editors](docs/ACP.md): Pi-Bolt in Zed, JetBrains IDEs, VS Code and other ACP editors
- [Other agents](docs/MCP.md): Pi-Bolt as a tool of other agents and MCP clients
- [Troubleshooting](docs/TROUBLESHOOTING.md): diagnostics, environment variables, known limitations
- [Releasing](docs/RELEASING.md): CI, releases, signing

## Contributing

Bug reports, benchmarks on other hardware and fixes are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security
issues privately, as described in [SECURITY.md](SECURITY.md).

<details>
<summary><b>Build from source</b></summary>

```bash
git clone https://github.com/opensec-git/Pi-Bolt.git && cd Pi-Bolt
scripts/fetch-runtime.sh            # the released Pi-Bolt runtime (or build it: docs/BUILDING.md)
scripts/prepare-pi.sh               # builds the Pi in this repository
scripts/build-pi.sh                 # out/pi-bolt/pi
tests/aot/run.sh                    # engine tests
```

</details>

## Maintainers

Pi-Bolt is built and maintained by [OpenSec Intelligence](https://opensec.in):

- [@Kushalkhemka](https://github.com/Kushalkhemka) (Kushal Khemka), primary maintainer: reviews and merges pull requests,
  triages issues, ships releases
- [@opensec-intelligence](https://github.com/opensec-intelligence), OpenSec's account: core maintainer

Pi's commit history is kept in this repository, so Pi's authors appear in the contributor list. See
[CONTRIBUTING.md](CONTRIBUTING.md#maintainers).

## Written about Pi-Bolt

- [Pi-Bolt: A Compiled Coding Agent That Can Afford Guardrails](https://blog.arihantdeva.com/blog/pi-bolt-compiled-coding-agent-guardrails)
  by Arihant Deva, an independent write-up with its own measurements
  ([#253](https://github.com/opensec-git/Pi-Bolt/issues/253)).

## Star history

<a href="https://www.star-history.com/#opensec-git/pi-bolt&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=opensec-git/pi-bolt&type=Date&theme=dark">
    <img alt="Star history of Pi-Bolt" src="https://api.star-history.com/svg?repos=opensec-git/pi-bolt&type=Date" width="600">
  </picture>
</a>

<br>

<p align="center">
  <b>If Pi-Bolt saves you time, star the repository: it helps other Pi users find it.</b>
</p>

<p align="center">
  <a href="https://github.com/opensec-git/Pi-Bolt"><img alt="Star Pi-Bolt on GitHub" src="https://img.shields.io/github/stars/opensec-git/Pi-Bolt?style=for-the-badge&logo=github&logoColor=white&label=Star%20Pi-Bolt&labelColor=1c1a17&color=f7c04a" height="36"></a>
  &nbsp;
  <a href="https://buymeacoffee.com/REPLACE-WITH-YOUR-PAGE"><img alt="Buy me a coffee" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" height="36"></a>
</p>

## License

MIT. Release executables include Bun (MIT), JavaScriptCore (LGPL-2.0 and BSD), ICU (Unicode License) and Pi (MIT); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

> [!NOTE]
> Pi-Bolt is an independent fork of [Pi](https://github.com/earendil-works/pi), not affiliated with Pi's authors or with Oven.

<p align="center">
  Built on <a href="https://github.com/earendil-works/pi">Pi</a> by Mario Zechner and contributors,
  and <a href="https://github.com/oven-sh/bun">Bun</a> by Oven.
</p>
