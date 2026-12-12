#!/usr/bin/env bash
# Puts the call logger (sysl.c) into a copy of a macOS build: its libsystem/libSystem.B.dylib, which re-exports the system's
# libraries, is rebuilt with sysl.c in it. dyld applies an image's interposing when it is loaded at launch, and the copy keeps
# the executable at its linked address, which DYLD_INSERT_LIBRARIES does not (it runs from bytecode then).
#
# Usage: bench/startup/sysl-shim.sh BUILD COPY      then: SYSL_OUT=FILE [SYSL_EXIT_AT=N] COPY/pi ...
#   SYSL_OUT      the log: one line per call (main thread's instruction count, main thread or not, call)
#   SYSL_EXIT_AT  _exit(0) at the Nth logged call: the process's instructions up to that point (icount.py)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
build="$1"; copy="$2"
rm -rf "$copy"
cp -c -R "$build" "$copy" 2>/dev/null || cp -R "$build" "$copy"
lib="$copy/libsystem"
reexports=()
for name in libsystem_c libsystem_m libsystem_kernel libsystem_platform libsystem_pthread; do
	reexports+=("-Wl,-reexport_library,$lib/fallback/$name.dylib")
done
xcrun clang -arch arm64 -mmacosx-version-min=13.0 -O2 -dynamiclib "$here/sysl.c" -o "$lib/libSystem.B.dylib" \
	-install_name @rpath/libSystem.B.dylib "${reexports[@]}" "-Wl,-reexport_library,$(xcrun --show-sdk-path)/usr/lib/libSystem.tbd" \
	-Wl,-rpath,/usr/lib/system -Wl,-rpath,@loader_path/fallback 2>&1 | grep -v "warning:" || true
echo "$copy/pi logs to \$SYSL_OUT"
