#!/bin/bash
# aotbuild.sh RUNTIME SRC NAME [ARGS...]: compile SRC ahead of time as scripts/build-pi.sh compiles Pi (JIT off, loop splitting,
# immutable intrinsics), with the function order of one run with ARGS, into ./NAME; ./NAME-bytecode is the same program
# without the image, which the runtime runs with its JIT. Linux only: on macOS a program needs build-pi.sh's launcher to be at
# the address its static heap expects. Prints "[aot] image registered: true" when ./NAME runs its compiled code.
set -e
BUN="$1"; src="$2"; out="$3"; shift 3
plat=$( [ "$(uname)" = Darwin ] && echo darwin-arm64 || echo linux-x64 )
"$BUN" build --compile --bytecode --format=esm --target="bun-$plat" "$src" --outfile "$out-bytecode" >/dev/null 2>&1
rm -f "$PWD/$out.order"; BUN_BYTECODE_ORDER_OUT="$PWD/$out.order" "$PWD/$out-bytecode" "$@" >/dev/null 2>&1 || true
env BUN_JSC_useAOTLoopSplitting=1 BUN_JSC_aotLoopSplittingPolicy=5 BUN_JSC_useImmutableIntrinsics=1 BUN_AOT_JIT=0 BUN_JSC_useJIT=0 BUN_STATIC_HEAP=1 BUN_AOT=1 BUN_JSC_omitBytecodeFromStaticHeap=1 \
	"$BUN" build --compile --bytecode --format=esm --target="bun-$plat" --bytecode-order="$PWD/$out.order" "$src" --outfile "$out" 2>&1 | grep -v "^AOT" | tail -1
BUN_STATIC_HEAP_VERBOSE=1 "$PWD/$out" "$@" 2>&1 >/dev/null | grep -m1 "image registered"
