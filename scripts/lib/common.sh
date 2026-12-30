# shellcheck shell=bash
# Shared helpers for the Pi-Bolt scripts. Sourced, not run.
set -euo pipefail
# (mapfile, and empty arrays under set -u: bash 4.4. macOS's /bin/bash is 3.2: brew install bash.)
if [ "${BASH_VERSINFO[0]}" -lt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -lt 4 ]; }; then
	printf 'error: bash 4.4 or later is required (this is %s); on macOS: brew install bash\n' "$BASH_VERSION" >&2
	exit 1
fi

PIBOLT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Where sources, toolchains and builds live; override with PIBOLT_WORK.
PIBOLT_WORK="${PIBOLT_WORK:-$PIBOLT_ROOT/.work}"
# The Pi to build: this repository, which is a fork of Pi. Override with PIBOLT_PI or --pi.
PIBOLT_PI="${PIBOLT_PI:-$PIBOLT_ROOT}"

log() { printf '\033[1;36m==>\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[1;33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "'$1' is required but not installed"; }

# The platform, as builds and release files are named: linux-x64, darwin-arm64.
case "$(uname -s)" in
Linux) PIBOLT_OS=linux ;;
Darwin) PIBOLT_OS=darwin ;;
*) PIBOLT_OS="$(uname -s | tr '[:upper:]' '[:lower:]')" ;;
esac
case "$(uname -m)" in
x86_64 | amd64) PIBOLT_ARCH=x64 ;;
arm64 | aarch64) PIBOLT_ARCH=arm64 ;;
*) PIBOLT_ARCH="$(uname -m)" ;;
esac
# shellcheck disable=SC2034 # for the scripts that source this
PIBOLT_PLATFORM="$PIBOLT_OS-$PIBOLT_ARCH"
# The C library on Linux: musl (Alpine) or glibc (empty). A musl build's release files and variants say so (linux-x64-musl,
# x64-musl-baseline: PIBOLT_RELEASE_PLATFORM), so that a musl system never gets a glibc build. Bun's --target and the native
# prebuilds stay PIBOLT_PLATFORM: a musl Bun's target is musl unless it is told otherwise.
PIBOLT_LIBC=""
if [ "$PIBOLT_OS" = linux ]; then case "$(ldd --version 2>&1 || true)" in *musl*) PIBOLT_LIBC=musl ;; esac; fi
# shellcheck disable=SC2034 # for the scripts that source this
PIBOLT_RELEASE_PLATFORM="$PIBOLT_PLATFORM${PIBOLT_LIBC:+-$PIBOLT_LIBC}"

# abspath PATH: PATH made absolute with symbolic links resolved, whether or not it exists (GNU realpath -m; macOS has no -m).
abspath() { python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$1"; }

# timeout SECONDS COMMAND...: GNU timeout where there is one; on macOS a stand-in on PATH (an executable, so that `env ... timeout`
# finds it too) with perl's alarm: killed by SIGALRM, status 142 instead of 124.
if ! command -v timeout >/dev/null 2>&1; then
	if [ ! -x "$PIBOLT_WORK/bin/timeout" ]; then
		mkdir -p "$PIBOLT_WORK/bin"
		# shellcheck disable=SC2016 # perl, not shell
		printf '#!/usr/bin/perl\nalarm shift; exec { $ARGV[0] } @ARGV or exit 127;\n' >"$PIBOLT_WORK/bin/timeout"
		chmod +x "$PIBOLT_WORK/bin/timeout"
	fi
	PATH="$PIBOLT_WORK/bin:$PATH"
fi

# runtime_is_older BUN: whether the runtime is another engine than this tree's, which a test of what this tree's engine does is
# skipped for: PIBOLT_RUNTIME_OLDER is set, or the RUNTIME_STAMP beside the runtime is not this tree's (scripts/runtime-stamp.sh).
# CI tests with the latest release's runtime until a release ships the engine of the commit; the release workflow runs them on it.
runtime_is_older() {
	[ -n "${PIBOLT_RUNTIME_OLDER:-}" ] && return 0
	local stamp
	stamp="$(dirname "$1")/RUNTIME_STAMP"
	[ -f "$stamp" ] && [ "$(cat "$stamp")" != "$("$PIBOLT_ROOT/scripts/runtime-stamp.sh" ${PIBOLT_LIBC:+"$PIBOLT_LIBC"})" ]
}

# release_tag VERSION: the release tag of an X.Y.Z version, pi-bolt-vX.Y.Z from 1.5.1 on and bolt-vX.Y.Z before (as the
# installers, npm/install.cjs and packages/coding-agent/src/pi-bolt.ts name them).
release_tag() {
	if [ "$(printf '%s\n1.5.1\n' "$1" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = 1.5.1 ]; then
		printf 'pi-bolt-v%s\n' "$1"
	else
		printf 'bolt-v%s\n' "$1"
	fi
}

# tag_version TAG: the version of a release tag of either name (pi-bolt-v1.5.1: 1.5.1, bolt-v1.5.0: 1.5.0); nothing for any
# other text.
tag_version() {
	printf '%s\n' "$1" | sed -n -E '1s/^(pi-)?bolt-v([0-9]+\.[0-9]+\.[0-9]+)$/\2/p'
}

# sha256 [ARGS]: sha256sum, or shasum -a 256 where there is none (older macOS). Same output.
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

# check_sum DIR FILE: whether DIR/FILE matches its line in DIR/SHA256SUMS. No line is a mismatch: macOS's sha256sum passes when
# it is given nothing to check.
check_sum() {
	local line
	line=$(grep " $2\$" "$1/SHA256SUMS") && [ -n "$line" ] || return 1
	if command -v sha256sum >/dev/null 2>&1; then
		(cd "$1" && printf '%s\n' "$line" | sha256sum -c --quiet - >/dev/null 2>&1)
	else
		(cd "$1" && printf '%s\n' "$line" | shasum -a 256 -c --status - 2>/dev/null)
	fi
}

# verify_signature FILE SIG KEY: dies unless SIG is KEY's signature of FILE.
verify_signature() {
	local openssl candidate
	for candidate in openssl openssl3 /opt/homebrew/opt/openssl@3/bin/openssl /usr/local/opt/openssl@3/bin/openssl; do
		command -v "$candidate" >/dev/null 2>&1 || continue
		case "$("$candidate" version 2>/dev/null)" in "OpenSSL "[3-9]* | "OpenSSL "[1-9][0-9]*) openssl=$candidate; break ;; esac
	done
	if [ -n "${openssl:-}" ]; then
		"$openssl" pkeyutl -verify -pubin -inkey "$3" -rawin -in "$1" -sigfile "$2" >/dev/null 2>&1 || die "the signature of $1 does not verify"
	elif command -v bun >/dev/null 2>&1; then
		bun -e 'const c = require("node:crypto"), f = require("node:fs"); const [file, sig, key] = process.argv.slice(-3);
process.exit(c.verify(null, f.readFileSync(file), f.readFileSync(key, "utf8"), f.readFileSync(sig)) ? 0 : 1);' "$1" "$2" "$3" ||
			die "the signature of $1 does not verify"
	else
		die "OpenSSL 3 or Bun is needed to check the release's signature"
	fi
	log "signature verified"
}

# source_field <component> <field>: a value from sources.json.
source_field() {
	python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]].get(sys.argv[3], ""))' "$PIBOLT_ROOT/sources.json" "$1" "$2"
}

# The Bun runtime with the ahead-of-time engine: an explicit PIBOLT_BUN, else the one build-runtime.sh made.
runtime_bun() {
	local bun="${PIBOLT_BUN:-$PIBOLT_WORK/runtime/bun}"
	[ -x "$bun" ] || die "no Pi-Bolt runtime at $bun: run scripts/build-runtime.sh, or set PIBOLT_BUN"
	printf '%s\n' "$bun"
}

# Pi's coding-agent package in a Pi checkout that has been built, and its version.
pi_agent_dir() {
	local agent
	agent="$(realpath "$1")/packages/coding-agent"
	[ -f "$agent/dist/bun/cli.js" ] || die "$agent/dist/bun/cli.js not found: build Pi first (scripts/prepare-pi.sh)"
	printf '%s\n' "$agent"
}
pi_version() {
	python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$1/package.json"
}

# stage_plugins <agent dir> <manifest>: copies the manifest's folder into the Pi tree and writes the entry point that starts Pi
# with those extensions. Inside the Pi tree, the packages Pi provides to extensions (@earendil-works/pi-*, typebox) resolve to
# Pi's own modules, as they do when Pi loads an extension at run time; a copy of one inside the plugin would be a second Pi
# (duplicate classes and registries), so those are left out. Prints the entry, relative to the agent dir. The caller removes
# "$1/.pibolt-plugins" when done.
stage_plugins() {
	local agent="$1" manifest="$2" stage src
	[ -f "$manifest" ] || die "--plugins: $manifest not found"
	need rsync
	stage="$agent/.pibolt-plugins"
	src="$(dirname "$(realpath "$manifest")")"
	rm -rf "$stage" && mkdir -p "$stage"
	rsync -a --exclude .git --exclude 'node_modules/@earendil-works/pi-*' --exclude 'node_modules/typebox' "$src/" "$stage/src/"
	# (The root tsconfig maps every host package to its src, which is what the executable runs too: the entry below.)
	python3 - "$(dirname "$agent")/../tsconfig.json" "$stage/tsconfig.json" <<-'EOF'
		import json, sys
		paths = json.load(open(sys.argv[1]))["compilerOptions"]["paths"]
		paths = {name: ["../../../" + target[2:] for target in targets] for name, targets in paths.items()}
		# (An extension with a type error is built as Pi loads it: the types are used, not checked.)
		json.dump({"compilerOptions": {"paths": paths, "noCheck": True}}, open(sys.argv[2], "w"), indent="\t")
	EOF
	cat >"$stage/entry.ts" <<-EOT
		// Generated by Pi-Bolt: Pi's Bun entry (packages/coding-agent/src/bun/cli.ts), with extensions compiled in.
		import "../src/bun/sandbox-env-setup.ts";
		// (\`pi-bolt --version\` answered before the rest of Pi, and the plugins, are loaded: as Pi's own entry does.)
		import "../src/bun/version-fast-path.ts";
		import "../src/bun/runtime-setup.ts";
		import { setupCli } from "../src/cli/setup.ts";
		import { main } from "../src/main.ts";

		// Loaded with import(), as pi-bolt-compile.ts's ENTRY explains: imported with this module, the plugins' top-level code
		// would join Pi's in one function, which the compiler refuses past 256 KB of bytecode (#129); required, a plugin with an
		// \`await\` at its top level would stop the bundler (#142). Split (--splitting), the manifest and the modules only it
		// imports are a file of their own. They still run in the order the manifest imports them, at the same point of the start.
		// (Not split, as with --stable: each module is a function of its own, and a plugin that waits at its top level runs after
		// the plugins beside it that do not.)
		const { default: plugins } = await import("./src/$(basename "$manifest")");

		// A named plugin is a built-in extension (\`builtin:<name>\`): it can be turned off (\`-builtin:<name>\` in the \`extensions\`
		// setting, or the config screen), and an extension of the same tools loaded at run time replaces it (replaceable) instead of
		// conflicting. The manifest decides where it says (builtin or replaceable set); an unnamed factory stays an inline extension.
		const extensionFactories = plugins.map((plugin) =>
			typeof plugin === "function" || plugin.builtin !== undefined
				? plugin
				: { ...plugin, builtin: true, replaceable: plugin.replaceable ?? true },
		);

		setupCli();
		main(process.argv.slice(2), { extensionFactories });
	EOT
	printf '%s\n' ./.pibolt-plugins/entry.ts
}

# Pi's entry points: its Bun entry (or $1, a staged plugin entry) and the workers it starts (package.json build:binary).
pi_entries() {
	local agent="$1" entry="${2:-${PIBOLT_ENTRY:-./src/bun/cli.ts}}"
	printf '%s\n' "$entry" ./src/utils/image-resize-worker.ts ./src/core/tools/search-worker.ts
	[ -f "$agent/src/extensions/codemode/worker.ts" ] && printf '%s\n' ./src/extensions/codemode/worker.ts
	return 0
}
