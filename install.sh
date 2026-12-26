#!/bin/sh
# Pi-Bolt installer.
#
#   curl -fsSL https://pi-bolt.opensec.in/install.sh | sh
#
# Downloads a release, verifies its SHA-256 checksum, installs it to ~/.pi-bolt and links `pi-bolt` into ~/.local/bin. Run
# it again to reinstall, update or uninstall. In Termux (Android) it also installs Termux's glibc, which runs Pi-Bolt, and links
# `pi-bolt` into $PREFIX/bin. The executable comes from the npm registry (a CDN, fast in most places) and
# falls back to GitHub; the checksums always come from the GitHub release, so a download from npm is checked against them.
#
# Environment:
#   PIBOLT_VERSION   a release tag such as pi-bolt-v1.5.1, or bolt-v1.5.0 up to 1.5.0 (default: the latest release)
#   PIBOLT_CHANNEL   stable (the latest release; the default) or beta (the newest release, pre-releases included), for this
#                    installation and its updates (`pi-bolt update --channel` changes it)
#   PIBOLT_VARIANT   on Linux x86-64, x64, x64-baseline or x64-jit (default: x64 on CPUs with AVX2, x64-baseline otherwise);
#                    with musl (Alpine), x64-musl, x64-musl-baseline or x64-musl-jit (the same default);
#                    on Linux ARM64 and in Termux, arm64 or arm64-jit (default arm64); on macOS arm64 or arm64-jit (Apple
#                    silicon; default arm64). "jit" selects the JIT build for the current platform.
#   PIBOLT_INSTALL   where to install (default: ~/.pi-bolt)
#   PIBOLT_BIN_DIR   where to link the `pi-bolt` command (default: ~/.local/bin; in Termux $PREFIX/bin)
#   PIBOLT_NO_PATH=1  install without changing the pi-bolt command on PATH
#   PIBOLT_NO_LAUNCHER=1  on Linux, link pi-bolt directly to pi instead of through the .start launcher
#   PIBOLT_YES=1     do not ask: take the default action and do not offer to start Pi-Bolt
#   PIBOLT_LAUNCHER=1  used by the npm package's first run: download only, no menu, link or prompts
#   PIBOLT_CONNECTIONS  connections to download over at once (default: 4; 1 for a single connection)
#   PIBOLT_SOURCE    where to download the executable from: auto (npm, then GitHub; the default), npm or github
#   PIBOLT_NPM_REGISTRY  the npm registry or mirror to use (default: https://registry.npmjs.org)
#   PIBOLT_UNVERIFIED  the SHA-256 of a release's SHA256SUMS (the installer shows it), to install that download without a
#                    check of its signature: where nothing here can check it (no OpenSSL 3, OpenSSH 8.1 or Pi-Bolt installed
#                    before), or for a release from before 0.6.0, which has none. It matches those checksums only, so a value
#                    left in the environment does nothing for another download; the npm package's first run ignores it. The
#                    checksum is still checked, and a signature that does not verify always stops the install.
#   PIBOLT_DOWNLOAD_BASE  a mirror of a release to download everything from (its signatures too); needs PIBOLT_VERSION when
#                    which release is the latest cannot be found out
#   PIBOLT_EXTENSIONS  yes or no: whether to install OpenSec's optional extensions (opensec-pi-subagents, opensec-pi-todo, opensec-pi-fff)
#                    without asking. Without it the installer asks when it can; a run that cannot ask, or PIBOLT_YES=1,
#                    installs none. They are installed at the versions the release pins (its extensions.txt, covered by the
#                    signed checksums), and only if the registry's tarball has the pinned integrity.
#   PIBOLT_PASEO     yes or no: whether to add Pi-Bolt as a Paseo provider, where Paseo is installed (its home folder or the
#                    paseo command). Without it, asks when Paseo is detected and a terminal is available; unattended installs
#                    skip it. Uses ${PASEO_HOME:-$HOME/.paseo}/config.json,
#                    preserves existing providers, and does not reload or restart Paseo. The npm launcher skips this step.

# The public key that releases are signed with (keys/release.pub in the repository; scripts/sign-release.sh), from 0.6.0. A
# release from before has no signature: it is installed only with PIBOLT_UNVERIFIED.
RELEASE_KEY="-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAoLboJqtKaoISPqffk03vHZr+1sRBG3uIRIWeKOew+aY=
-----END PUBLIC KEY-----"

ESC=$(printf '\033')
CR=$(printf '\r')
ETX=$(printf '\003')
REPO="https://github.com/opensec-git/Pi-Bolt"
API="https://api.github.com/repos/opensec-git/Pi-Bolt"
NPM_REGISTRY="${PIBOLT_NPM_REGISTRY:-https://registry.npmjs.org}"

main() {
	set -eu
	if [ "$(uname -s)" = Darwin ]; then PLATFORM=darwin; else PLATFORM=linux; fi
	VERSION="${PIBOLT_VERSION:-latest}"
	INSTALL="${PIBOLT_INSTALL:-$HOME/.pi-bolt}"
	case "$INSTALL" in /*) ;; *) INSTALL="$PWD/$INSTALL" ;; esac
	while [ "$INSTALL" != / ] && [ "${INSTALL%/}" != "$INSTALL" ]; do INSTALL=${INSTALL%/}; done
	TERMUX=""
	if is_termux; then TERMUX=1; fi
	# "-musl" on a musl-based Linux such as Alpine: its builds are named so (pi-bolt-linux-x64-musl). Not in Termux, which runs
	# the glibc builds with Termux's glibc.
	MUSL=""
	if [ "$PLATFORM" = linux ] && [ -z "$TERMUX" ] && is_musl; then MUSL=-musl; fi
	if [ -n "$TERMUX" ]; then BIN_DIR="${PIBOLT_BIN_DIR:-$PREFIX/bin}"; else BIN_DIR="${PIBOLT_BIN_DIR:-$HOME/.local/bin}"; fi
	# (As PATH names it: absolute, so that the line given for the shell's configuration is no folder relative to wherever a
	# command runs, and without a trailing slash, so that the pi-bolt PATH finds there is taken for this one.)
	case "$BIN_DIR" in /*) ;; *) BIN_DIR="$PWD/$BIN_DIR" ;; esac
	while [ "$BIN_DIR" != / ] && [ "${BIN_DIR%/}" != "$BIN_DIR" ]; do BIN_DIR=${BIN_DIR%/}; done
	LAUNCHER="${PIBOLT_LAUNCHER:-0}"
	setup_style
	# (The npm package's first run is not asked for by the user: nothing is installed there without a signature check.)
	[ "$LAUNCHER" != 1 ] || unset PIBOLT_UNVERIFIED
	case "$VERSION" in
	latest) ;;
	pi-bolt-v[0-9]*.[0-9]*.[0-9]* | bolt-v[0-9]*.[0-9]*.[0-9]*)
		case "$(tag_version "$VERSION")" in *[!0-9.]*) fail "PIBOLT_VERSION must be a release tag such as pi-bolt-v1.5.1" ;; esac
		;;
	*) fail "PIBOLT_VERSION must be a release tag such as pi-bolt-v1.5.1" ;;
	esac
	case "${PIBOLT_CHANNEL:-}" in
	"" | stable) ;;
	beta)
		# (The newest release is looked up once, and everything is downloaded from that tag.)
		if [ "$VERSION" = latest ] && [ -z "${PIBOLT_DOWNLOAD_BASE:-}" ]; then
			tag=$(newest_release) && [ -n "$tag" ] || fail "could not find the newest release ($API/releases): try again, or set PIBOLT_VERSION"
			VERSION=$(release_tag "$tag")
		fi
		;;
	*) fail "PIBOLT_CHANNEL must be stable or beta" ;;
	esac

	check_file="$(mktemp)"
	preflight >"$check_file" 2>&1 &
	check_pid=$!
	version_file="$(mktemp)"
	resolve_version >"$version_file" 2>/dev/null &
	version_pid=$!
	logo_animation
	if wait "$check_pid"; then check_status=0; else check_status=$?; fi

	if [ "$LAUNCHER" = 1 ]; then
		printf '%s  Pi-Bolt%s\n%s  First run: getting the native executable%s\n\n' "$bold" "$reset" "$dim" "$reset"
	else
		printf '%s  Pi-Bolt Installer%s\n%s  Pi, compiled ahead of time. Native speed, no JIT.%s\n\n' "$bold" "$reset" "$dim" "$reset"
	fi
	cat "$check_file"
	rm -f "$check_file"
	[ "$check_status" -eq 0 ] || exit "$check_status"
	wait "$version_pid" 2>/dev/null || true
	SHOWN_VERSION=$(cat "$version_file")
	rm -f "$version_file"
	[ -n "$SHOWN_VERSION" ] || SHOWN_VERSION="$VERSION"
	# A mirror's checksums are taken for the release asked for only: without knowing which one that is, an older release (signed
	# all the same) could be served as the latest.
	if [ -n "${PIBOLT_DOWNLOAD_BASE:-}" ]; then
		case "$SHOWN_VERSION" in
		[0-9]*.[0-9]*.[0-9]*) ;;
		*) fail "which release is the latest could not be found out ($REPO/releases/latest), and a mirror (PIBOLT_DOWNLOAD_BASE) is taken for the release asked for only: set PIBOLT_VERSION to the release it serves, such as pi-bolt-v1.5.1" ;;
		esac
	fi

	VARIANT="${PIBOLT_VARIANT:-}"
	if [ "$VARIANT" = jit ]; then
		if [ "$PLATFORM" = darwin ] || is_arm64; then VARIANT=arm64-jit; else VARIANT=x64$MUSL-jit; fi
	elif [ -z "$VARIANT" ]; then
		if [ "$PLATFORM" = darwin ] || is_arm64; then VARIANT=arm64
		elif grep -qw avx2 /proc/cpuinfo 2>/dev/null; then VARIANT=x64$MUSL; else VARIANT=x64$MUSL-baseline; fi
	fi
	case "$PLATFORM-$VARIANT" in
	darwin-arm64 | darwin-arm64-jit) ;;
	darwin-*) fail "PIBOLT_VARIANT must be arm64 or arm64-jit on macOS" ;;
	linux-arm64 | linux-arm64-jit) is_arm64 || fail "PIBOLT_VARIANT must be x64$MUSL, x64$MUSL-baseline or x64$MUSL-jit on x86-64" ;;
	# (A musl build needs musl's loader, a glibc build glibc's: neither runs on the other.)
	linux-x64 | linux-x64-baseline | linux-x64-jit | linux-x64-musl | linux-x64-musl-baseline | linux-x64-musl-jit)
		! is_arm64 || fail "PIBOLT_VARIANT must be arm64 or arm64-jit on ARM64"
		case "$VARIANT" in x64-musl*) [ -n "$MUSL" ] || fail "PIBOLT_VARIANT $VARIANT is for musl systems such as Alpine: this one has glibc (x64, x64-baseline or x64-jit)" ;;
		*) [ -z "$MUSL" ] || fail "PIBOLT_VARIANT must be x64-musl, x64-musl-baseline or x64-musl-jit on a musl system such as this one" ;;
		esac ;;
	*) if is_arm64; then fail "PIBOLT_VARIANT must be arm64 or arm64-jit on ARM64"; else fail "PIBOLT_VARIANT must be x64$MUSL, x64$MUSL-baseline or x64$MUSL-jit"; fi ;;
	esac
	[ -z "$TERMUX" ] || setup_termux
	case "${PIBOLT_SOURCE:-auto}" in
	auto | npm | github) ;;
	*) fail "PIBOLT_SOURCE must be auto, npm or github" ;;
	esac
	NAME="pi-bolt-$PLATFORM-$VARIANT"
	build_entry="$NAME/$(command_of_build)"
	build_command="$INSTALL/$build_entry"
	installed_command="$BIN_DIR/pi-bolt"
	if [ "${PIBOLT_NO_PATH:-0}" = 1 ]; then
		case "$VARIANT" in *-jit) installed_command="$INSTALL/pi-bolt-jit" ;; *) installed_command="$build_command" ;; esac
	fi
	# (A release asked for by either name is downloaded from its tag: pi-bolt-vX.Y.Z from 1.5.1 on, bolt-vX.Y.Z before.)
	if [ "$VERSION" = latest ]; then BASE="$REPO/releases/latest/download"; else BASE="$REPO/releases/download/$(release_tag "$(tag_version "$VERSION")")"; fi
	BASE="${PIBOLT_DOWNLOAD_BASE:-$BASE}"

	if [ "$LAUNCHER" = 1 ]; then
		install_release
		return 0
	fi

	EXISTING=""
	if [ -x "$INSTALL/$NAME/pi" ]; then EXISTING="$INSTALL/$NAME"; fi
	COMPILED_BEFORE=""
	if [ -n "$EXISTING" ] && has_compiled_extensions "$EXISTING"; then COMPILED_BEFORE=1; fi
	choose_action
	case "$ACTION" in
	none) exit 0 ;;
	uninstall)
		uninstall
		printf '\nPi-Bolt was uninstalled.\n'
		exit 0
		;;
	esac

	install_release
	# PATH must keep working if compile or rollback swaps in a package without pi-start.
	# (Not in Termux: pi-start is a static glibc program, and Android refuses a system call glibc makes as it starts.)
	if [ "${PIBOLT_NO_LAUNCHER:-0}" != 1 ] && { [ "$PLATFORM-$VARIANT" = linux-x64 ] || [ "$PLATFORM-$VARIANT" = linux-arm64 ]; } && [ -z "$TERMUX" ] && { [ -x "$INSTALL/$NAME/pi-start" ] || [ -f "$INSTALL/$NAME.start" ]; }; then
		write_linux_start_command
		build_command="$INSTALL/$NAME.start"
		if [ "${PIBOLT_NO_PATH:-0}" = 1 ]; then installed_command="$build_command"; fi
	fi
	# The channel this installation's updates take (Pi-Bolt reads <install>/channel; stable, the default, is no file).
	case "${PIBOLT_CHANNEL:-}" in
	beta) printf 'beta\n' >"$INSTALL/channel" ;;
	stable) rm -f "$INSTALL/channel" ;;
	esac
	# (A file or folder there that is no link is not from this installer, which only makes links: it stays.)
	command_kept=""
	if [ "${PIBOLT_NO_PATH:-0}" != 1 ]; then
		mkdir -p "$BIN_DIR"
		if [ -e "$BIN_DIR/pi-bolt" ] && [ ! -L "$BIN_DIR/pi-bolt" ]; then
			command_kept=1
			installed_command="$build_command"
		else
			ln -sfn "$build_command" "$BIN_DIR/pi-bolt"
		fi
	fi
	if [ "$installed_command" = "$INSTALL/pi-bolt-jit" ] && [ "$(readlink "$installed_command" 2>/dev/null || true)" != "$build_entry" ]; then
		if [ -e "$installed_command" ] || [ -L "$installed_command" ]; then
			printf '%s already exists. Use the JIT executable directly.\n' "$installed_command" >&2
			installed_command="$build_command"
		else
			ln -s "$build_entry" "$installed_command"
		fi
	fi
	# Pi-Bolt keeps the packages only it runs (OpenSec's extensions) out of Pi's list, which it does as it starts: once now, so
	# that Pi, if it is started before Pi-Bolt, does not find them (an earlier installer put them there).
	(cd "$INSTALL" && "$INSTALL/$NAME/pi" list >/dev/null 2>&1) || true
	# A remote control service that runs (an earlier version's) is restarted, so it runs this version; nothing when none runs.
	active_link=$(readlink "$BIN_DIR/pi-bolt" 2>/dev/null || true)
	if [ "${PIBOLT_NO_PATH:-0}" != 1 ] || [ "$active_link" = "$build_command" ] || [ "$active_link" = "$INSTALL/$build_entry" ]; then
		(cd "$INSTALL" && "$INSTALL/$NAME/pi" service restart >/dev/null 2>&1) || true
	fi
	if [ "$ACTION" = reinstall ] && [ -n "${installed:-}" ] && [ "${installed:-}" != "$SHOWN_VERSION" ]; then word=updated
	elif [ "$ACTION" = reinstall ]; then word=reinstalled
	else word=installed; fi
	# "Pi-Bolt 1.5.0, Pi 1.10.0, darwin-arm64, JIT off" -> "Pi 1.10.0, darwin-arm64, JIT off" (a release before 1.5.0 prints the
	# Pi version first: "1.10.0 (Pi-Bolt 1.4.9, darwin-arm64, JIT off)").
	about=$("$INSTALL/$NAME/pi" --version 2>/dev/null || true)
	case "$about" in
	"Pi-Bolt "*", Pi "*) about=${about#*, } ;;
	*) about="Pi $about" ;;
	esac
	printf '\nPi-Bolt %s was %s successfully %s(%s)%s.\n' "$SHOWN_VERSION" "$word" "$dim" "$about" "$reset"
	if [ -n "$command_kept" ]; then
		printf '%s already exists and is not a link to Pi-Bolt: it was left as it is. For a pi-bolt command, move it away and run this again, or set PIBOLT_BIN_DIR to another folder.\n' "$BIN_DIR/pi-bolt" >&2
	fi
	compiled_extensions_note "$COMPILED_BEFORE"
	offer_extensions
	offer_paseo
	if [ "${PIBOLT_NO_PATH:-0}" = 1 ] || [ -n "$command_kept" ]; then
		printf '\nRun it with: %s%s%s\n' "$bold" "$(tilde "$installed_command")" "$reset"
	elif [ "$(command -v pi-bolt 2>/dev/null || true)" = "$BIN_DIR/pi-bolt" ]; then
		printf '\nRun it with: %spi-bolt%s\n' "$bold" "$reset"
	else
		path_hint
	fi
	offer_start
}

# has_compiled_extensions DIR: whether the build in DIR has extensions `pi-bolt compile` compiled in (its pi-bolt.txt names them).
has_compiled_extensions() {
	grep -q '^Extensions compiled in' "$1/pi-bolt.txt" 2>/dev/null
}

# compiled_extensions_note COMPILED_BEFORE: after an install that replaced a build with extensions compiled in (COMPILED_BEFORE
# is 1), says they load from their files now: this build, the release's, has none, and an install compiles nothing. Not when
# compile.json is gone: `pi-bolt compile --off` sets it aside while it installs the release again, to have none.
compiled_extensions_note() {
	if [ "$1" = 1 ] && [ -f "$INSTALL/compile.json" ]; then
		printf 'Extensions were compiled into the build this replaced: they load from their files now; run %spi-bolt compile%s to compile them into this one.\n' "$bold" "$reset"
	fi
}

# --- Look -------------------------------------------------------------------------------------------------------------

setup_style() {
	reset="" dim="" bold="" cyan="" green="" red=""
	amber="" amber2="" blue="" blue2="" white=""
	FULL="#" EMPTY="-" FRAMES=4 CHECK="ok" EIGHTHS=0
	if [ -t 1 ] && [ "${TERM:-}" != dumb ]; then
		reset="${ESC}[0m" dim="${ESC}[2m" bold="${ESC}[1m" cyan="${ESC}[36m" green="${ESC}[32m" red="${ESC}[31m"
		amber="${ESC}[38;2;247;192;74m" amber2="${ESC}[38;2;233;164;44m"
		blue="${ESC}[38;2;76;150;234m" blue2="${ESC}[38;2;42;120;214m" white="${ESC}[38;2;255;255;255m"
		if unicode_terminal; then FULL="█" EMPTY="░" FRAMES=10 CHECK="✓" EIGHTHS=1; fi
	fi
}

unicode_terminal() {
	case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
	*UTF-8* | *utf-8* | *UTF8* | *utf8*) return 0 ;;
	esac
	case "${TERM_PROGRAM:-}" in
	Apple_Terminal | iTerm.app | vscode | WezTerm | ghostty) return 0 ;;
	esac
	return 1
}

# The bolt, on a grid of 8 x 9 cells (each cell two characters wide). Amber is the upper stroke and the left half of the
# step, blue the right half and the lower stroke; the last cell of each row is a shade darker, like the logo's facets.
UPPER="0,6 0,7 1,5 1,6 2,4 2,5 3,3 3,4 4,2 4,3 4,4"
LOWER="4,5 4,6 4,7 5,5 5,6 6,4 6,5 7,3 7,4 8,3"
UPPER_DARK="0,7 1,6 2,5 3,4"
LOWER_DARK="4,7 5,6 6,5 7,4"

has_cell() { # has_cell Y X "cells" [DY]: is (Y - DY, X) one of the cells
	want="$(($1 - ${4:-0})),$2"
	for c in $3; do [ "$c" = "$want" ] && return 0; done
	return 1
}

# draw_bolt UPPER_DY LOWER_DY MODE: MODE is color, white or none (nothing of that piece).
draw_bolt() {
	frame=""
	y=0
	while [ "$y" -le 8 ]; do
		frame="$frame  "
		x=1
		while [ "$x" -le 8 ]; do
			cell="  "
			if [ "$1" != off ] && has_cell "$y" "$x" "$UPPER" "$1"; then
				if [ "$3" = white ]; then cell="${white}██"
				elif has_cell "$y" "$x" "$UPPER_DARK" "$1"; then cell="${amber2}██"
				else cell="${amber}██"; fi
			elif [ "$2" != off ] && has_cell "$y" "$x" "$LOWER" "$2"; then
				if [ "$3" = white ]; then cell="${white}██"
				elif has_cell "$y" "$x" "$LOWER_DARK" "$2"; then cell="${blue2}██"
				else cell="${blue}██"; fi
			fi
			frame="$frame$cell$reset"
			x=$((x + 1))
		done
		frame="$frame
"
		y=$((y + 1))
	done
	printf '%s' "$frame"
}

logo_animation() {
	if [ ! -t 1 ] || [ "${TERM:-}" = dumb ]; then
		printf '\n'
		draw_bolt 0 0 color | sed 's/██/##/g'
		printf '\n'
		return
	fi
	printf '%s[?25l\n' "$ESC"
	trap 'printf "%s%s[?25h\n" "$reset" "$ESC"; exit 130' INT TERM
	up="${ESC}[9A"
	first=1
	show() { if [ "$first" = 1 ]; then first=0; else printf '%s' "$up"; fi; draw_bolt "$@"; sleep "$SPEED"; }
	SPEED=0.06
	for dy in -6 -4 -2 -1 0; do show "$dy" off color; done
	for dy in 6 4 2 1 0; do show 0 "$dy" color; done
	SPEED=0.07
	show 0 0 white
	show 0 0 color
	show 0 0 white
	SPEED=0.35
	show 0 0 color
	printf '%s[?25h\n' "$ESC"
	trap - INT TERM
}

spinner() {
	if [ "$FRAMES" -eq 10 ]; then
		case $(($1 % 10)) in
		0) printf '⠋' ;; 1) printf '⠙' ;; 2) printf '⠹' ;; 3) printf '⠸' ;; 4) printf '⠼' ;;
		5) printf '⠴' ;; 6) printf '⠦' ;; 7) printf '⠧' ;; 8) printf '⠇' ;; *) printf '⠏' ;;
		esac
	else
		case $(($1 % 4)) in 0) printf '-' ;; 1) printf '%s' "\\" ;; 2) printf '|' ;; *) printf '/' ;; esac
	fi
}

# draw_progress STEP FRACTION LABEL: FRACTION is 0-10000 (hundredths of a percent), or -1 when the total is not known (a
# moving comet instead). The bar fills in eighths of a cell, so that it moves however slow the download is.
BAR_WIDTH=28
draw_progress() {
	bar=""
	i=0
	if [ "$2" -ge 0 ]; then
		eighths=$(($2 * BAR_WIDTH * 8 / 10000))
		while [ "$i" -lt "$BAR_WIDTH" ]; do
			if [ "$i" -lt $((BAR_WIDTH / 2)) ]; then color=$amber; else color=$blue; fi
			left=$((eighths - i * 8))
			if [ "$left" -ge 8 ]; then
				bar="$bar$color$FULL"
			elif [ "$left" -gt 0 ] && [ "$EIGHTHS" = 1 ]; then
				bar="$bar$color$(eighth "$left")"
			else
				bar="$bar$dim$EMPTY"
			fi
			bar="$bar$reset"
			i=$((i + 1))
		done
	else
		head=$(($1 % (BAR_WIDTH + 6)))
		while [ "$i" -lt "$BAR_WIDTH" ]; do
			age=$((head - i))
			if [ "$age" -ge 0 ] && [ "$age" -lt 2 ]; then bar="$bar$white$FULL"
			elif [ "$age" -ge 2 ] && [ "$age" -lt 4 ]; then bar="$bar$amber$FULL"
			elif [ "$age" -ge 4 ] && [ "$age" -lt 6 ]; then bar="$bar$blue$FULL"
			else bar="$bar$dim$EMPTY"; fi
			bar="$bar$reset"
			i=$((i + 1))
		done
	fi
	printf '\r%s[K  %s%s%s %s %sInstalling Pi-Bolt%s %s' "$ESC" "$amber" "$(spinner "$1")" "$reset" "$bar" "$bold" "$reset" "$3"
}

# A cell filled N eighths from the left.
eighth() {
	case $1 in 1) printf '▏' ;; 2) printf '▎' ;; 3) printf '▍' ;; 4) printf '▌' ;; 5) printf '▋' ;; 6) printf '▊' ;; *) printf '▉' ;; esac
}

finish_progress() { printf '\r%s[K' "$ESC"; [ -t 1 ] && printf '%s[?25h' "$ESC"; return 0; }

# shellcheck disable=SC2088 # a literal ~ for display
tilde() { case "$1" in "$HOME"/*) printf '~/%s' "${1#"$HOME"/}" ;; *) printf '%s' "$1" ;; esac; }

# A release tag's version: pi-bolt-v1.5.1 -> 1.5.1, bolt-v1.5.0 -> 1.5.0.
tag_version() {
	set -- "${1#pi-}"
	printf '%s' "${1#bolt-v}"
}

# A version's release tag: pi-bolt-vX.Y.Z from 1.5.1 on, bolt-vX.Y.Z before.
release_tag() {
	if [ "$(printf '%s\n1.5.1\n' "$1" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = 1.5.1 ]; then
		printf 'pi-bolt-v%s' "$1"
	else
		printf 'bolt-v%s' "$1"
	fi
}

# The release tag the latest download points to, as a version: pi-bolt-v1.5.1 -> 1.5.1.
resolve_version() {
	if [ "$VERSION" != latest ]; then tag_version "$VERSION"; return; fi
	command -v curl >/dev/null 2>&1 || return 0
	net_curl -fsSIL -o /dev/null -w '%{url_effective}' "$REPO/releases/latest" |
		sed -n -e 's#.*/tag/pi-bolt-v##p' -e 's#.*/tag/bolt-v##p'
}

# The newest release, pre-releases included (the beta channel), as a version: the highest pi-bolt-vX.Y.Z or bolt-vX.Y.Z tag
# GitHub lists (it lists no drafts to anyone without write access).
newest_release() {
	net_curl -fsSL -H 'Accept: application/vnd.github+json' "$API/releases?per_page=30" |
		sed -n -e 's/^ *"tag_name": *"pi-bolt-v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' \
			-e 's/^ *"tag_name": *"bolt-v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' |
		sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1
}

mb() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1048576 }'; }

# --- Steps ------------------------------------------------------------------------------------------------------------

fail() {
	finish_progress
	printf '%serror:%s %s\n' "$red" "$reset" "$*" >&2
	exit 1
}

preflight() {
	status=0
	case "$(uname -s)" in
	Linux) preflight_linux ;;
	Darwin) preflight_macos ;;
	*) printf 'error: Pi-Bolt runs on Linux (x86-64, ARM64), Android (Termux) and macOS (Apple silicon) only (this is %s).\n' "$(uname -s)"; status=1 ;;
	esac
	command -v tar >/dev/null 2>&1 || { printf 'error: tar is required.\n'; status=1; }
	if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
		printf 'error: sha256sum or shasum is required.\n'
		status=1
	fi
	if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
		printf 'error: curl or wget is required.\n'
		status=1
	fi
	[ "$status" -eq 0 ] || printf '\n'
	return "$status"
}

preflight_macos() {
	# An ARM64 Mac, also from a shell that runs under Rosetta (the executable runs natively all the same).
	if [ "$(uname -m)" != arm64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" != 1 ]; then
		printf 'error: Pi-Bolt runs on Macs with Apple silicon (M1 or later) only; this Mac has an Intel CPU.\n'
		status=1
	fi
	macos=$(sw_vers -productVersion 2>/dev/null || echo 0)
	if [ "${macos%%.*}" -lt 13 ] 2>/dev/null; then
		printf 'error: Pi-Bolt needs macOS 13 (Ventura) or later (this Mac has %s).\n' "$macos"
		status=1
	fi
}

preflight_linux() {
	case "$(uname -m)" in
	x86_64 | aarch64 | arm64) ;;
	*) printf 'error: Pi-Bolt runs on x86-64 and ARM64 only (this is %s).\n' "$(uname -m)"; status=1 ;;
	esac
	# (Termux: Android's libc is not glibc. setup_termux() installs Termux's glibc, which runs Pi-Bolt.)
	if [ -n "$TERMUX" ]; then
		is_arm64 || { printf 'error: in Termux, Pi-Bolt runs on 64-bit ARM only (this is %s).\n' "$(uname -m)"; status=1; }
		command -v pkg >/dev/null 2>&1 || [ -e "$PREFIX/glibc/lib/ld-linux-aarch64.so.1" ] ||
			{ printf "error: Termux's glibc is needed, and there is no pkg to install it with.\n"; status=1; }
		return 0
	fi
	if [ -n "$MUSL" ]; then
		# The musl builds are for x86-64, and link libstdc++ and libgcc (apk add libstdc++, which brings libgcc).
		if is_arm64; then printf 'error: on musl-based systems such as Alpine, Pi-Bolt runs on x86-64 only (this is %s).\n' "$(uname -m)"; status=1; fi
		if [ ! -e /usr/lib/libstdc++.so.6 ] && [ ! -e /lib/libstdc++.so.6 ]; then
			printf 'error: Pi-Bolt needs libstdc++ (on Alpine: apk add libstdc++).\n'
			status=1
		fi
	fi
	glibc=$(ldd --version 2>/dev/null | sed -n '1s/.* \([0-9][0-9]*\)\.\([0-9][0-9]*\)$/\1 \2/p')
	if [ -n "$glibc" ] && [ "$(echo "$glibc" | awk '{ print ($1 < 2 || ($1 == 2 && $2 < 17)) }')" = 1 ]; then
		printf 'error: Pi-Bolt needs glibc 2.17 or later (this system has %s).\n' "$(echo "$glibc" | tr ' ' .)"
		status=1
	fi
	# Every x86-64 build needs SSE4.2 (the runtime itself does): without it the executable stops with "Illegal instruction".
	if [ -r /proc/cpuinfo ] && grep -q '^flags' /proc/cpuinfo && ! grep -qw sse4_2 /proc/cpuinfo; then
		printf 'error: Pi-Bolt needs a CPU with SSE4.2: Intel Nehalem (2008) or later, AMD Bulldozer (2011) or later.\n'
		status=1
	fi
}

# check_sum FILE: whether FILE (in the current folder) matches its line in SHA256SUMS. (shasum where there is no sha256sum: macOS
# before 15.)
# A file that SHA256SUMS has no line for does not match (macOS's sha256sum passes when it is given nothing to check).
check_sum() {
	line=$(grep " $1\$" SHA256SUMS) && [ -n "$line" ] || return 1
	if command -v sha256sum >/dev/null 2>&1; then
		# (Not --quiet: BusyBox's sha256sum (Alpine) has no such option. The status is all that counts.)
		printf '%s\n' "$line" | sha256sum -c - >/dev/null 2>&1
	else
		printf '%s\n' "$line" | shasum -a 256 -c --status - 2>/dev/null
	fi
}

# curl that gives up on a connection after a few seconds: one of the addresses a name has can stop answering (seen with
# GitHub's release servers), and curl then waits for the system's timeout, 75 s on macOS, before trying the next. With a
# timeout, it tries the next address after half of it. And on a transfer that receives nothing for STALL_SECONDS: curl
# otherwise waits for as long as the server keeps the connection open, and `pi-bolt update` (a background update too, which
# holds its lock meanwhile) with it. (--retry tries such a transfer again.)
STALL_SECONDS=30
net_curl() { curl --connect-timeout 8 --speed-limit 1 --speed-time "$STALL_SECONDS" "$@"; }

fetch() { # fetch FILE URL
	if command -v curl >/dev/null 2>&1; then net_curl -fsSL --retry 2 -o "$1" "$2"; else wget -q -T "$STALL_SECONDS" -O "$1" "$2"; fi
}

# probe URL: prints "FINAL SIZE RANGES": where the download ends up after redirects ("-" if not known), its size in bytes (0 if
# not known), and 1 if that server sends parts of it (Range requests).
probe() {
	if command -v curl >/dev/null 2>&1; then
		net_curl -fsSIL -w 'url %{url_effective}\n' "$1" 2>/dev/null | tr -d '\r' | awk '
			/^HTTP\// { n = 0; r = 0 }
			tolower($1) == "content-length:" { n = $2 }
			tolower($1) == "accept-ranges:" { r = (tolower($2) == "bytes") }
			$1 == "url" { u = $2 }
			END { print (u == "" ? "-" : u), n + 0, r + 0 }'
	else
		wget -q -T "$STALL_SECONDS" --spider -S "$1" 2>&1 | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print "-", n + 0, 0 }'
	fi
}

# npm_probe URL: like probe, for a file on the npm registry, which sends no size for a HEAD request: asks for its first byte
# and reads the size from the reply. Fails if the registry does not have it.
npm_probe() {
	command -v curl >/dev/null 2>&1 || return 1
	net_curl -fsSL -r 0-0 -D - -o /dev/null -w 'url %{url_effective}\n' "$1" 2>/dev/null | tr -d '\r' | awk '
		tolower($1) == "content-range:" { split($3, a, "/"); n = a[2] }
		$1 == "url" { u = $2 }
		END { if (u == "" || n + 0 == 0) exit 1; print u, n + 0, 1 }'
}

# What to download, worked out in the background while the bar moves: the checksums, then the smaller .tar.xz if the release
# has one and it can be unpacked here (xz_unpacker; otherwise .tar.gz), where from and how big it is. The .tar.xz is also published on npm, as the
# package pi-bolt-PLATFORM-VARIANT (pi-bolt-linux-x64, pi-bolt-darwin-arm64, ...) of the same version: that is tried first. Writes "SOURCE EXT FINAL SIZE RANGES" to $TMP/plan.
plan_download() {
	if ! fetch "$TMP/SHA256SUMS" "$BASE/SHA256SUMS" 2>/dev/null; then
		echo fail >"$TMP/plan"
		return
	fi
	ext=tar.gz
	if xz_unpacker >/dev/null && grep -q " $NAME.tar.xz\$" "$TMP/SHA256SUMS"; then ext=tar.xz; fi
	where=""
	if [ "$ext" = tar.xz ] && [ "${PIBOLT_SOURCE:-auto}" != github ] && [ -z "${PIBOLT_DOWNLOAD_BASE:-}" ]; then
		case "$SHOWN_VERSION" in
		[0-9]*.[0-9]*.[0-9]*) where=$(npm_probe "$(npm_url)") && where="npm $where" || where="" ;;
		esac
	fi
	if [ -z "$where" ] && [ "${PIBOLT_SOURCE:-auto}" = npm ]; then
		# (npm has the .tar.xz only: where nothing unpacks it, that is why, not npm.)
		if [ "$ext" = tar.gz ] && grep -q " $NAME.tar.xz\$" "$TMP/SHA256SUMS"; then echo fail-npm-xz >"$TMP/plan"; else echo fail-npm >"$TMP/plan"; fi
		return
	fi
	[ -n "$where" ] || where="github $(probe "$BASE/$NAME.$ext")"
	printf '%s\n' "${where%% *} $ext ${where#* }" >"$TMP/plan.part" && mv "$TMP/plan.part" "$TMP/plan"
}

# What unpacks a .tar.xz here: "xz" (XZ Utils' xz), or "tar" (a tar that reads it itself: bsdtar with liblzma, macOS's tar);
# false if nothing does. Not another xz: BusyBox's cannot decode the x86 filter of the x86-64 archives, and has no -T.
xz_unpacker() {
	if xz --version 2>/dev/null | grep -q 'XZ Utils'; then printf xz
	elif tar --version 2>/dev/null | grep -q liblzma; then printf tar
	else return 1; fi
}

# extract FILE: unpacks FILE (in $TMP) with the bar moving, what xz and tar say in $TMP/unpack.log (in English, for
# write_failed; not on the terminal, where it would break the bar). False, with nothing of it left, unless it unpacked and holds
# the build's executable. tar is started with & itself, so that $PIDS is tar and the installer's traps stop it (a function started
# with & is a shell of its own, which a kill does not pass on to what it runs); xz, before it in the pipeline, then ends at its
# next write. A pipeline's status is tar's only, and tar can end well on what xz wrote before it failed: xz's failure is a file,
# written before tar can end (the pipe stays open until the shell that runs xz has written it).
extract() {
	rm -f "$TMP/unxz.failed"
	: >"$TMP/unpack.log"
	case "$1:$(xz_unpacker || true)" in
	*.tar.xz:xz)
		# (-T0 decodes the blocks of a release's archive in parallel: XZ Utils from 5.4; earlier ones take it and use one thread.)
		{ LC_ALL=C xz -T0 -dc "$TMP/$1" 2>>"$TMP/unpack.log" || : >"$TMP/unxz.failed"; } |
			LC_ALL=C tar -C "$TMP" -xf - 2>>"$TMP/unpack.log" &
		PIDS=$!
		;;
	*.tar.xz:*)
		LC_ALL=C tar -C "$TMP" -xf "$TMP/$1" 2>>"$TMP/unpack.log" &
		PIDS=$!
		;;
	*)
		LC_ALL=C tar -C "$TMP" -xzf "$TMP/$1" 2>>"$TMP/unpack.log" &
		PIDS=$!
		;;
	esac
	draw_progress "$step" 10000 "${dim}extracting$reset"
	while [ -t 1 ] && running; do
		step=$((step + 1))
		draw_progress "$step" 10000 "${dim}extracting$reset"
		sleep 0.08
	done
	all_succeeded && [ ! -e "$TMP/unxz.failed" ] && [ -f "$TMP/$NAME/pi" ] && return 0
	rm -rf "${TMP:?}/$NAME"
	return 1
}

# What xz and tar say when a write fails (a full disk, a quota, a read-only or failing disk), not a read of the archive.
WRITE_ERRORS='no space left on device|quota exceeded|read-only file system|input/output error'

# Whether the last unpack failed writing: another archive would fail the same way.
write_failed() { grep -qiE "$WRITE_ERRORS" "$TMP/unpack.log"; }

# Why the last unpack failed, as ": <line>" (nothing if it said nothing), for an error message: its first failed write, else its
# last line. (bsdtar, macOS's tar, ends with "Error exit delayed from previous errors", which says nothing of why.)
unpack_error() {
	line=$(grep -iE "$WRITE_ERRORS" "$TMP/unpack.log" 2>/dev/null | head -n 1) || line=""
	[ -n "$line" ] || line=$(tail -n 1 "$TMP/unpack.log" 2>/dev/null) || line=""
	[ -z "$line" ] || printf ': %s' "$line"
}

# The npm package that holds this release's .tar.xz.
npm_url() { printf '%s/%s/-/%s-%s.tgz' "$NPM_REGISTRY" "$NAME" "$NAME" "$SHOWN_VERSION"; }

# start_download URL FINAL SIZE RANGES: starts fetching into $TMP/part.N in the background, the process IDs in $PIDS. A big file
# from a server that sends parts comes in PIBOLT_CONNECTIONS parts at once (default 4): over a long distance, one connection
# is limited by the round trip and several are faster. (curl itself in the background, with net_curl's timeout, not the
# function: a kill of the shell a function runs in does not reach curl.)
start_download() {
	PIDS=""
	rm -f "$TMP"/part.*
	connections=${PIBOLT_CONNECTIONS:-4}
	if command -v curl >/dev/null 2>&1 && [ "$4" = 1 ] && [ "$2" != - ] && [ "$3" -ge 16777216 ] && [ "$connections" -gt 1 ]; then
		chunk=$((($3 + connections - 1) / connections))
		n=0
		while [ "$n" -lt "$connections" ]; do
			from=$((n * chunk))
			to=$((from + chunk - 1))
			[ "$to" -lt "$3" ] || to=$(($3 - 1))
			curl --connect-timeout 8 --speed-limit 1 --speed-time "$STALL_SECONDS" -fsS --retry 2 -r "$from-$to" -o "$TMP/part.$n" "$2" 2>>"$TMP/fetch.log" &
			PIDS="$PIDS $!"
			n=$((n + 1))
		done
	elif command -v curl >/dev/null 2>&1; then
		curl --connect-timeout 8 --speed-limit 1 --speed-time "$STALL_SECONDS" -fsSL --retry 2 -o "$TMP/part.0" "$1" 2>>"$TMP/fetch.log" &
		PIDS=$!
	else
		wget -q -T "$STALL_SECONDS" -O "$TMP/part.0" "$1" 2>>"$TMP/fetch.log" &
		PIDS=$!
	fi
}

running() {
	for pid in $PIDS; do kill -0 "$pid" 2>/dev/null && return 0; done
	return 1
}

# Stops what runs in the background (the processes in $PIDS, the signature's download, the plan) and waits for every process
# the installer started, so that nothing writes into the download folder as it is removed (xz before tar in a pipeline ends at
# its next write once tar is stopped).
stop_background() {
	kill $PIDS $SIG_PID ${plan_pid:-} 2>/dev/null || true
	wait 2>/dev/null || true
}

all_succeeded() { # true if every process in $PIDS succeeded
	ok=0
	for pid in $PIDS; do wait "$pid" || ok=1; done
	return "$ok"
}

# shellcheck disable=SC2012 # the installer's own file names
received() { ls -ln "$TMP"/part.* 2>/dev/null | awk '{ n += $5 } END { print n + 0 }'; }

# Hundredths of a second since boot (Linux), or since the epoch (elsewhere: what counts is the difference).
centiseconds() {
	awk '{ printf "%d", $1 * 100 }' /proc/uptime 2>/dev/null || perl -MTime::HiRes=time -e 'printf "%d", time * 100' 2>/dev/null || echo 0
}

# rate_and_eta GOT TOTAL CENTISECONDS: "3.2 MB/s, 12s left", from the average so far.
rate_and_eta() {
	[ "$3" -ge 50 ] && [ "$1" -gt 0 ] || return 0
	awk -v got="$1" -v total="$2" -v t="$3" 'BEGIN {
		rate = got / (t / 100)
		printf "  %.1f MB/s", rate / 1048576
		if (total > got) {
			left = int((total - got) / rate + 0.5)
			if (left >= 60) printf ", %dm %02ds left", left / 60, left % 60; else printf ", %ds left", left
		}
	}'
}

# The checksums are signed by Pi-Bolt's release key, from 0.6.0 on. For those releases the signature is required: one that
# cannot be downloaded, or that does not verify, stops the install, whatever the download base. It is checked with OpenSSL 3
# (LibreSSL, macOS's own openssl, cannot check Ed25519), or else with ssh-keygen against SHA256SUMS.sshsig, the same key's
# signature in OpenSSH's format (published for releases after 0.9.9; macOS has OpenSSH), or else with the Pi-Bolt installed
# here before. Where none of them can, or for a release from before 0.6.0 (which has no signature), nothing is installed
# unless PIBOLT_UNVERIFIED is the SHA-256 of these checksums (unverified_allowed): the checksums come from the same place as
# the files, so they alone do not show that a release is Pi-Bolt's. Both signatures are fetched in the background while the
# release downloads.
fetch_signature() {
	if fetch "$TMP/SHA256SUMS.sig.part" "$BASE/SHA256SUMS.sig" 2>/dev/null; then mv "$TMP/SHA256SUMS.sig.part" "$TMP/SHA256SUMS.sig"; fi
	if fetch "$TMP/SHA256SUMS.sshsig.part" "$BASE/SHA256SUMS.sshsig" 2>/dev/null; then mv "$TMP/SHA256SUMS.sshsig.part" "$TMP/SHA256SUMS.sshsig"; fi
	return 0
}

# The release key in OpenSSH's form, for SHA256SUMS.sshsig (node scripts/lib/sshsig.mjs pubkey keys/release.pub).
RELEASE_SSH_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKC26CarSmqCEj6n35NN7x2a/tbEQRt7iESFnijnsPmm"

# Whether ssh-keygen can verify signatures (-Y, OpenSSH 8.1 and later).
ssh_keygen_verifies() {
	command -v ssh-keygen >/dev/null 2>&1 || return 1
	case "$(ssh-keygen -Y find-principals 2>&1)" in *"illegal option"* | *"unknown option"* | *"invalid option"*) return 1 ;; esac
}

# Whether this release is from after signing began; one whose version is not known counts as one.
signed_release() {
	case "$SHOWN_VERSION" in
	0.[0-5].*) return 1 ;;
	*) return 0 ;;
	esac
}

# An OpenSSL 3 or later: openssl on PATH, openssl3 on PATH (beside an older openssl: AlmaLinux and RHEL 8's openssl3 package),
# or Homebrew's. (Not named openssl3 itself: a function of that name would be found before the command.)
find_openssl3() {
	for candidate in openssl openssl3 /opt/homebrew/opt/openssl@3/bin/openssl /usr/local/opt/openssl@3/bin/openssl; do
		command -v "$candidate" >/dev/null 2>&1 || continue
		case "$("$candidate" version 2>/dev/null)" in
		"OpenSSL "[3-9]* | "OpenSSL "[1-9][0-9]*)
			printf '%s' "$candidate"
			return 0
			;;
		esac
	done
	return 1
}

# The SHA-256 of FILE, in lower case.
sha256_of() {
	if command -v sha256sum >/dev/null 2>&1; then sha256sum <"$1"; else shasum -a 256 <"$1"; fi | cut -c1-64 | tr 'A-F' 'a-f'
}

# A Pi-Bolt executable installed here before, which checks the signature with its own crypto (BUN_BE_BUN=1 runs a script):
# a build in its own folder (not one kept for a rollback, nor one left by an update that stopped).
installed_pibolt() {
	for candidate in "$INSTALL/$NAME/pi-bin" "$INSTALL/$NAME/pi" "$INSTALL"/pi-bolt-"$PLATFORM"-*/pi-bin "$INSTALL"/pi-bolt-"$PLATFORM"-*/pi; do
		case "${candidate#"$INSTALL"/}" in *.*/*) continue ;; esac
		if [ -f "$candidate" ] && [ -x "$candidate" ]; then
			printf '%s' "$candidate"
			return 0
		fi
	done
	return 1
}
# (It says what it checked: the SHA-256 of the checksums whose signature verified. An exit status alone is not taken for a
# check: a program that does not run the script, or runs it otherwise, can end with 0 too.)
VERIFY_SCRIPT='const c = require("node:crypto"), f = require("node:fs");
let ok, sums;
try { sums = f.readFileSync(process.argv[2]); ok = c.verify(null, sums, f.readFileSync(process.argv[3], "utf8"), f.readFileSync(process.argv[4])); } catch { process.exit(4); }
if (!ok) process.exit(3);
process.stdout.write("verified " + c.createHash("sha256").update(sums).digest("hex") + "\n");'

# Whether the user let this download be installed without a signature check: PIBOLT_UNVERIFIED is the SHA-256 of its
# SHA256SUMS, which no other download has (a value kept in a profile does not let another release in).
unverified_allowed() {
	[ -n "${PIBOLT_UNVERIFIED:-}" ] && [ "$(printf '%s' "$PIBOLT_UNVERIFIED" | tr 'A-F' 'a-f')" = "$SUMS_SHA256" ]
}

# fail_unverified WHY: stops, saying how to install this download all the same.
fail_unverified() {
	if [ "$LAUNCHER" = 1 ]; then
		fail "$1 Nothing was installed. Install Pi-Bolt with its installer instead (curl -fsSL https://pi-bolt.opensec.in/install.sh | sh), which says how to go on."
	fi
	case "$SHOWN_VERSION" in [0-9]*.[0-9]*.[0-9]*) page="$REPO/releases/tag/$(release_tag "$SHOWN_VERSION")" ;; *) page="$REPO/releases/latest" ;; esac
	stale=""
	if [ -n "${PIBOLT_UNVERIFIED:-}" ]; then stale=" (PIBOLT_UNVERIFIED is set, but not to this download's SHA-256: it applies to one download only)"; fi
	fail "$1 Nothing was installed$stale. To install this download without the check, compare the SHA-256 of its SHA256SUMS, $SUMS_SHA256, with the one GitHub shows for SHA256SUMS on $page from a device you trust, and run the installer again with PIBOLT_UNVERIFIED=$SUMS_SHA256."
}

verify_signature() {
	[ -n "$RELEASE_KEY" ] || return 0
	# (Whether it worked is whether the file is there: under set -e a failed wait would end the script without a word.)
	if [ -n "$SIG_PID" ]; then wait "$SIG_PID" 2>/dev/null || true; fi
	SUMS_SHA256=$(sha256_of "$TMP/SHA256SUMS")
	bad="the release's signature does not verify: the download is not Pi-Bolt's. Nothing was installed."
	if [ ! -f "$TMP/SHA256SUMS.sig" ]; then
		signed_release && fail "could not download the release's signature from $BASE/SHA256SUMS.sig. Pi-Bolt $SHOWN_VERSION is signed, so nothing was installed: try again."
		unverified_allowed || fail_unverified "Pi-Bolt $SHOWN_VERSION is from before Pi-Bolt signed its releases: nothing shows that this download is Pi-Bolt's."
		UNSIGNED=1
		return 0
	fi
	# (An Ed25519 signature is 64 bytes: anything else, such as a page of HTML served in its place, is not one.)
	[ "$(wc -c <"$TMP/SHA256SUMS.sig" | tr -d ' ')" = 64 ] || fail "$bad"
	printf '%s\n' "$RELEASE_KEY" >"$TMP/release.pub"
	if ssl=$(find_openssl3) && "$ssl" pkey -pubin -in "$TMP/release.pub" -noout >/dev/null 2>&1; then
		"$ssl" pkeyutl -verify -pubin -inkey "$TMP/release.pub" -rawin -in "$TMP/SHA256SUMS" -sigfile "$TMP/SHA256SUMS.sig" >/dev/null 2>&1 || fail "$bad"
		SIGNED=1
		return 0
	fi
	if [ -f "$TMP/SHA256SUMS.sshsig" ] && ssh_keygen_verifies; then
		printf 'pi-bolt namespaces="pi-bolt-release" %s\n' "$RELEASE_SSH_KEY" >"$TMP/allowed_signers"
		ssh-keygen -Y verify -f "$TMP/allowed_signers" -I pi-bolt -n pi-bolt-release -s "$TMP/SHA256SUMS.sshsig" <"$TMP/SHA256SUMS" >/dev/null 2>&1 || fail "$bad"
		SIGNED=1
		return 0
	fi
	if exe=$(installed_pibolt); then
		# (By its full path: it is run from the download's folder, below.)
		case "$exe" in /*) ;; *) exe="$PWD/$exe" ;; esac
		printf '%s\n' "$VERIFY_SCRIPT" >"$TMP/verify.js"
		status=0
		# (Run in the download's own folder, which holds only the release's files.)
		said=$(cd "$TMP" && BUN_BE_BUN=1 "$exe" ./verify.js SHA256SUMS release.pub SHA256SUMS.sig 2>/dev/null) || status=$?
		[ "$status" != 3 ] || fail "$bad"
		if [ "$status" = 0 ] && [ "$said" = "verified $SUMS_SHA256" ]; then
			SIGNED=1
			return 0
		fi
	fi
	if ! unverified_allowed; then
		if [ "$(uname -s)" = Darwin ]; then how='OpenSSL 3 (brew install openssl@3)'; else how='OpenSSL 3, or openssh-client (OpenSSH 8.1 or later), from your package manager'; fi
		fail_unverified "nothing here can check the release's signature (OpenSSL 3, or OpenSSH 8.1 for releases after 0.9.9). Install $how and run the installer again."
	fi
	NOVERIFY=1
}

# The checksums' first line says which release they are ("# pi-bolt X.Y.Z"): an older release's, signed all the same and served
# as a newer one's, would otherwise install the older release as if it were the newer. (0.7.1 to 0.7.3 were published without
# that line; every release from 0.8.0 on has it, as install.ps1 requires.)
check_release_version() {
	case "$SHOWN_VERSION" in
	[0-9]*.[0-9]*.[0-9]*) ;;
	*) return 0 ;; # (Which release "latest" is was not found out: nothing to compare with.)
	esac
	first=$(head -n 1 "$TMP/SHA256SUMS")
	case "$first" in
	"# pi-bolt $SHOWN_VERSION") return 0 ;;
	"# pi-bolt "*) fail "the release's checksums are those of Pi-Bolt ${first#\# pi-bolt }, not $SHOWN_VERSION. Nothing was installed." ;;
	esac
	major=${SHOWN_VERSION%%.*}
	rest=${SHOWN_VERSION#*.}
	if [ "$major" -gt 0 ] || [ "${rest%%.*}" -ge 8 ]; then
		fail "the release's checksums do not say which version they are. Nothing was installed."
	fi
}

# download URL FINAL SIZE RANGES FILE: fetches URL into FILE with the progress bar, in parts if the server allows; false if it
# could not.
download() {
	[ -t 1 ] || printf 'downloading %s (%s MB)\n' "$1" "$(mb "$3")"
	start_download "$1" "$2" "$3" "$4"
	began=$(centiseconds)
	while [ -t 1 ] && running; do
		got=$(received)
		extra=$(rate_and_eta "$got" "$3" $(($(centiseconds) - began)))
		if [ "$3" -gt 0 ]; then
			fraction=$((got * 10000 / $3))
			[ "$fraction" -le 10000 ] || fraction=10000
			draw_progress "$step" "$fraction" "${dim}downloading $(mb "$got") / $(mb "$3") MB$extra$reset"
		else
			draw_progress "$step" -1 "${dim}downloading $(mb "$got") MB$extra$reset"
		fi
		step=$((step + 1))
		sleep 0.08
	done
	if ! all_succeeded || { [ "$PIDS" != "${PIDS% *}" ] && [ "$(received)" != "$3" ]; }; then
		# The parts did not all arrive, or not as asked for (a proxy may send the whole file for each): once more, in one piece.
		[ "$PIDS" = "${PIDS% *}" ] && return 1
		start_download "$1" - 0 0
		while [ -t 1 ] && running; do
			draw_progress "$step" -1 "${dim}downloading $(mb "$(received)") MB, again in one piece$reset"
			step=$((step + 1))
			sleep 0.08
		done
		all_succeeded || return 1
	fi
	rm -f "$5"
	# (One part is renamed, not copied: a copy needs room for the download twice, and on a disk without it the copy was cut short
	# and taken for a corrupt download. A write that fails as the parts are put together is said for what it is.)
	if [ -f "$TMP/part.0" ] && [ ! -f "$TMP/part.1" ]; then
		mv "$TMP/part.0" "$5"
	else
		n=0
		while [ -f "$TMP/part.$n" ]; do
			cat "$TMP/part.$n" >>"$5" || fail "could not write the download to $(dirname "$5") (is the disk full?). Nothing was installed."
			rm -f "$TMP/part.$n"
			n=$((n + 1))
		done
	fi
	total=$(wc -c <"$5" | tr -d ' ')
}

# download_release FINAL SIZE RANGES: fetches $NAME.$ext from the release (GitHub, or the mirror) into $TMP and checks it against
# the checksums; stops the install if it cannot.
download_release() {
	download "$BASE/$NAME.$ext" "$1" "$2" "$3" "$TMP/$NAME.$ext" || fail "download failed: $BASE/$NAME.$ext"
	FROM=GitHub
	[ -z "${PIBOLT_DOWNLOAD_BASE:-}" ] || FROM="$PIBOLT_DOWNLOAD_BASE"
	draw_progress "$step" 10000 "${dim}verifying checksum$reset"
	(cd "$TMP" && check_sum "$NAME.$ext") ||
		fail "checksum mismatch: the download is corrupt or incomplete"
}

install_release() {
	SIGNED="" UNSIGNED="" NOVERIFY=""
	# The download is kept next to where it is installed: a /tmp mounted noexec could not run the check of the executable
	# below, and the last step is then a rename on the same file system.
	mkdir -p "$INSTALL" 2>/dev/null || true
	TMP="$(mktemp -d "$INSTALL/.download.XXXXXX" 2>/dev/null || mktemp -d)"
	PIDS=""
	SIG_PID=""
	# (Whatever ends the script, a failed step too, takes the download with it: what runs in the background is stopped, and
	# waited for, so that nothing writes into the folder as it is removed. A hangup too, as a closed terminal or a dropped SSH
	# connection sends: dash, Debian's and Ubuntu's sh, runs no EXIT trap when a signal it does not trap ends it.)
	trap 'stop_background; rm -rf "$TMP"' EXIT
	trap 'stop_background; rm -rf "$TMP"; finish_progress; exit 130' INT TERM
	trap 'stop_background; rm -rf "$TMP"; exit 129' HUP
	[ -t 1 ] && printf '%s[?25l' "$ESC"
	if [ ! -t 1 ]; then
		# Not a terminal (a log, CI): plain lines instead of an animated bar.
		draw_progress() { printf '%s\n' "$3" | sed "s/${ESC}\\[[0-9;]*m//g"; }
		finish_progress() { :; }
	fi
	step=0
	plan_download &
	plan_pid=$!
	if [ -n "$RELEASE_KEY" ]; then
		fetch_signature &
		SIG_PID=$!
	fi
	while [ -t 1 ] && [ ! -f "$TMP/plan" ] && kill -0 "$plan_pid" 2>/dev/null; do
		draw_progress "$step" -1 "${dim}connecting$reset"
		step=$((step + 1))
		sleep 0.08
	done
	wait "$plan_pid" 2>/dev/null
	read -r source ext final total ranges <"$TMP/plan" 2>/dev/null || source=fail
	[ "$source" != fail ] || fail "download failed: $BASE/SHA256SUMS"
	[ "$source" != fail-npm ] || fail "npm does not have Pi-Bolt $SHOWN_VERSION: $(npm_url)"
	[ "$source" != fail-npm-xz ] || fail "PIBOLT_SOURCE is npm, and npm has Pi-Bolt as a .tar.xz, which nothing here can unpack (it takes XZ Utils' xz, or a tar with liblzma): install xz, or use PIBOLT_SOURCE=github"
	if [ "$source" = npm ]; then
		# The package is a .tgz with the release's .tar.xz in it, checked against the release's checksums like any download.
		if download "$final" "$final" "$total" "$ranges" "$TMP/npm.tgz" &&
			tar -C "$TMP" -xzf "$TMP/npm.tgz" "package/$NAME.$ext" 2>/dev/null &&
			mv "$TMP/package/$NAME.$ext" "$TMP/$NAME.$ext" &&
			{ draw_progress "$step" 10000 "${dim}verifying checksum$reset"; (cd "$TMP" && check_sum "$NAME.$ext"); }; then
			FROM=npm
		else
			[ "${PIBOLT_SOURCE:-auto}" != npm ] || fail "download failed: $final"
			rm -rf "$TMP/npm.tgz" "$TMP/package" "$TMP/$NAME.$ext"
			finish_progress
			printf '  %snot available from npm; downloading from GitHub instead%s\n' "$dim" "$reset"
			source=github
			# shellcheck disable=SC2046 # three words
			set -- $(probe "$BASE/$NAME.$ext")
			final=$1 total=$2 ranges=$3
		fi
	fi
	[ "$source" != github ] || download_release "$final" "$total" "$ranges"
	if [ -n "$SIG_PID" ] && kill -0 "$SIG_PID" 2>/dev/null; then
		draw_progress "$step" 10000 "${dim}fetching the signature$reset"
	fi
	verify_signature
	check_release_version
	# The optional extensions this release pins (extensions.txt, covered by the checksums and their signature).
	PINS=""
	if fetch "$TMP/extensions.txt" "$BASE/extensions.txt" 2>/dev/null && (cd "$TMP" && check_sum extensions.txt); then
		PINS=$(grep -E '^[a-z0-9][a-z0-9._-]* [0-9]+\.[0-9]+\.[0-9]+ sha512-[A-Za-z0-9+/]+=*$' "$TMP/extensions.txt" || true)
	fi
	if ! extract "$NAME.$ext"; then
		# The release's .tar.gz needs no xz: an xz that cannot decode the archive (one xz_unpacker does not know) is not the end.
		# A write that failed (a full disk) would fail the same way with it.
		if [ "$ext" != tar.xz ] || [ "${PIBOLT_SOURCE:-auto}" = npm ] || write_failed || ! grep -q " $NAME\.tar\.gz\$" "$TMP/SHA256SUMS"; then
			fail "could not extract $NAME.$ext$(unpack_error)"
		fi
		finish_progress
		printf '  %scould not unpack %s.tar.xz here; downloading %s.tar.gz instead%s\n' "$dim" "$NAME" "$NAME" "$reset"
		rm -f "$TMP/$NAME.$ext"
		ext=tar.gz
		# shellcheck disable=SC2046 # three words
		download_release $(probe "$BASE/$NAME.$ext")
		extract "$NAME.$ext" || fail "could not extract $NAME.$ext$(unpack_error)"
	fi
	draw_progress "$((step + 2))" 10000 "${dim}checking the executable$reset"
	if [ -n "$TERMUX" ]; then
		set_interpreter "$TMP/$NAME/pi" "$LOADER" || fail "could not set the executable's loader to $LOADER"
		write_termux_launcher "$TMP/$NAME/pi-termux" "$INSTALL/$NAME"
	fi
	"$TMP/$NAME/pi" --version >/dev/null 2>&1 || fail "the downloaded executable does not run on this system"
	mkdir -p "$INSTALL"
	if [ "$LAUNCHER" = 1 ] && [ -x "$INSTALL/$NAME/pi" ]; then
		# (The npm package's first run, started twice at once: the other one installed this version first, and its session may
		# run from that folder already. Replacing it would take the folder from under that session: this download goes instead.)
		rm -rf "$TMP"
	else
		rm -rf "$INSTALL/$NAME.old"
		replaced=""
		# The build this replaces is kept as $NAME.previous, for `pi-bolt update --rollback`; the same build installed again
		# (the same pi-bolt.txt) is not, and the one kept before stays.
		if [ -d "$INSTALL/$NAME" ]; then
			if [ "$LAUNCHER" != 1 ] && ! cmp -s "$INSTALL/$NAME/pi-bolt.txt" "$TMP/$NAME/pi-bolt.txt"; then
				rm -rf "$INSTALL/$NAME.previous"
				replaced="$INSTALL/$NAME.previous"
			else
				replaced="$INSTALL/$NAME.old"
			fi
			mv "$INSTALL/$NAME" "$replaced"
		fi
		if ! mv "$TMP/$NAME" "$INSTALL/$NAME"; then
			# (The build that was there goes back: the command keeps working.)
			if [ -n "$replaced" ] && [ ! -e "$INSTALL/$NAME" ]; then mv "$replaced" "$INSTALL/$NAME"; fi
			fail "could not move the new build to $(tilde "$INSTALL/$NAME")"
		fi
		# (Another installation put its build there since the move above: mv then moved this one into that folder.)
		if [ -d "$INSTALL/$NAME/$NAME" ]; then
			same=""
			if cmp -s "$INSTALL/$NAME/pi-bolt.txt" "$INSTALL/$NAME/$NAME/pi-bolt.txt"; then same=1; fi
			rm -rf "${INSTALL:?}/$NAME/$NAME"
			[ -n "$same" ] || fail "another installation of Pi-Bolt ran at the same time, and its build is the one installed: run this again"
		fi
		rm -rf "$INSTALL/$NAME.old" "$TMP"
	fi
	trap - EXIT INT TERM HUP
	finish_progress
	printf '  %s%s%s install complete %s(%s, %s MB from %s%s)%s\n' "$green" "$CHECK" "$reset" "$dim" "$PLATFORM-$VARIANT" "$(mb "${total:-0}")" "$FROM" "${SIGNED:+, signature verified}" "$reset"
	if [ -n "$UNSIGNED$NOVERIFY" ]; then
		if [ -n "$UNSIGNED" ]; then why="this release has no signature (it is from before Pi-Bolt signed releases)"; else why="the release's signature was not checked (nothing here can)"; fi
		printf '  %s%sWARNING:%s %s. It was installed because PIBOLT_UNVERIFIED is the SHA-256 of its SHA256SUMS: that checksum is all that shows what it is.\n' "$bold" "$red" "$reset" "$why" >&2
	fi
}

uninstall() {
	uninstall_service
	# (The folder may be one the user shares with other things, PIBOLT_INSTALL=~/tools say: only what Pi-Bolt put there goes. The
	# builds, those kept for a rollback too: pi-bolt-<platform>-<variant>.previous.)
	for dir in "$INSTALL"/pi-bolt-linux-x64* "$INSTALL"/pi-bolt-linux-arm64* "$INSTALL"/pi-bolt-darwin-arm64*; do
		[ -d "$dir" ] && rm -rf "$dir"
	done
	# What `pi-bolt compile` keeps or leaves here: the release's files it compiles with, compile.json, compile.log from a failed
	# build, and the work folder of one killed.
	rm -rf "$INSTALL"/cache/*-pi-bolt-runtime-* "$INSTALL"/cache/*-pi-bolt-kit-* "$INSTALL/cache/SHA256SUMS" "$INSTALL/cache/SHA256SUMS.sig" \
		"$INSTALL"/.compile-??????
	rmdir "$INSTALL/cache" 2>/dev/null || true
	if grep -q '"extensions"' "$INSTALL/compile.json" 2>/dev/null; then rm -f "$INSTALL/compile.json"; fi
	if grep -q '^# pi-bolt compile' "$INSTALL/compile.log" 2>/dev/null; then rm -f "$INSTALL/compile.log"; fi
	case "$(cat "$INSTALL/channel" 2>/dev/null || true)" in beta | stable) rm -f "$INSTALL/channel" ;; esac
	# What automatic updates keep (when the last one ran, its output, its lock and the release a rollback skips), and the
	# download of an installer that was killed.
	rm -rf "$INSTALL/auto-update.json" "$INSTALL/auto-update.log" "$INSTALL/auto-update.lock" "$INSTALL/auto-update.skip" \
		"$INSTALL"/.download.??????
	rm -f "$INSTALL"/pi-bolt-linux-*.start
	target=$(readlink "$BIN_DIR/pi-bolt" 2>/dev/null || true)
	case "$target" in
	"$INSTALL"/*) rm -f "$BIN_DIR/pi-bolt" ;;
	esac
	target=$(readlink "$INSTALL/pi-bolt-jit" 2>/dev/null || true)
	case "$target" in pi-bolt-*-jit/pi | pi-bolt-*-jit/pi-termux) rm -f "$INSTALL/pi-bolt-jit" ;; esac
	rmdir "$INSTALL" 2>/dev/null || true
}

# uninstall_service: the remote control service (`pi-bolt service install`) that runs an executable of this installation is
# uninstalled with it, by that executable: its service manager (launchd, systemd) would otherwise go on starting the executable
# removed here at each login, and again after each failure. A service that runs another Pi-Bolt (the npm package's) stays.
uninstall_service() {
	config=$HOME/.config
	case "${XDG_CONFIG_HOME:-}" in /*) config=$XDG_CONFIG_HOME ;; esac
	# (The program each file starts, written as Pi-Bolt writes it there: the folder alone may be in the service's PATH too.)
	plist=$(printf '%s' "$INSTALL" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\\&apos;/g")
	systemd=$(printf '%s' "$INSTALL" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/\$/$$/g')
	if grep -F "<string>$plist/pi-bolt-" "$HOME/Library/LaunchAgents/in.opensec.pi-bolt.remote-control.plist" 2>/dev/null | grep -q '/pi[^/:]*</string>' ||
		grep -qF "ExecStart=\"$systemd/pi-bolt-" "$config/systemd/user/pi-bolt-remote-control.service" 2>/dev/null; then
		if exe=$(installed_pibolt); then
			(cd "$INSTALL" && "$exe" service uninstall >/dev/null 2>&1) || true
		fi
	fi
}

# --- Questions --------------------------------------------------------------------------------------------------------

has_tty() { [ "${PIBOLT_YES:-0}" != 1 ] && (: <>/dev/tty) 2>/dev/null; }

read_key() {
	old=$(stty -g </dev/tty 2>/dev/null || true)
	stty -icanon -echo min 1 time 0 </dev/tty 2>/dev/null || true
	key=$(dd bs=1 count=1 2>/dev/null </dev/tty || true)
	[ -n "$old" ] && stty "$old" </dev/tty 2>/dev/null
	printf '%s' "$key"
}

# drop_typeahead: drops what was typed at the terminal before a question. read_key takes one key, so the Enter typed after
# it stays in the terminal's input, and would answer the next question with its default (#103).
drop_typeahead() {
	old=$(stty -g </dev/tty 2>/dev/null || true)
	if [ -n "$old" ] && stty -icanon min 0 time 0 </dev/tty 2>/dev/null; then
		# (With min 0 and time 0 a read returns at once, with nothing once the input is empty.)
		drained=0
		while [ "$drained" -lt 64 ] && [ "$(dd bs=256 count=1 2>/dev/null </dev/tty | wc -c | tr -d ' ')" != 0 ]; do
			drained=$((drained + 1))
		done
		stty "$old" </dev/tty 2>/dev/null || true
	fi
}

# ask FORMAT [ARG...]: asks a question (printf arguments) and sets `answer` to the line typed after it. What was typed before
# is dropped before the question is shown, so an answer typed as soon as it appears is kept.
ask() {
	drop_typeahead
	# shellcheck disable=SC2059
	printf "$@"
	answer=$(head -n 1 </dev/tty || true)
}

choose_action() {
	if [ -n "$EXISTING" ]; then default=reinstall; else default=install; fi
	# (Another build that is installed here, the JIT one say, can be uninstalled too.)
	removable=""
	if [ -n "$EXISTING" ] || installed_pibolt >/dev/null; then removable=1; fi
	if [ -n "$EXISTING" ]; then
		installed=""
		[ -f "$EXISTING/pi-bolt.txt" ] && installed=$(sed -n 's/^Pi-Bolt \([0-9.]*\) .*/\1/p' "$EXISTING/pi-bolt.txt")
		if [ -n "$installed" ] && [ "$installed" != "$SHOWN_VERSION" ]; then
			printf '%sPi-Bolt %s is installed at:%s\n\n  %s\n\n' "$bold" "$installed" "$reset" "$(tilde "$EXISTING")"
		else
			printf '%sPi-Bolt is already installed at:%s\n\n  %s\n\n' "$bold" "$reset" "$(tilde "$EXISTING")"
		fi
	fi
	case "$VARIANT" in
	x64) cpu="for CPUs with AVX2" ;;
	x64-baseline | x64-musl-baseline) cpu="for any x86-64 CPU" ;;
	x64-musl) cpu="for CPUs with AVX2" ;;
	arm64) if [ "$PLATFORM" = darwin ]; then cpu="for Apple silicon"; else cpu="for any ARM64 CPU"; fi ;;
	*) cpu="with the JIT on" ;;
	esac
	printf '%sInstallation:%s\n\n' "$bold" "$reset"
	printf '  %sPi-Bolt %s%s, %s-%s build %s\n' "$amber" "$SHOWN_VERSION" "$reset" "$PLATFORM" "$VARIANT" "$cpu"
	printf '  %sinstalls to%s  %s\n' "$dim" "$reset" "$(tilde "$INSTALL/$NAME")"
	printf '  %scommand%s      %s\n\n' "$dim" "$reset" "$(tilde "$installed_command")"
	printf '%sChoose an action:%s\n\n' "$bold" "$reset"
	if [ -n "$EXISTING" ]; then
		if [ -n "$installed" ] && [ "$installed" != "$SHOWN_VERSION" ]; then action="Update to Pi-Bolt $SHOWN_VERSION"; else action="Reinstall Pi-Bolt"; fi
		printf '  %s%-4s%s %s%s%s %s(default)%s\n' "$cyan" y "$reset" "$green" "$action" "$reset" "$dim" "$reset"
	else
		printf '  %s%-4s%s %sInstall Pi-Bolt%s %s(default)%s\n' "$cyan" y "$reset" "$green" "$reset" "$dim" "$reset"
	fi
	[ -z "$removable" ] || printf '  %s%-4s%s %sUninstall Pi-Bolt%s\n' "$cyan" u "$reset" "$red" "$reset"
	printf '  %s%-4s%s %sDo nothing%s\n' "$cyan" n "$reset" "$dim" "$reset"
	if ! has_tty; then
		ACTION=$default
	else
		while :; do
			key=$(read_key)
			case "$key" in
			"" | " " | "$CR" | y | Y) ACTION=$default; break ;;
			u | U) if [ -n "$removable" ]; then ACTION=uninstall; break; fi ;;
			n | N | "$ESC") ACTION=none; break ;;
			"$ETX") exit 130 ;;
			esac
			printf 'Please choose one of the listed keys.\n'
		done
	fi
	case "$ACTION" in
	install) printf '\nWill install Pi-Bolt.\n\n' ;;
	reinstall) printf '\nWill reinstall Pi-Bolt.\n\n' ;;
	uninstall) printf '\nWill uninstall Pi-Bolt.\n' ;;
	none) printf '\nChose to do nothing. Exiting.\n' ;;
	esac
}

shell_config_file() {
	case "$(basename "${SHELL:-sh}")" in
	zsh) printf '%s/.zshrc' "${ZDOTDIR:-$HOME}" ;;
	fish) printf '%s/.config/fish/config.fish' "$HOME" ;;
	bash)
		# A macOS terminal starts a login shell, which reads the first of these and not ~/.bashrc.
		if [ "$PLATFORM" != darwin ] && [ -f "$HOME/.bashrc" ]; then printf '%s/.bashrc' "$HOME"
		elif [ "$PLATFORM" = darwin ] && [ -f "$HOME/.bash_profile" ]; then printf '%s/.bash_profile' "$HOME"
		elif [ "$PLATFORM" = darwin ] && [ -f "$HOME/.bash_login" ]; then printf '%s/.bash_login' "$HOME"
		else printf '%s/.profile' "$HOME"; fi
		;;
	*) printf '%s/.profile' "$HOME" ;;
	esac
}

path_hint() {
	# (A folder of the user's own choosing goes into a line their shell runs: quoted, so that it stays a folder.)
	if [ "$BIN_DIR" = "$HOME/.local/bin" ]; then expr="\$HOME/.local/bin"; else expr=$(printf '%s' "$BIN_DIR" | sed 's/[\\"$`]/\\&/g'); fi
	if [ "$(basename "${SHELL:-sh}")" = fish ]; then line="fish_add_path \"$expr\""; else line="export PATH=\"$expr:\$PATH\""; fi
	config=$(shell_config_file)
	printf '\n%s is not on your PATH yet.\n' "$(tilde "$BIN_DIR")"
	if [ -f "$config" ] && grep -Fxq "$line" "$config"; then
		printf 'Your %s already adds it: restart your shell, then run pi-bolt.\n' "$(tilde "$config")"
		return 0
	fi
	if has_tty; then
		ask 'Add it to your PATH in %s now? [Y/n] ' "$(tilde "$config")"
		case "$answer" in
		n | N | no | NO) ;;
		*)
			mkdir -p "$(dirname "$config")"
			printf '\n# Pi-Bolt\n%s\n' "$line" >>"$config"
			printf 'Added it to %s. Restart your shell, or run:\n\n  %s\n' "$(tilde "$config")" "$line"
			return 0
			;;
		esac
	fi
	printf 'Add this to %s, then restart your shell:\n\n  %s\n' "$(tilde "$config")" "$line"
}

# OpenSec's optional extensions: Bun builds that load fast in Pi-Bolt (see their READMEs on npm). Pi-Bolt installs them
# itself, with npm where it is installed and otherwise with the package manager built into Pi-Bolt: nothing else is needed.
# The last field matches other extensions of the same kind (an extended regular expression on `pi-bolt list`): one of those
# registers the same tools, so Pi would refuse to load both. A local checkout counts too, by its folder's name.
EXTENSIONS="opensec-pi-subagents:run specialized agents in separate sessions:subagents
opensec-pi-todo:a todo list for the model, shown above the editor:rpiv-todo|pi-todo
opensec-pi-fff:fast file and content search (find, grep, @-mentions):pi-fff"

# pin_of PACKAGE: the release's line for it in extensions.txt ("NAME VERSION sha512-..."); false if there is none.
pin_of() { printf '%s\n' "${PINS:-}" | grep -m 1 "^$1 "; }

# pinned_tarball_matches PACKAGE VERSION INTEGRITY: whether the registry's tarball of that version has that integrity (SHA-512),
# which the package manager then installs.
pinned_tarball_matches() {
	command -v base64 >/dev/null 2>&1 && command -v od >/dev/null 2>&1 || return 1
	TMP_PIN=$(mktemp) || return 1
	fetch "$TMP_PIN" "$NPM_REGISTRY/$1/-/$1-$2.tgz" 2>/dev/null || { rm -f "$TMP_PIN"; return 1; }
	want=$(printf '%s' "${3#sha512-}" | base64 -d 2>/dev/null | od -An -v -tx1 | tr -d ' \n')
	if command -v sha512sum >/dev/null 2>&1; then got=$(sha512sum <"$TMP_PIN" | cut -d ' ' -f 1); else got=$(shasum -a 512 <"$TMP_PIN" | cut -d ' ' -f 1); fi
	rm -f "$TMP_PIN"
	[ -n "$want" ] && [ "$want" = "$got" ]
}

# installed_matches PACKAGE INTEGRITY: "same" if the lockfile of the folder Pi installed PACKAGE to (npm's, bun's or pnpm's; `pi
# list` says where) has INTEGRITY, "different" if it has not, "unknown" if there is none.
installed_matches() {
	path=$("$INSTALL/$NAME/pi" list 2>/dev/null | awk -v want="npm:$1" '
		found { sub(/^ +/, ""); print; exit }
		{ line = $0; sub(/^ +/, "", line); if (line == want || index(line, want "@") == 1) found = 1 }')
	[ -n "$path" ] || { echo unknown; return; }
	root=$(dirname "$(dirname "$path")")
	for lock in package-lock.json bun.lock pnpm-lock.yaml; do
		if [ -f "$root/$lock" ]; then
			if grep -qF -- "$2" "$root/$lock"; then echo same; else echo different; fi
			return
		fi
	done
	echo unknown
}

offer_extensions() {
	choice="${PIBOLT_EXTENSIONS:-}"
	case "$choice" in
	"" | yes | no) ;;
	*) printf '  %sPIBOLT_EXTENSIONS must be yes or no: no extensions installed%s\n' "$dim" "$reset"; return 0 ;;
	esac
	if [ -z "$choice" ] && ! has_tty; then return 0; fi
	[ "$choice" != no ] || return 0
	sources=$("$INSTALL/$NAME/pi" list 2>/dev/null || true)
	wanted=""
	newline='
'
	old_ifs=$IFS
	IFS=$newline
	for entry in $EXTENSIONS; do
		package=${entry%%:*} kind=${entry##*:}
		# Only what the release pins (a release from before extensions.txt pins none).
		pin_of "$package" >/dev/null || continue
		if printf '%s\n' "$sources" | grep -Eq "npm:$package(@.*)?\$"; then continue; fi
		# (`pi-bolt list` prints each source, then its path indented below it: only the sources.)
		other=$(printf '%s\n' "$sources" | grep -E '^  [^ ]' | grep -Ei "$kind" | head -n 1 | sed 's/^ *//')
		if [ -n "$other" ]; then
			printf '  %s%s is not offered: %s is installed and registers the same tools%s\n' "$dim" "$package" "$other" "$reset"
			continue
		fi
		wanted="$wanted $package"
	done
	IFS=$old_ifs
	[ -n "$wanted" ] || return 0
	if [ -z "$choice" ]; then
		printf '\n%sOptional extensions by OpenSec%s %s(open source, built for Pi-Bolt)%s\n\n' "$bold" "$reset" "$dim" "$reset"
		IFS=$newline
		for entry in $EXTENSIONS; do
			package=${entry%%:*} rest=${entry#*:}
			case " $wanted " in *" $package "*) printf '  %s%-22s%s %s\n' "$cyan" "$package" "$reset" "${rest%:*}" ;; esac
		done
		IFS=$old_ifs
		ask '\nInstall them? [Y/n] '
		case "$answer" in
		n | N | no | NO)
			printf '%sYou can install them later with: pi-bolt install --pi-bolt npm:<name>%s\n' "$dim" "$reset"
			return 0
			;;
		esac
	fi
	for package in $wanted; do
		pin=$(pin_of "$package")
		version=${pin#* } integrity=${pin##* }
		version=${version%% *}
		if ! pinned_tarball_matches "$package" "$version" "$integrity"; then
			printf '  %sdid not install %s@%s (Pi-Bolt itself is installed): the registry'"'"'s package is not the one this release pins%s\n' "$red" "$package" "$version" "$reset"
			continue
		fi
		# (From the registry that was checked, and without the package's install scripts: nothing of it runs before its lockfile
		# entry is compared with the pin, below, and an extension of Pi needs none.)
		if out=$(NPM_CONFIG_REGISTRY="$NPM_REGISTRY" NPM_CONFIG_IGNORE_SCRIPTS=true "$INSTALL/$NAME/pi" install --pi-bolt "npm:$package@$version" 2>&1); then
			# What the package manager installed is a download of its own: its lockfile says what it got.
			case $(installed_matches "$package" "$integrity") in
			different)
				"$INSTALL/$NAME/pi" remove --pi-bolt "npm:$package@$version" >/dev/null 2>&1 || true
				printf '  %sremoved %s@%s again: what the package manager installed is not the one this release pins%s\n' "$red" "$package" "$version" "$reset"
				continue
				;;
			unknown) printf '  %snote: the package manager'"'"'s lockfile does not say what it installed of %s@%s; the registry'"'"'s package was checked before%s\n' "$dim" "$package" "$version" "$reset" ;;
			esac
			printf '  %s%s%s %s@%s installed\n' "$green" "$CHECK" "$reset" "$package" "$version"
		else
			printf '  %scould not install %s (Pi-Bolt itself is installed): %s%s\n' "$red" "$package" "$(printf '%s' "$out" | tail -1)" "$reset"
			printf '  %sInstall it later with: pi-bolt install --pi-bolt npm:%s%s\n' "$dim" "$package" "$reset"
		fi
	done
}

# register_paseo CONFIG: adds the pi-bolt provider to Paseo's CONFIG; prints "added", or "kept" when it has one ("missing
# PATH" when that one runs a command that is not there). Paseo drives
# Pi-Bolt through its Pi provider. Run the JSON edit with the installed executable's own Bun runtime, so neither Node nor jq is
# needed. A separate process keeps the temporary file's trap and variables out of the installer.
register_paseo() (
	paseo_tmp=$(mktemp -d) || return 1
	case "$paseo_tmp" in /*) ;; *) paseo_tmp="$PWD/$paseo_tmp" ;; esac
	trap 'rm -rf "$paseo_tmp"' EXIT
	trap 'exit 130' INT TERM
	cat >"$paseo_tmp/register.cjs" <<'EOF'
const fs = require("node:fs");
const path = require("node:path");
const configPath = path.resolve(process.argv[2]);
const command = path.resolve(process.argv[3]);
let temporary;
try {
	let config = {};
	let stat;
	try {
		stat = fs.lstatSync(configPath);
		if (!stat.isFile()) throw new Error("config.json is not a regular file; edit it manually");
		config = JSON.parse(fs.readFileSync(configPath, "utf8"));
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	// Existing JSON is user input: reject malformed containers rather than replacing them.
	function object(value, name) {
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(name + " must be an object");
	}
	object(config, "config");
	if (!Object.hasOwn(config, "agents")) config.agents = {};
	object(config.agents, "agents");
	if (!Object.hasOwn(config.agents, "providers")) config.agents.providers = {};
	object(config.agents.providers, "agents.providers");
	if (Object.hasOwn(config.agents.providers, "pi-bolt")) {
		const kept = config.agents.providers["pi-bolt"];
		const first = kept && typeof kept === "object" && Array.isArray(kept.command) ? kept.command[0] : undefined;
		// (A path that is gone: an installation removed or moved since. A name is looked up on Paseo's PATH, not here.)
		if (typeof first === "string" && path.isAbsolute(first) && !fs.existsSync(first)) console.log("missing " + first);
		else console.log("kept");
		process.exit(0);
	}
	// The new file is renamed over the old one: that would split a file with other hard links, and replace one its owner made
	// read-only. Those are left to the user.
	if (stat && stat.nlink > 1) throw new Error("config.json has other hard links; edit it manually");
	if (stat && (stat.mode & 0o200) === 0) throw new Error("config.json is read-only; edit it manually");
	config.agents.providers["pi-bolt"] = { extends: "pi", label: "Pi-Bolt", command: [command] };
	fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
	temporary = fs.mkdtempSync(configPath + ".pi-bolt-");
	const staged = path.join(temporary, "config.json");
	fs.writeFileSync(staged, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
	fs.chmodSync(staged, stat ? stat.mode & 0o777 : 0o600);
	fs.renameSync(staged, configPath);
	console.log("added");
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
} finally {
	if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
}
EOF
	# Bun reads bunfig.toml (including preloads) from its working directory. Keep the caller's project out of this run;
	# resolve relative installer paths before changing directories.
	paseo_exe="$INSTALL/$NAME/$(command_of_build)"
	paseo_config=$1
	# (The command this installation is run with: $BIN_DIR/pi-bolt is not this installation's with PIBOLT_NO_PATH=1.)
	paseo_command="$installed_command"
	case "$paseo_exe" in /*) ;; *) paseo_exe="$PWD/$paseo_exe" ;; esac
	case "$paseo_config" in /*) ;; *) paseo_config="$PWD/$paseo_config" ;; esac
	case "$paseo_command" in /*) ;; *) paseo_command="$PWD/$paseo_command" ;; esac
	cd "$paseo_tmp" && BUN_BE_BUN=1 "$paseo_exe" ./register.cjs "$paseo_config" "$paseo_command"
)

offer_paseo() {
	choice="${PIBOLT_PASEO:-}"
	case "$choice" in
	"" | yes | no) ;;
	*) printf '  %sPIBOLT_PASEO must be yes or no: Paseo configuration unchanged%s\n' "$dim" "$reset"; return 0 ;;
	esac
	[ "$choice" != no ] || return 0
	[ -n "$choice" ] || has_tty || return 0
	# Only where Paseo is installed, PIBOLT_PASEO=yes too: one set for every machine leaves no Paseo home where there is none.
	if [ ! -d "${PASEO_HOME:-$HOME/.paseo}" ] && ! command -v paseo >/dev/null 2>&1; then
		[ -z "$choice" ] || printf '  %sPIBOLT_PASEO is yes, and Paseo is not installed here: nothing added to it%s\n' "$dim" "$reset"
		return 0
	fi
	config="${PASEO_HOME:-$HOME/.paseo}/config.json"
	if [ -z "$choice" ]; then
		ask '\nAdd Pi-Bolt as a Paseo provider in %s? [Y/n] ' "$(tilde "$config")"
		case "$answer" in n | N | no | NO) return 0 ;; esac
	fi
	# (What the script says is what it did: an exit status alone is not taken for it, as in verify_signature.)
	paseo_status=0
	out=$(register_paseo "$config" 2>&1) || paseo_status=$?
	said=$(printf '%s\n' "$out" | tail -n 1)
	case "$paseo_status:$said" in
	0:added) printf '  %s%s%s added Pi-Bolt to Paseo (%s): run %spaseo reload%s to use it\n' "$green" "$CHECK" "$reset" "$(tilde "$config")" "$bold" "$reset" ;;
	0:kept) printf '  %sPaseo already has a pi-bolt provider: left unchanged%s\n' "$dim" "$reset" ;;
	"0:missing "*)
		printf '  %sPaseo already has a pi-bolt provider, left unchanged: it runs %s, which is not there; change its command to %s%s\n' \
			"$red" "${said#missing }" "$installed_command" "$reset"
		;;
	*)
		printf '  %scould not add Pi-Bolt to Paseo (Pi-Bolt itself is installed): %s%s\n' "$red" "${said:-no answer}" "$reset"
		printf '  %sConfigure Paseo manually: https://github.com/opensec-git/Pi-Bolt#paseo%s\n' "$dim" "$reset"
		;;
	esac
}

offer_start() {
	[ -t 1 ] && has_tty && [ "${PIBOLT_NO_START:-0}" != 1 ] || return 0
	ask '\nStart pi-bolt now? [Y/n] '
	case "$answer" in
	n | N | no | NO) return 0 ;;
	esac
	printf '\n'
	# On the terminal's own device (/dev/ttys003), not /dev/tty: on macOS a file opened as /dev/tty cannot be watched with
	# kqueue, and Pi-Bolt (Bun) could not read its keys from it.
	terminal=/dev/tty
	name=$(ps -o tty= -p $$ 2>/dev/null | tr -d ' ')
	case "$name" in "" | "?" | "??") ;; *) [ -c "/dev/$name" ] && terminal="/dev/$name" ;; esac
	exec "$build_command" <"$terminal"
}

# --- Linux on ARM64, and Termux ---------------------------------------------------------------------------------------

is_arm64() { case "$(uname -m)" in aarch64 | arm64) return 0 ;; *) return 1 ;; esac; }
# (ldd is musl's own on a musl system, and says so; glibc's prints its version.)
is_musl() { case "$(ldd --version 2>&1 || true)" in *musl*) return 0 ;; *) return 1 ;; esac; }

# Termux, the Linux environment of Android: TERMUX_VERSION is set in its shells, and its prefix is where it always is.
is_termux() {
	[ "$(uname -s)" = Linux ] && [ -n "${PREFIX:-}" ] || return 1
	[ -n "${TERMUX_VERSION:-}" ] && return 0
	case "${PREFIX:-}" in */com.termux/files/usr) return 0 ;; esac
	return 1
}

# Entry inside the package, also used when a Linux package lacks its read-ahead helper.
command_of_build() { if [ -n "$TERMUX" ]; then printf pi-termux; else printf pi; fi; }

# A stable command outside the package directory that update and rollback swap.
write_linux_start_command() (
	dir=$(printf '%s' "$INSTALL/$NAME" | sed "s/'/'\\\\''/g")
	tmp=$(mktemp "$INSTALL/.$NAME.start.XXXXXX") || exit 1
	trap 'rm -f "$tmp"' EXIT
	{
		printf "#!/bin/sh\ndir='%s'\n" "$dir"
		printf '%s\n' 'if [ -x "$dir/pi-start" ]; then exec "$dir/pi-start" "$@"; fi' 'exec "$dir/pi" "$@"'
	} >"$tmp" && chmod 755 "$tmp" && mv -f "$tmp" "$INSTALL/$NAME.start"
)

# Pi-Bolt is a glibc program. Android's libc is another (bionic), so in Termux it runs with Termux's glibc (the packages of
# glibc-repo): its loader is set as the executable's (set_interpreter), and what Termux's glibc reads from $PREFIX/glibc/etc
# that no package puts there is copied from Termux's own (the name servers and hosts). Termux's LD_PRELOAD is a library of
# Android's libc, which glibc's loader cannot load: the Pi-Bolt this installs is started without it (and so is every check of
# it below), and gives it back to the programs it starts.
setup_termux() {
	LOADER="$PREFIX/glibc/lib/ld-linux-aarch64.so.1"
	if [ ! -e "$LOADER" ]; then
		printf "%sTermux's glibc is needed.%s Pi-Bolt is a glibc program, and Termux runs it with its glibc packages:\n\n" "$bold" "$reset"
		printf '  pkg install glibc-repo && pkg install glibc\n\n'
		if has_tty; then
			ask 'Install them now? [Y/n] '
			case "$answer" in n | N | no | NO) fail "Pi-Bolt needs Termux's glibc: install it with the command above, then run this again" ;; esac
		fi
		# (A package list fetched before glibc-repo was added, or never, does not have it: fetched again first.)
		apt-get update >/dev/null 2>&1 || true
		if ! apt-cache show glibc-repo >/dev/null 2>&1; then
			# Termux from Google Play installs from termux.net, which has no glibc packages.
			if [ "${TERMUX_APK_RELEASE:-}" = GOOGLE_PLAY_STORE ] ||
				grep -qs 'termux\.net' "$PREFIX/etc/apt/sources.list" "$PREFIX"/etc/apt/sources.list.d/*.list; then
				fail "Termux from Google Play has no glibc packages, which Pi-Bolt needs. Install Termux from F-Droid (https://f-droid.org/packages/com.termux/) or from GitHub (https://github.com/termux/termux-app/releases), then run this again"
			fi
			fail "Termux's package repository has no glibc-repo: choose another mirror with termux-change-repo, then run this again"
		fi
		{ pkg install -y glibc-repo && pkg install -y glibc; } || fail "could not install Termux's glibc"
		[ -e "$LOADER" ] || fail "Termux's glibc is installed, but $LOADER is not there"
		printf '\n'
	fi
	for file in resolv.conf hosts; do
		if [ ! -e "$PREFIX/glibc/etc/$file" ] && [ -e "$PREFIX/etc/$file" ]; then
			{ mkdir -p "$PREFIX/glibc/etc" && cp "$PREFIX/etc/$file" "$PREFIX/glibc/etc/$file"; } ||
				fail "could not copy $PREFIX/etc/$file to $PREFIX/glibc/etc"
		fi
	done
	if [ -n "${LD_PRELOAD+x}" ]; then
		export PIBOLT_TERMUX_LD_PRELOAD="$LD_PRELOAD"
		unset LD_PRELOAD
	fi
}

# set_interpreter FILE LOADER: writes LOADER over the path of FILE's loader (its ELF PT_INTERP), which the Linux ARM64 build has
# room for: nothing else in the file changes or moves.
set_interpreter() {
	# (A 64-bit little-endian ELF file: e_phnum (byte 56) program headers of e_phentsize (54) bytes each at e_phoff (32). PT_INTERP
	# is type 3, with its p_offset at byte 8 of its header and its p_filesz at 32.)
	where=$(od -An -v -tu1 -N 4096 "$1" | awk '
		function le(at, size,   value, i) { value = 0; for (i = size - 1; i >= 0; i--) value = value * 256 + b[at + i]; return value }
		{ for (i = 1; i <= NF; i++) b[n++] = $i }
		END {
			if (b[0] != 127 || b[1] != 69 || b[2] != 76 || b[3] != 70 || b[4] != 2 || b[5] != 1) exit 1
			phoff = le(32, 8); size = le(54, 2); count = le(56, 2)
			for (k = 0; k < count; k++) {
				at = phoff + k * size
				if (at + 40 > n) exit 1
				if (le(at, 4) == 3) { print le(at + 8, 8), le(at + 32, 8); exit 0 }
			}
			exit 1
		}') || return 1
	offset=${where% *} room=${where#* }
	length=$(printf '%s' "$2" | wc -c | tr -d ' ')
	[ "$length" -lt "$room" ] || return 1
	{ printf '%s' "$2"; head -c "$((room - length))" /dev/zero; } | dd of="$1" bs=1 seek="$offset" conv=notrunc 2>/dev/null
}

# write_termux_launcher FILE DIR: the command that starts DIR/pi in Termux: without Termux's LD_PRELOAD (kept for the programs Pi
# starts, in PIBOLT_TERMUX_LD_PRELOAD), and in Android's time zone, which glibc does not find by itself.
write_termux_launcher() {
	# (The folder in single quotes, each of its own as '\'': it is the user's choice, and may have any character.)
	dir=$(printf '%s' "$2" | sed "s/'/'\\\\''/g")
	cat >"$1" <<EOF
#!$PREFIX/bin/sh
# Pi-Bolt in Termux, written by its installer (install.sh).
if [ -n "\${LD_PRELOAD+x}" ]; then export PIBOLT_TERMUX_LD_PRELOAD="\$LD_PRELOAD"; unset LD_PRELOAD; fi
if [ -z "\${TZ:-}" ]; then TZ=\$(getprop persist.sys.timezone 2>/dev/null) || TZ=""; if [ -n "\$TZ" ]; then export TZ; else unset TZ; fi; fi
# HTTP keep-alive for multi-turn and multi-subagent sessions, as pi-start sets it elsewhere on Linux (what the user set is kept).
export BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT="\${BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT:-60}" BUN_CONFIG_MAX_HTTP_REQUESTS="\${BUN_CONFIG_MAX_HTTP_REQUESTS:-512}"
exec '$dir/pi' "\$@"
EOF
	chmod 755 "$1"
}

main "$@"
