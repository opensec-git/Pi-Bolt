#!/usr/bin/env bash
# Records which of the runtime's functions Pi enters, in the order it first enters them, from sessions of a Pi-Bolt build
# (bench/orderfile_session.py: Pi started, a headless prompt, a TUI session, against the local fake model). scripts/build-runtime.sh
# lays those functions out first in the runtime's code (a linker order file), so that Pi touches fewer of its pages. The list is
# of names: it holds from one build of the runtime to the next, and is made again when what Pi runs has changed much.
# Usage: scripts/train-runtime-hints.sh [--pi BUILD]   BUILD: a Pi-Bolt build made with the runtime in .work (default out/pi-bolt)
source "$(dirname "$0")/lib/common.sh"
BUILD="$PIBOLT_ROOT/out/pi-bolt"
while [ $# -gt 0 ]; do
	case "$1" in
	--pi) BUILD="$(abspath "$2")"; shift ;;
	*) die "unknown option $1" ;;
	esac
	shift
done
need bun; need python3
BUN_SRC="$PIBOLT_WORK/bun"
BUILD_DIR="build/pibolt-release"
if [ -x "$BUN_SRC/build/pibolt-pgo-use/bun-profile" ]; then
	if [ "$PIBOLT_OS" = darwin ] || cmp -s "$BUN_SRC/build/pibolt-pgo-use/bun" "$(runtime_bun)"; then
		BUILD_DIR="build/pibolt-pgo-use"
	fi
fi
[ -x "$BUN_SRC/$BUILD_DIR/bun-profile" ] || die "no $BUN_SRC/$BUILD_DIR/bun-profile: run scripts/build-runtime.sh"
EXE="$BUILD/pi"; [ "$PIBOLT_OS" = darwin ] && [ -x "$BUILD/pi-bin" ] && EXE="$BUILD/pi-bin" # (legacy macOS launcher)
[ -x "$EXE" ] || die "no Pi-Bolt build at $BUILD: run scripts/build-pi.sh"
# On macOS, build-runtime.sh patches .work/runtime/bun with install_name_tool + codesign, so byte-comparing it against
# $BUN_SRC/$BUILD_DIR/bun would always fail.
if [ "$PIBOLT_OS" != darwin ]; then
	cmp -s "$BUN_SRC/$BUILD_DIR/bun" "$(runtime_bun)" || die "$BUILD's runtime is not the one in $BUN_SRC/$BUILD_DIR: build Pi again"
fi
OUT="$PIBOLT_ROOT/profiles/runtime-$PIBOLT_PLATFORM.hints"
log "tracing sessions of $EXE -> $OUT"
(cd "$BUN_SRC" && bun scripts/orderfile/hints.ts --build-dir="$BUILD_DIR" --exe="$EXE" --out="$OUT" \
	-- python3 "$PIBOLT_ROOT/bench/orderfile_session.py" '{}')
