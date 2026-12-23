#!/usr/bin/env bash
# Records a training profile for a Pi version: which functions run and in which order (the executable lays them out together,
# so starting touches fewer pages), and the regular expressions Pi builds from strings at run time (compiled into the image like
# literals). A profile belongs to one Pi version and one entry point; scripts/build-pi.sh picks profiles/pi-<version> up.
# Usage: scripts/train-profile.sh [--pi DIR] [--plugins FILE] [--out DIR] [--with DIR]
#   --plugins FILE    train the build that has these extensions compiled in (scripts/build-pi.sh --plugins): give the profile its
#                     own --out, and pass it to build-pi.sh with --profile
#   --with DIR        merge in a profile this script recorded on another platform (with --out DIR there): what only that
#                     platform runs, and the regular expressions only it builds, go in this one too
source "$(dirname "$0")/lib/common.sh"
PI_DIR="$PIBOLT_PI"; PLUGINS=""; OUT=""; WITH=""
while [ $# -gt 0 ]; do
	case "$1" in
	--pi) PI_DIR="$2"; shift ;;
	--plugins) PLUGINS="$2"; shift ;;
	--out) OUT="$2"; shift ;;
	--with) WITH="$2"; shift ;;
	*) die "unknown option $1" ;;
	esac
	shift
done
BUN="$(runtime_bun)"
BUN_VER="$("$BUN" --version 2>/dev/null || echo 0.0.0)"
BUN_IS_150=""
if [ "$(printf '%s\n1.5.0\n' "${BUN_VER%%-*}" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = 1.5.0 ]; then
	BUN_IS_150=1
fi
AGENT="$(pi_agent_dir "$PI_DIR")"
VERSION="$(pi_version "$AGENT")"
OUT="$(abspath "${OUT:-$PIBOLT_ROOT/profiles/pi-$VERSION}")"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP" "$AGENT/.pibolt-plugins"' EXIT

if [ -n "$BUN_IS_150" ]; then
	log "building Bun $BUN_VER --aot-record-order executable of Pi $VERSION"
	mkdir -p "$OUT"
	EXTRA_BUILD=()
	[ -n "$PLUGINS" ] && EXTRA_BUILD+=(--plugins "$PLUGINS")
	PIBOLT_AOT_RECORD_ORDER=1 PIBOLT_BUN="$BUN" "$PIBOLT_ROOT/scripts/build-pi.sh" --pi "$PI_DIR" --out "$TMP/aot-rec" "${EXTRA_BUILD[@]}"
	EXE="$TMP/aot-rec/pi"
	log "recording AOT startup order (--version, headless, TUI)"
	# The regular expressions that those runs make and that have no code yet are added to the profile's list, if this runtime can
	# say which (an unknown option stops it).
	RECORD_REGEXPS=""
	if BUN_JSC_aotRecordRegExpsPath="$TMP/probe" "$BUN" -e 0 >/dev/null 2>&1; then RECORD_REGEXPS="$TMP/regexps.txt"; fi
	BUN_AOT_ORDER_OUT="$TMP/aot-version.order" "$EXE" --version </dev/null >/dev/null
	python3 -c '
import os, subprocess, sys, time
sys.path.insert(0, os.path.abspath("bench"))
from harness import DONE, MODEL_ARGS, PROMPT, Tty, fake_model, pi_env, pi_home, workdir
exe, headless_out, tui_out, regexps = sys.argv[1:5]
record = {"BUN_JSC_aotRecordRegExpsPath": regexps} if regexps else {}
with fake_model() as port, pi_home(port) as home, workdir() as cwd:
    env = pi_env(home, {"BUN_AOT_ORDER_OUT": headless_out, **record})
    subprocess.run([exe, "-p", PROMPT, "--no-session", *MODEL_ARGS], env=env, cwd=cwd, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
with fake_model() as port, pi_home(port) as home, workdir() as cwd:
    env = pi_env(home, {"BUN_AOT_ORDER_OUT": tui_out, **record})
    tty = Tty([exe, "--no-session", *MODEL_ARGS], env, cwd)
    deadline = time.perf_counter() + 180
    assert tty.wait_for("fake-model", 0, deadline), f"the TUI did not start: {tty.buf[-400:]!r}"
    tty.settle(0.2, deadline)
    for _ in range(3):
        start = len(tty.buf)
        tty.send(PROMPT.encode() + b"\r")
        assert tty.wait_for(DONE, start, deadline), "no answer"
        tty.settle(0.2, deadline)
    for command in (b"/hotkeys\r", b"\x1b", b"/session\r", b"\x1b", b"/model\r", b"\x1b"):
        tty.send(command)
        tty.settle(0.3, deadline)
    status, _ = tty.quit()
    assert status == 0, f"the TUI exited with {status}"
' "$EXE" "$TMP/aot-headless.order" "$TMP/aot-tui.order" "$RECORD_REGEXPS"
	cp "$TMP/aot-version.order" "$OUT/aot-version.order"
	cp "$TMP/aot-headless.order" "$OUT/aot-headless.order"
	cp "$TMP/aot-tui.order" "$OUT/aot-tui.order"
	if [ -s "$TMP/regexps.txt" ]; then
		[ -f "$OUT/regexps.txt" ] && cat "$OUT/regexps.txt" >>"$TMP/regexps.txt"
		LC_ALL=C sort -u "$TMP/regexps.txt" >"$TMP/regexps.sorted"
		cp "$TMP/regexps.sorted" "$OUT/regexps.txt"
	fi
	log "AOT order profile written to $OUT (aot-version.order, aot-headless.order, aot-tui.order)"
	exit 0
fi

ENTRY=""
[ -n "$PLUGINS" ] && ENTRY="$(stage_plugins "$AGENT" "$PLUGINS")"
mapfile -t ENTRIES < <(pi_entries "$AGENT" "$ENTRY")

# A function is named by its text, and splitting changes the text of what reaches into another chunk: a profile recorded on one
# kind of build names about a fifth of the functions the other kind runs first by names it does not have. So the sessions run on
# both: in one file (as scripts/build-pi.ps1 built Windows until Pi-Bolt 1.0.5) and split (scripts/build-pi.sh and
# scripts/build-pi.ps1). The one-file order goes first: merged the other way round, the one-file Windows build's `pi -p`
# measured 1-2 ms slower (macOS and Linux: the same either way).
PIBOLT_VERSION="$(<"$PIBOLT_ROOT/VERSION")"
BUILD_ARGS=(build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv --compile-autoload-package-json
	--target="bun-$PIBOLT_PLATFORM" --bytecode --format=esm
	--define "PIBOLT_BUILD=\"$PIBOLT_VERSION $PIBOLT_ARCH-native jit-off\""
	--define "PI_VERSION=\"$VERSION\"" --define "PI_BUN_BINARY=true" --define "PI_PLATFORM=\"$PIBOLT_OS\""
	--compile-exec-argv=--smol)
for kind in whole split; do
	log "a bytecode build of Pi $VERSION to train with ($kind)"
	mkdir -p "$TMP/$kind"
	args=("${BUILD_ARGS[@]}")
	[ "$kind" = split ] && args+=(--splitting)
	(cd "$AGENT" && "$BUN" "${args[@]}" "${ENTRIES[@]}" --outfile "$TMP/$kind/pi" >/dev/null)
	# (What the session opens that reads files from beside the executable: the themes the settings list.)
	mkdir -p "$TMP/$kind/theme" && cp "$AGENT"/src/modes/interactive/theme/*.json "$TMP/$kind/theme/"
	log "training sessions ($kind)"
	python3 "$PIBOLT_ROOT/scripts/lib/train_session.py" "$TMP/$kind/pi" "$TMP/$kind/bytecode.order" "$TMP/$kind/regexps.txt"
done
# The strings' order of the profile this one replaces goes first: scripts\train-heap.ps1 records it from the prebuilt heap, which
# is what a start touches, and a string is named by its text, so it still holds (the heap order is recorded again after this).
ORDERS=()
if [ -f "$OUT/bytecode.order" ]; then
	{ echo v2; grep '^S ' "$OUT/bytecode.order" || true; } >"$TMP/strings.order"
	ORDERS+=("$TMP/strings.order")
fi
mkdir -p "$OUT"
ORDERS+=("$TMP/whole/bytecode.order" "$TMP/split/bytecode.order")
REGEXPS=("$TMP/whole/regexps.txt" "$TMP/split/regexps.txt")
if [ -n "$WITH" ]; then
	[ -f "$WITH/bytecode.order" ] && [ -f "$WITH/regexps.txt" ] || die "--with: $WITH is not a profile (bytecode.order, regexps.txt)"
	ORDERS+=("$WITH/bytecode.order")
	REGEXPS+=("$WITH/regexps.txt")
fi
python3 "$PIBOLT_ROOT/scripts/lib/merge_orders.py" "${ORDERS[@]}" >"$TMP/bytecode.order"
# (In C order: a locale's collation would order the same lines differently on another machine.)
LC_ALL=C sort -u "${REGEXPS[@]}" >"$TMP/regexps.txt"
mv "$TMP/bytecode.order" "$OUT/bytecode.order"
mv "$TMP/regexps.txt" "$OUT/regexps.txt"
log "profile: $OUT ($(wc -l < "$OUT/regexps.txt") regular expressions)"
