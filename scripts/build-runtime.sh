#!/usr/bin/env bash
# Builds the Pi-Bolt runtime: Bun on the patched WebKit (JavaScriptCore with the ahead-of-time compiler), LTO, release flags.
# With a sysroot (scripts/toolchain/make-sysroot.sh) the result needs only glibc 2.17 and carries its own ICU, like official Bun.
# Usage: scripts/build-runtime.sh [--native] [--lto on|off] [--pgo-generate DIR | --pgo-use FILE | --pgo off] [-jN]
#   --native     link against the host's libc and ICU instead (faster to set up, but the binary only runs on systems like
#                this one). On macOS there is no sysroot: the build uses Xcode's SDK, for macOS 13 and later.
#   --lto off    no link-time optimization: a faster build that needs less memory, for working on the engine
#   --pgo-generate DIR
#                instrument WebKit/Bun with LLVM IR PGO to write raw profiles under DIR (stage 1)
#   --pgo-use FILE
#                optimize WebKit/Bun with merged LLVM IR PGO profile FILE (stage 2). Without it, the platform's recorded
#                profile is used when there is one (profiles/runtime-<platform>.profdata.xz, from scripts/train-runtime-pgo.sh)
#   --pgo off    no profile, recorded or given
#   -jN          jobs at once (default: Bun's build, one per core)
# Needs: the sources (scripts/fetch-sources.sh), clang/LLVM, cmake, ninja, rust (cargo), bun. A long build: WebKit and Bun from
# source, with LTO.
source "$(dirname "$0")/lib/common.sh"
need bun; need cmake; need cargo

NATIVE=; LTO=on; JOBS=(); PGO_GEN=; PGO_USE=; PGO=auto
while [ $# -gt 0 ]; do
	case "$1" in
	--native) NATIVE=1 ;;
	--lto) LTO="$2"; shift ;;
	--pgo-generate) PGO_GEN="$2"; shift ;;
	--pgo-use) PGO_USE="$2"; shift ;;
	--pgo) PGO="$2"; shift ;;
	-j*) JOBS=("$1") ;;
	*) die "unknown option $1" ;;
	esac
	shift
done
[ -z "$PGO_GEN" ] || [ -z "$PGO_USE" ] || die "--pgo-generate and --pgo-use are mutually exclusive"
[ "$PGO" = auto ] || [ "$PGO" = off ] || die "--pgo takes off"
[ "$PIBOLT_OS" = darwin ] && NATIVE=1
WEBKIT="$PIBOLT_WORK/webkit"; BUN_SRC="$PIBOLT_WORK/bun"
[ -d "$WEBKIT/.git" ] && [ -d "$BUN_SRC/.git" ] || die "sources missing: run scripts/fetch-sources.sh first"

SYSROOT="${LINUX_GLIBC_SYSROOT:-$PIBOLT_ROOT/.toolchain/sysroot-glibc}"
if [ -z "$NATIVE" ]; then
	[ -f "$SYSROOT/usr/lib/libicuuc.a" ] || die "no sysroot at $SYSROOT: run scripts/toolchain/make-sysroot.sh (or pass --native)"
	export LINUX_GLIBC_SYSROOT="$SYSROOT"
fi

# The runtime's recorded profile (scripts/train-runtime-pgo.sh), unless one is given or none is wanted. Code that changed since
# it was recorded is built as without one. The unpacked profile is named by its contents: the compiler reads it by path, so a
# new profile under the same path would leave what was built with the previous one as it was, in a build directory used again.
PROFILE="$PIBOLT_ROOT/profiles/runtime-$PIBOLT_PLATFORM.profdata.xz"
if [ -z "$PGO_GEN" ] && [ -z "$PGO_USE" ] && [ "$PGO" = auto ] && [ "$LTO" = on ] && [ -f "$PROFILE" ]; then
	need xz
	mkdir -p "$PIBOLT_WORK"
	PGO_USE="$PIBOLT_WORK/runtime-$(sha256 "$PROFILE" | cut -c1-16).profdata"
	if [ ! -f "$PGO_USE" ]; then
		rm -f "$PIBOLT_WORK"/runtime*.profdata
		xz -dc "$PROFILE" >"$PGO_USE.tmp" && mv "$PGO_USE.tmp" "$PGO_USE"
	fi
	log "profile-guided: $PROFILE"
fi
[ "$PGO" = off ] && [ -n "$PGO_USE" ] && die "--pgo off and --pgo-use are mutually exclusive"

BUILD_DIR="build/pibolt-release"; [ "$LTO" = off ] && BUILD_DIR="build/pibolt-release-nolto"
[ -n "$PGO_GEN" ] && BUILD_DIR="build/pibolt-pgo-gen"
[ -n "$PGO_USE" ] && BUILD_DIR="build/pibolt-pgo-use"
EXTRA=()
# Bun's own floor for macOS. Without it, a local build targets the SDK's version (this machine's macOS).
[ "$PIBOLT_OS" = darwin ] && EXTRA+=(--osx-deployment-target=13.0)
[ -n "$PGO_GEN" ] && PGO_GEN="$(abspath "$PGO_GEN")"
[ -n "$PGO_USE" ] && PGO_USE="$(abspath "$PGO_USE")"
[ -n "$PGO_GEN" ] && EXTRA+=("--pgo-generate=$PGO_GEN")
[ -n "$PGO_USE" ] && EXTRA+=("--pgo-use=$PGO_USE")
# Bun 1.5.0+ supports --trimmable for compile-time feature trimming (`compile.trim`) on release LTO builds.
if [ "$LTO" = on ] && [ -z "$PGO_GEN" ] && grep -q 'trimmable' "$BUN_SRC/scripts/build/config.ts" 2>/dev/null; then
	EXTRA+=(--trimmable=on)
fi
build() { (cd "$BUN_SRC" && BUN_WEBKIT_PATH="$WEBKIT" bun scripts/build.ts --profile=release-local --lto="$LTO" --build-dir="$BUILD_DIR" "${EXTRA[@]}" "${JOBS[@]}"); }
log "building the runtime in $BUN_SRC/$BUILD_DIR (WebKit from $WEBKIT)"
build
# The functions that start Pi, and those it runs most, laid out together at the front of the code (a linker order file: ld64's
# -order_file, lld's --symbol-ordering-file), so that Pi touches fewer of its pages: what Pi runs, traced in sessions of it
# (profiles/runtime-<platform>.hints, from scripts/train-runtime-hints.sh), then what Bun's own workloads run. The order is made
# with the build just done, and the runtime linked again with it when it changed. The hints are function names, so another
# platform's serve when this one has none. Linux x86-64 uses the macOS hints: pi --version 12.45 ms of CPU without an order
# file, 12.25 with hints traced on Linux (3 processes), 11.87 with the macOS ones (0.7.3, interleaved runs).
HINTS="$PIBOLT_ROOT/profiles/runtime-$PIBOLT_PLATFORM.hints"
[ -f "$HINTS" ] || HINTS="$PIBOLT_ROOT/profiles/runtime-darwin-arm64.hints"
if [ -z "$PGO_GEN" ] && [ -f "$HINTS" ]; then
	ORDER="$BUN_SRC/$BUILD_DIR/linker.order"
	log "a linker order file from $HINTS"
	cp -p "$ORDER" "$ORDER.before"
	# (What it says of the hints, how many of their names this build still has, and of what it wrote.)
	(cd "$BUN_SRC" && bun scripts/orderfile/generate.ts --build-dir="$BUILD_DIR" --hints="$HINTS" | grep -E '^ *hints:|^wrote ')
	if cmp -s "$ORDER" "$ORDER.before"; then
		touch -r "$ORDER.before" "$ORDER" # (unchanged: nothing to link again)
	else
		log "linking the runtime again with its order file"
		build
	fi
	rm -f "$ORDER.before"
fi

if [ -n "$PGO_GEN" ]; then
	# Stage 1 instrumented binaries must not be installed to .work/runtime with a normal RUNTIME_STAMP,
	# or a subsequent scripts/build-pi.sh / scripts/package-release.sh would ship an instrumented runtime.
	PGO_GEN_OUT="$PIBOLT_WORK/runtime-pgo-gen"
	mkdir -p "$PGO_GEN_OUT"
	cp "$BUN_SRC/$BUILD_DIR/bun" "$PGO_GEN_OUT/bun"
	cp "$BUN_SRC/$BUILD_DIR/bun-profile" "$PGO_GEN_OUT/bun-profile" 2>/dev/null || true
	if [ "$PIBOLT_OS" = darwin ]; then
		install_name_tool -change /usr/lib/libSystem.B.dylib @rpath/libSystem.B.dylib \
			-add_rpath @executable_path/libsystem -add_rpath /usr/lib "$PGO_GEN_OUT/bun"
		codesign -s - -f -i bun "$PGO_GEN_OUT/bun"
	fi
	log "stage-1 instrumented runtime (not installed to $PIBOLT_WORK/runtime): $PGO_GEN_OUT/bun"
	exit 0
fi

mkdir -p "$PIBOLT_WORK/runtime"
cp "$BUN_SRC/$BUILD_DIR/bun" "$PIBOLT_WORK/runtime/bun"
cp "$BUN_SRC/$BUILD_DIR/bun-profile" "$PIBOLT_WORK/runtime/bun-profile" 2>/dev/null || true
# macOS: libSystem from @rpath, first @executable_path/libsystem, which scripts/build-pi.sh puts beside pi-bin (dyld then binds
# the runtime's libSystem imports in a fifth of the time: scripts/lib/darwin_libsystem.py), then /usr/lib, where it is
# otherwise loaded from as before.
if [ "$PIBOLT_OS" = darwin ]; then
	install_name_tool -change /usr/lib/libSystem.B.dylib @rpath/libSystem.B.dylib \
		-add_rpath @executable_path/libsystem -add_rpath /usr/lib "$PIBOLT_WORK/runtime/bun"
	codesign -s - -f -i bun "$PIBOLT_WORK/runtime/bun"
	if [ -f "$PIBOLT_WORK/runtime/bun-profile" ]; then
		if install_name_tool -change /usr/lib/libSystem.B.dylib @rpath/libSystem.B.dylib \
			-add_rpath @executable_path/libsystem -add_rpath /usr/lib "$PIBOLT_WORK/runtime/bun-profile" 2>/dev/null; then
			codesign -s - -f -i bun "$PIBOLT_WORK/runtime/bun-profile"
		fi
	fi
fi
# Which engine it is (scripts/build-pi.sh records it in the executables it builds, for `pi-bolt doctor`).
"$PIBOLT_ROOT/scripts/runtime-stamp.sh" >"$PIBOLT_WORK/runtime/RUNTIME_STAMP" 2>/dev/null || rm -f "$PIBOLT_WORK/runtime/RUNTIME_STAMP"
log "runtime: $PIBOLT_WORK/runtime/bun ($("$PIBOLT_WORK/runtime/bun" --version))"
