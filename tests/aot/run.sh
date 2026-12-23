#!/usr/bin/env bash
# Correctness tests for the ahead-of-time engine. Each program is compiled ahead of time across JIT-on, JIT-off, compact
# (outside-loop/generic copies), and—when supported by the runtime—hot-loops (useAOTInlineFastPathsInHotLoops +
# useAOTInlineFastPathsInLoops=1 + aotColdLoopSplittingPolicy=3), and must print exactly what stock Bun prints running source.
#
# Usage: tests/aot/run.sh [test.mjs...]      (default: every test)
# Environment: PIBOLT_BUN (the Pi-Bolt runtime), PIBOLT_STABLE_BUN (the reference; default `bun`),
#              AOT_BUILD_ENV (extra variables for the compile step, e.g. "BUN_JSC_useAOTLoopSplitting=0"),
#              PIBOLT_RUNTIME_OLDER (the runtime is an older engine: tests of what this tree's engine does are skipped)
source "$(dirname "$0")/../../scripts/lib/common.sh"
set +e

BUN="$(runtime_bun)"
STABLE="${PIBOLT_STABLE_BUN:-bun}"
need "$STABLE"
cd "$(dirname "$0")" || exit 1
OUT="$PIBOLT_WORK/tests/aot"
mkdir -p "$OUT"

tests=("$@")
[ ${#tests[@]} -eq 0 ] && tests=(liveness.mjs mapset.mjs realms.mjs workers.mjs workers-many.mjs spread-loops.mjs number-encoding.mjs helper-calls.mjs callbacks.mjs methods.mjs dictionaries.mjs variables.mjs polymorphic.mjs strings.mjs unicode-regexps.mjs builtins.mjs declined.mjs deferred-builtins.mjs wide-constants.mjs intl-locales.mjs edge-cases.mjs sort-comparators.mjs json-stringify.mjs json-edges.mjs await-order.mjs string-or-array.mjs deferred-namespace.mjs loop-bounds.mjs string-scans.mjs string-index.mjs regexp-first-characters.mjs template-literals.mjs typed-array-length.mjs regexp-last-index.mjs regexp-strings.mjs)

# Bun 1.5+ uses first-class `--aot` instead of 1.4.x `BUN_STATIC_HEAP=1 BUN_AOT=1` env vars.
bun_ver="$("$BUN" --version 2>/dev/null || echo 0.0.0)"
bun_maj="${bun_ver%%.*}"
bun_rest="${bun_ver#*.}"
bun_min="${bun_rest%%.*}"
if [ "${bun_maj:-0}" -gt 1 ] || { [ "${bun_maj:-0}" -eq 1 ] && [ "${bun_min:-0}" -ge 5 ]; }; then
	status=0
	for t in "${tests[@]}"; do
		name=${t%.mjs}
		if [ "$name" = realms ] || [ "$name" = declined ] || [ "$name" = workers-many ]; then
			echo "SKIP $name: 1.4.x static-heap / ShadowRealm test (not applicable to Bun 1.5+ --aot)"
			continue
		fi
		extra=()
		[ "$name" = workers ] && extra=(workers-entry.mjs)
		"$STABLE" "$t" >"$OUT/$name.expected" 2>&1
		expected_code=$?
		for mode in aot jit; do
			if [ "$mode" = aot ] && { [ "$name" = typed-array-length ] || [ "$name" = regexp-strings ] || [ "$name" = string-index ]; }; then
				echo "SKIP $name (aot): mutates frozen builtin prototype (disallowed under Bun 1.5+ --aot)"
				continue
			fi
			build_flags=(--compile --format=esm --target="bun-$PIBOLT_PLATFORM")
			if [ "$mode" = aot ]; then
				build_flags+=(--aot)
			else
				build_flags+=(--bytecode)
			fi
			rm -f "$OUT/$name-$mode"
			"$BUN" build "${build_flags[@]}" "$t" "${extra[@]}" --outfile "$OUT/$name-$mode" >"$OUT/$name-$mode.build" 2>&1
			built=$?
			BUN_AOT_VERBOSE=1 "$OUT/$name-$mode" >"$OUT/$name.$mode" 2>"$OUT/$name.$mode.err"
			code=$?
			expected=$(cat "$OUT/$name.expected")
			actual=$(cat "$OUT/$name.$mode")
			used=1
			if [ "$mode" = aot ] && ! grep -q '^\[aot\] image:' "$OUT/$name.$mode.err"; then
				used=0
			fi
			if [ "$built" = 0 ] && [ "$code" = "$expected_code" ] && [ "$used" = 1 ] && [ "$expected" = "$actual" ]; then
				echo "PASS $name ($mode)"
			else
				echo "FAIL $name ($mode): build exit $built, exit $code (expected $expected_code), compiled code used: $([ "$used" = 1 ] && echo yes || echo no)"
				diff <(echo "$expected") <(echo "$actual") | head -5
				tail -5 "$OUT/$name-$mode.build" | cut -c1-300
				tail -3 "$OUT/$name.$mode.err" | cut -c1-300
				status=1
			fi
		done
	done
	exit $status
fi

modes=(jit-on jit-off compact)
if env BUN_JSC_useAOTInlineFastPathsInHotLoops=1 BUN_JSC_useAOTInlineFastPathsInLoops=1 BUN_JSC_aotColdLoopSplittingPolicy=3 "$BUN" -e "1" >/dev/null 2>&1; then
	modes+=(hot-loops)
else
	echo "SKIP hot-loops mode: runtime does not support useAOTInlineFastPathsInHotLoops"
fi

status=0
for t in "${tests[@]}"; do
	name=${t%.mjs}
	# Of this tree's engine: the 14th worker of an older one ends the process, and an older one gives a built-in's namespace in a
	# module loaded later as a plain object.
	if { [ "$name" = workers-many ] || [ "$name" = deferred-namespace ]; } && runtime_is_older "$BUN"; then
		echo "SKIP $name: the runtime is an older engine than this tree's"
		continue
	fi
	extra=(); own=""
	[ "$name" = realms ] && extra=(realms-mod.mjs)
	[ "$name" = workers ] && extra=(workers-entry.mjs)
	[ "$name" = workers-many ] && extra=(workers-many-entry.mjs)
	"$STABLE" "$t" >"$OUT/$name.expected" 2>&1
	expected_code=$?
	# A plain bytecode build, run once, records the order functions are first called in: the AOT build lays code out by it.
	"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" "$t" "${extra[@]}" --outfile "$OUT/$name-bytecode" >/dev/null 2>&1
	rm -f "$OUT/$name.order"
	BUN_BYTECODE_ORDER_OUT="$OUT/$name.order" "$OUT/$name-bytecode" >/dev/null 2>&1
	if [ "$name" = declined ]; then
		# Every function named `declined` is declined, as the compiler declines one it cannot compile. The build stops and says
		# which and why; told to go on, it builds a program whose compiled code calls them like any value.
		own="BUN_JSC_aotDeclineFunctionsNamed=declined BUN_JSC_allowAOTDeclinedFunctions=1"
		# shellcheck disable=SC2086 # AOT_BUILD_ENV is a list of words
		stopped=$(env BUN_JSC_aotDeclineFunctionsNamed=declined BUN_JSC_useAOTLoopSplitting=1 BUN_JSC_aotLoopSplittingPolicy=5 BUN_JSC_useImmutableIntrinsics=1 ${AOT_BUILD_ENV:-} BUN_AOT_JIT=0 BUN_JSC_useJIT=0 \
			BUN_STATIC_HEAP=1 BUN_AOT=1 BUN_JSC_omitBytecodeFromStaticHeap=1 BUN_ENABLE_CRASH_REPORTING=0 \
			"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" --bytecode-order="$OUT/$name.order" "$t" --outfile "$OUT/$name-stopped" 2>&1)
		code=$?
		if [ $code = 1 ] && grep -q 'the function .declined. .*cannot be compiled ahead of time' <<<"$stopped" && ! grep -qi "panic\|crashed" <<<"$stopped"; then
			echo "PASS $name (the build stops)"
		else
			echo "FAIL $name (the build stops): exit $code"
			tail -3 <<<"$stopped" | cut -c1-200
			status=1
		fi
	fi
	for mode in "${modes[@]}"; do
		mode_env=()
		[ "$mode" != jit-on ] && mode_env+=(BUN_AOT_JIT=0)
		[ "$mode" = compact ] && mode_env+=(BUN_JSC_useAOTInlineFastPathsInLoops=0)
		[ "$mode" = hot-loops ] && mode_env+=(BUN_JSC_useAOTInlineFastPathsInLoops=1 BUN_JSC_useAOTInlineFastPathsInHotLoops=1 BUN_JSC_aotColdLoopSplittingPolicy=3)
		rm -f "$OUT/$name-$mode"
		# shellcheck disable=SC2086 # AOT_BUILD_ENV and own are lists of words
		env BUN_JSC_useAOTLoopSplitting=1 BUN_JSC_aotLoopSplittingPolicy=5 BUN_JSC_useImmutableIntrinsics=1 $own ${AOT_BUILD_ENV:-} "${mode_env[@]}" BUN_JSC_useJIT=0 BUN_STATIC_HEAP=1 BUN_AOT=1 \
			BUN_JSC_omitBytecodeFromStaticHeap=1 \
			"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" --bytecode-order="$OUT/$name.order" \
			"$t" "${extra[@]}" --outfile "$OUT/$name-$mode" >"$OUT/$name-$mode.build" 2>&1
		built=$?
		BUN_STATIC_HEAP_VERBOSE=1 "$OUT/$name-$mode" >"$OUT/$name.$mode" 2>"$OUT/$name.$mode.err"
		code=$?
		used=$(grep -c "image registered: true" "$OUT/$name.$mode.err")
		expected=$(cat "$OUT/$name.expected")
		actual=$(cat "$OUT/$name.$mode")
		# The realms test also prints memory figures, which differ by design: compare the first column only.
		if [ "$name" = realms ]; then
			expected=$(cut -d' ' -f1 <<<"$expected")
			actual=$(cut -d' ' -f1 <<<"$actual")
		fi
		if [ "$built" = 0 ] && [ "$code" = "$expected_code" ] && [ "$used" = 1 ] && [ "$expected" = "$actual" ]; then
			echo "PASS $name ($mode)"
		else
			echo "FAIL $name ($mode): exit $code (expected $expected_code), compiled code used: $([ "$used" = 1 ] && echo yes || echo no)"
			diff <(echo "$expected") <(echo "$actual") | head -5
			# (What the build said, and the program's errors: the reason is usually there.)
			echo "  build exit $built; its last lines:"
			tail -8 "$OUT/$name-$mode.build" | cut -c1-300
			tail -3 "$OUT/$name.$mode.err" | cut -c1-300
			status=1
		fi
		# More workers than the static region has blocks for: those without one ran without the static heap (and the process did
		# not abort, as it once did at the 14th).
		if [ "$name" = workers-many ] && [ "$mode" != jit-on ]; then
			if grep -q "no room for another realm's block" "$OUT/$name.$mode.err"; then
				echo "PASS $name ($mode, workers without a block)"
			else
				echo "FAIL $name ($mode): no worker ran without a block"
				status=1
			fi
		fi
		if [ "$name" = workers ] && [ "$mode" = jit-off ]; then
			if BUN_AOT=0 BUN_STATIC_HEAP_VERBOSE=1 "$OUT/$name-$mode" >"$OUT/$name.fallback" 2>"$OUT/$name.fallback.err" &&
				cmp -s "$OUT/$name.expected" "$OUT/$name.fallback" && ! grep -q 'image registered: true' "$OUT/$name.fallback.err"; then
				echo "PASS $name (bytecode fallback)"
			else
				echo "FAIL $name (bytecode fallback)"
				cat "$OUT/$name.fallback.err"
				status=1
			fi
			# CI can run this suite with an older released compiler. Its graph stores separate copies.
			stamp="$(dirname "$BUN")/RUNTIME_STAMP"
			if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" = "$("$PIBOLT_ROOT/scripts/runtime-stamp.sh" ${PIBOLT_LIBC:+"$PIBOLT_LIBC"})" ]; then
				python3 check-shared-bytecode.py "$OUT/$name-$mode" || status=1
			fi
		fi
	done
done
exit $status
