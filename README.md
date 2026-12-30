<p align="center">
  <a href="https://pi-bolt.opensec.in"><img alt="Pi-Bolt" src="docs/images/logo.svg" width="88"></a>
</p>

<h1 align="center">Pi-Bolt</h1>

<p align="center">
  <b>The <a href="https://github.com/earendil-works/pi">Pi</a> coding agent, compiled ahead of time to native code.</b><br>
  Much faster than Pi on Node or Bun, and smooth hours into a session. Your Pi setup works unchanged.
</p>

<p align="center">
  <a href="#install"><b>Download</b></a> &nbsp;·&nbsp;
  <a href="https://pi-bolt.opensec.in">Website</a> &nbsp;·&nbsp;
  <a href="https://pi-bolt.opensec.in/docs/">Docs</a> &nbsp;·&nbsp;
  <a href="docs/BENCHMARKS.md">Benchmarks</a> &nbsp;·&nbsp;
  <a href="https://opensec.in/arcova">Arcova for Mac</a> &nbsp;·&nbsp;
  <a href="https://github.com/opensec-git/Pi-Bolt/issues">Report an issue</a>
</p>

<p align="center">
  <a href="https://github.com/opensec-git/Pi-Bolt"><img alt="Star Pi-Bolt on GitHub" src="https://img.shields.io/github/stars/opensec-git/Pi-Bolt?style=flat-square&logo=github&logoColor=white&label=Star&labelColor=1c1a17&color=f7c04a"></a>
  <a href="https://buymeacoffee.com/pibolt"><img alt="Buy me a coffee" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=flat-square&logo=buymeacoffee&logoColor=black"></a>
</p>

<br>

<a href="https://pi-bolt.opensec.in"><img alt="Pi-Bolt in a terminal on the vercel/ms repository, over the website's storm: two background agents have added compound durations, so ms('1h 30m') returns 5400000, with tests and README docs, and all 175 tests pass" src="docs/images/readme-hero.webp" width="100%"></a>

<a id="quick-start"></a>

## Install

```bash
curl -fsSL https://pi-bolt.opensec.in/install.sh | sh      # macOS, Linux, Android (Termux)
```

```powershell
irm https://pi-bolt.opensec.in/install.ps1 | iex           # Windows
```

Then run `pi-bolt` in any project. New to Pi? `/login` connects a provider; your `~/.pi/agent` is used as is.

| Platform | Install |
|---|---|
| macOS (Apple silicon), Linux x86-64 and ARM64 | `curl -fsSL https://pi-bolt.opensec.in/install.sh \| sh` |
| Windows x64 | `irm https://pi-bolt.opensec.in/install.ps1 \| iex` |
| Android | the [Pi-Bolt app](https://pi-bolt.opensec.in/android), or the install script in Termux |
| Homebrew | `brew install opensec-git/tap/pi-bolt` |
| Nix (flakes) | `nix profile install github:opensec-git/Pi-Bolt` |
| npm | `npm install -g --allow-scripts=pi-bolt pi-bolt` |
| Scoop | `scoop bucket add opensec-git https://github.com/opensec-git/scoop-bucket` then `scoop install opensec-git/pi-bolt` |

`pi-bolt update` installs the latest release and `pi-bolt update --rollback` puts back the one it replaced. Bun, mise, the AUR
packages, manual downloads, the JIT build and requirements: [installation guide](https://pi-bolt.opensec.in/docs/installation.html).

## Why it's fast

Every function is compiled to machine code when the executable is built, so nothing is parsed or JIT-compiled at launch.

<img alt="Pi-Bolt 1.0.0 against Pi 1.4.0 as released, Linux x86-64: writing a 400 KB file 120 times faster than on Node 24 (162 times than on Bun), 8 times less CPU while a long answer streams, 7.1 times less CPU over an interactive session, 4.5 times less memory after 40 prompts" src="docs/images/pi-bolt-benchmarks.png" width="100%">

| | Pi on Node&nbsp;24 | Pi&#8209;Bolt |
|---|---:|---:|
| Ready to type | 423 ms | **41 ms** · 10× sooner |
| Writing a 400 KB file through a tool call | 143.7 s | **1.2 s** · 120× faster |
| CPU while a long answer streams | 18.6 s | **2.3 s** · 8× less |
| CPU per prompt, 40 prompts into a session | 352 ms | **46 ms** · 7.7× less |
| Memory after 40 prompts | 521 MB | **117 MB** · 4.5× less |

<sub><i>Pi-Bolt 1.0.0 against Pi 1.4.0 as released, Linux x86-64, one CPU. Every platform, Pi on Bun, other Pi agents and the raw data: <a href="docs/BENCHMARKS.md">BENCHMARKS.md</a>.</i></sub>

## What you get

- **The same Pi.** Commands, sessions, settings, providers and logins carry over; every Pi extension runs unchanged.
- **Subagents.** Parallel agents, each in its own session, streaming live under the prompt.
- **Compiled extensions.** `pi-bolt compile` builds the extensions you install into the binary, where they load in under a millisecond. [Plugins](docs/PLUGINS.md)
- **Built-in search.** `grep` and `find` run in-process and follow `.gitignore`, with no ripgrep or fd to install.
- **Editors and other agents.** `pi-bolt --acp` runs in Zed, JetBrains IDEs, VS Code and Neovim; `pi-bolt --mcp` serves Pi-Bolt to Claude Code, Codex and Cursor. [ACP](docs/ACP.md) · [MCP](docs/MCP.md)
- **Remote control.** Follow and steer a session from the Android app, over your LAN, Tailscale or a Cloudflare tunnel.
- **Updates you can undo.** `pi-bolt update`, `--rollback` and a beta channel; signed releases, checked before anything is installed.

Herdr, Paseo, `pi-bolt doctor` and running Pi and Pi-Bolt side by side: [integrations](https://pi-bolt.opensec.in/docs/integrations.html).

## Arcova for Mac

Prefer a window? [Arcova](https://opensec.in/arcova) is the Mac app for Pi-Bolt: agents side by side, plan mode, diff review and security built in.

<a href="https://opensec.in/arcova"><img alt="Arcova over opensec.in's lighthouse: a cJSON audit with four subagents running, each one's reads and commands streaming in the transcript, and the Agents panel" src="docs/images/readme-arcova.webp" width="100%"></a>

## How it works

1. **Bun bundles Pi** and compiles it to JavaScriptCore bytecode.
2. **An ahead-of-time compiler** turns every function into optimized x86-64 or ARM64 machine code, through B3, the back end of
   JavaScriptCore's top-tier JIT.
3. **A prebuilt heap** holds Pi's modules already loaded, and is mapped from the executable at launch.
4. **A training profile** orders the code so that startup touches as few pages as possible.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-works-dark.svg">
  <img alt="Build time: Pi is bundled and compiled to bytecode by bun build, then every function is compiled to machine code by the AOT compiler, guided by a training profile. The result is one executable holding the Bun runtime, a prebuilt heap and the machine code. At launch, pi maps the code and heap from the file and runs main()." src="docs/images/how-it-works-light.svg">
</picture>

## Documentation

- [Getting started](https://pi-bolt.opensec.in/docs/quickstart.html): install, sign in, first session
- [Architecture](docs/ARCHITECTURE.md): what the executable contains and what happens at launch
- [Benchmarks](docs/BENCHMARKS.md): method, results and raw data
- [Plugins](docs/PLUGINS.md): porting Pi extensions and writing them for AOT
- [Building](docs/BUILDING.md): the runtime and Pi from source, training profiles, tests
- [Troubleshooting](docs/TROUBLESHOOTING.md): diagnostics, environment variables, known limitations

## Maintainers

Pi-Bolt is built and maintained by [OpenSec Intelligence](https://opensec.in).

<table>
  <tr>
    <td align="center" width="200">
      <a href="https://github.com/Kushalkhemka"><img src="https://github.com/Kushalkhemka.png?size=160" width="80" height="80" alt=""><br><b>Kushal Khemka</b></a><br>
      <a href="https://github.com/Kushalkhemka">@Kushalkhemka</a><br>
      <sub>Primary maintainer</sub>
    </td>
    <td align="center" width="200">
      <a href="https://github.com/opensec-intelligence"><img src="https://github.com/opensec-intelligence.png?size=160" width="80" height="80" alt=""><br><b>OpenSec Intelligence</b></a><br>
      <a href="https://github.com/opensec-intelligence">@opensec-intelligence</a><br>
      <sub>Core maintainer</sub>
    </td>
  </tr>
</table>

The primary maintainer reviews and merges pull requests, triages issues and ships releases. Pi's commit history is kept in
this repository, so Pi's authors appear in the contributor list too: see [CONTRIBUTING.md](CONTRIBUTING.md#maintainers).

## Contributing

Bug reports, benchmarks on other hardware and fixes are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues
privately, as [SECURITY.md](SECURITY.md) describes.

Written about Pi-Bolt: [Pi-Bolt: A Compiled Coding Agent That Can Afford Guardrails](https://blog.arihantdeva.com/blog/pi-bolt-compiled-coding-agent-guardrails) by Arihant Deva, an independent write-up with its own measurements ([#253](https://github.com/opensec-git/Pi-Bolt/issues/253)).

<br>

<p align="center">
  If Pi-Bolt saves you time, <b>star it</b>: it helps other Pi users find it.
  <br><br>
  <a href="https://github.com/opensec-git/Pi-Bolt"><img alt="Star Pi-Bolt on GitHub" src="https://img.shields.io/github/stars/opensec-git/Pi-Bolt?style=for-the-badge&logo=github&logoColor=white&label=Star%20Pi-Bolt&labelColor=1c1a17&color=f7c04a" height="34"></a>
  &nbsp;
  <a href="https://buymeacoffee.com/pibolt"><img alt="Buy me a coffee" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" height="34"></a>
</p>

## License

MIT. Release executables include Bun (MIT), JavaScriptCore (LGPL-2.0 and BSD), ICU (Unicode License) and Pi (MIT); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

> [!NOTE]
> Pi-Bolt is an independent fork of [Pi](https://github.com/earendil-works/pi), not affiliated with Pi's authors or with Oven.
