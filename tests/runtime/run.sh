#!/usr/bin/env bash
# Tests of the Pi-Bolt runtime itself (the patched Bun), for what Pi and its extensions rely on:
#   stack       Error.captureStackTrace() and the default Error.prepareStackTrace on objects that are not Errors
#   keepalive   a connection waits in fetch's keep-alive pool for 4 seconds, or for as long as the server's Keep-Alive header
#               says less 2 seconds, and one that has waited longer is not used again: a connection that went dead while it
#               waited (no FIN, no RST) is not what the next request is written to
#   workdir     a compiled executable's embedded code resolves nothing in the directory it is started in, where a repository
#               could supply a package or a native module for it to run; absolute paths and built-in modules still resolve
#   builtins    in an executable built as Pi is (static heap, code compiled ahead of time), each built-in module is one object
#               however it is reached, its functions' source text is the module's own, what they throw is unchanged, and a
#               server's Date header is the time it answered; the same as from source
#   crash       a crash of the engine (an assertion that fails) prints the assertion's message and Bun's crash report and ends
#               the process with SIGABRT's status, also when signal-exit has a SIGABRT listener (Linux: the crash is made with an
#               address space limit); kill and process.kill() still reach the listener
#   realms      Linux: under an address space limit with room for the program, 48 workers at once run (those without a block
#               of the static region without the static heap) and the process does not abort
#   blob-parts  fetch() of a slice of a Blob made of other Blobs sends the slice, not the whole Blob
#   vm-cached-data  new vm.Script(source, { cachedData }) runs the data createCachedData() made, with the JIT on and off
#   compile-cache  an executable's module.enableCompileCache() makes the bytecode of a `// @bun` bundle from disk the second time
#               it loads the same text and takes it from the third; not for another text, and not from a corrupted entry
#   dev-tty     a program started as `program </dev/tty` reads the keys of its terminal (not on Windows)
#   write-stream  fs.WriteStream writes what is queued in one call, in order and at the right place, also after a part was written
#   delivery    fetch()'s deliveryInterval: parts of a streamed body are delivered together, the first, the end and failures at once
# Usage: tests/runtime/run.sh        Environment: PIBOLT_BUN (the runtime; default $PIBOLT_WORK/runtime/bun);
#   PIBOLT_RUNTIME_OLDER=1 skips workdir and delivery (CI, while the released runtime is an older engine)
source "$(dirname "$0")/../../scripts/lib/common.sh"
set +e
BUN="$(runtime_bun)"
cd "$(dirname "$0")" || exit 1
status=0
bun_ver="$("$BUN" --version 2>/dev/null || echo 0.0.0)"
bun_maj="${bun_ver%%.*}"
bun_rest="${bun_ver#*.}"
bun_min="${bun_rest%%.*}"
BUN_IS_15_PLUS=0
if [ "${bun_maj:-0}" -gt 1 ] || { [ "${bun_maj:-0}" -eq 1 ] && [ "${bun_min:-0}" -ge 5 ]; }; then
	BUN_IS_15_PLUS=1
fi
check() { # check NAME EXPECTED ACTUAL
	if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: expected '$2', got '$3'"; status=1; fi
}

if [ "$("$BUN" stack.mjs 2>&1)" = "$(cat stack.expected)" ]; then echo "PASS stack"; else echo "FAIL stack"; "$BUN" stack.mjs 2>&1 | diff stack.expected - | head -5; status=1; fi

if [ -n "${PIBOLT_RUNTIME_OLDER:-}" ]; then
	echo "SKIP workdir: the runtime is an older engine than this commit's"
else
workdir=$(mktemp -d)
# Built as Pi is (scripts/build-pi.sh): package.json files are read, so a planted package with a "main" would resolve too.
"$BUN" build --compile --compile-autoload-package-json workdir/app.mjs --outfile "$workdir/app" >/dev/null
mkdir -p "$workdir/repo/node_modules/planted" "$workdir/repo/node_modules/planted-pkg/lib"
echo 'module.exports = "PLANTED";' > "$workdir/repo/node_modules/planted/index.js"
echo '{"name": "planted-pkg", "main": "lib/main.mjs"}' > "$workdir/repo/node_modules/planted-pkg/package.json"
echo 'export default "PLANTED";' > "$workdir/repo/node_modules/planted-pkg/lib/main.mjs"
echo 'export default "absolute";' > "$workdir/repo/planted-file.mjs"
check "workdir: embedded code resolves nothing in the working directory" \
	"embedded=ok bare=not-found package=not-found relative=not-found require=not-found resolve=not-found paths=found builtin=function node-builtin=function absolute=absolute" \
	"$(cd "$workdir/repo" && "$workdir/app" 2>&1)"
rm -rf "$workdir"
fi

builtins=$(mktemp -d)
if [ "$BUN_IS_15_PLUS" = 1 ]; then
	"$BUN" build --compile --aot --format=esm --target="bun-$PIBOLT_PLATFORM" builtins.mjs --outfile "$builtins/aot" >/dev/null 2>&1
	# Bun 1.5 --aot strips JS function source text ([native code]); compare all identity, error, and Date checks against source.
	src_out=$("$BUN" builtins.mjs 2>&1)
	aot_out=$("$builtins/aot" 2>&1)
	check "builtins: compiled ahead of time matches source (identity, errors, Date)" \
		"$(grep -v '^text ' <<<"$src_out")" "$(grep -v '^text ' <<<"$aot_out")"
	if grep -qE ': DIFFERENT|BAD ' <<<"$src_out"; then
		echo "FAIL builtins: from source had DIFFERENT or BAD output"
		status=1
	else
		echo "PASS builtins: from source"
	fi
else
	"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" builtins.mjs --outfile "$builtins/bc" >/dev/null
	BUN_BYTECODE_ORDER_OUT="$builtins/order" "$builtins/bc" >/dev/null 2>&1
	env BUN_JSC_useJIT=0 BUN_STATIC_HEAP=1 BUN_AOT=1 BUN_AOT_JIT=0 BUN_JSC_omitBytecodeFromStaticHeap=1 BUN_JSC_useImmutableIntrinsics=1 \
		"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" --bytecode-order="$builtins/order" builtins.mjs \
		--outfile "$builtins/aot" >/dev/null 2>&1
	check "builtins: compiled ahead of time, from the static heap" "$(cat builtins.expected)" "$("$builtins/aot" 2>&1)"
	check "builtins: from source" "$(cat builtins.expected)" "$("$BUN" builtins.mjs 2>&1)"
fi
rm -rf "$builtins"

if runtime_is_older "$BUN"; then
	echo "SKIP crash: the runtime is an older engine than this commit's"
else
	crash=$(mktemp -d)
	if [ "$BUN_IS_15_PLUS" = 1 ]; then
		"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" crash-report.mjs crash-report-mod.mjs --outfile "$crash/aot" >/dev/null 2>&1
		check "crash: kill and process.kill() reach the listener" "listener heard 2" "$("$crash/aot" kill 2>&1)"
		# A crash: Pi-Bolt's message and link, and no program started to send a report (a curl that notes that it ran).
		mkdir "$crash/bin"
		printf '#!/bin/sh\necho "$@" >>"%s/sent"\n' "$crash" >"$crash/bin/curl"
		chmod 755 "$crash/bin/curl"
		fault() { (ulimit -c 0 && env -u DO_NOT_TRACK -u BUN_ENABLE_CRASH_REPORTING -u BUN_CRASH_REPORT_URL PATH="$crash/bin:$PATH" "$@" "$crash/aot" fault >"$crash/fault.out" 2>"$crash/fault.err") 2>/dev/null; }
		# With a report asked for, the program is started (within 10 seconds); the time it takes is what the other case is given.
		fault env BUN_ENABLE_CRASH_REPORTING=1
		waited=0
		while [ ! -s "$crash/sent" ] && [ "$waited" -lt 100 ]; do sleep 0.1; waited=$((waited + 1)); done
		check "crash: a report that was asked for" "sent" "$([ -s "$crash/sent" ] && echo sent || echo "not sent")"
		rm -f "$crash/sent"
		fault
		for _ in $(seq 0 $((waited + 5))); do [ -s "$crash/sent" ] && break; sleep 0.1; done
		check "crash: Pi-Bolt's message and link" "1 1 0" "$(grep -c 'Pi-Bolt has crashed' "$crash/fault.err") $(grep -c 'https://pi-bolt.opensec.in/crash/' "$crash/fault.err") $(grep -c "bun\.report\|Bun's team" "$crash/fault.err")"
		check "crash: nothing is sent" "none" "$(cat "$crash/sent" 2>/dev/null || echo none)"
	else
		"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" crash-report.mjs crash-report-mod.mjs --outfile "$crash/bc" >/dev/null
		BUN_BYTECODE_ORDER_OUT="$crash/order" "$crash/bc" warm >/dev/null 2>&1
		env BUN_JSC_useJIT=0 BUN_STATIC_HEAP=1 BUN_AOT=1 BUN_AOT_JIT=0 BUN_JSC_omitBytecodeFromStaticHeap=1 BUN_JSC_useImmutableIntrinsics=1 \
			"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" --bytecode-order="$crash/order" \
			crash-report.mjs crash-report-mod.mjs --outfile "$crash/aot" >/dev/null 2>&1
		if [ "$PIBOLT_OS" = linux ]; then
			# A gigabyte more than it uses once it runs: room for three realms more, of the 64 it makes.
			limit=$(($("$crash/aot" measure) + 1024 * 1024))
			for mode in crash crash-unlistened; do
				# (No core file, and not the shell's word on it.)
				(ulimit -c 0 && ulimit -v "$limit" && BUN_ENABLE_CRASH_REPORTING=0 "$crash/aot" "$mode" >"$crash/$mode.out" 2>"$crash/$mode.err") 2>/dev/null
				code=$?
				reported=$(grep -c "ASSERTION FAILED: Out of address space for a realm's ahead-of-time code\\|^panic.*: abort() called" "$crash/$mode.err")
				check "crash: $mode, the message and the report" "134 2" "$code $reported"
			done
		fi
		check "crash: kill and process.kill() reach the listener" "listener heard 2" "$("$crash/aot" kill 2>&1)"
	fi
	rm -rf "$crash"
fi

# hunt-engine-3
if [ "$PIBOLT_OS" = linux ] && ! runtime_is_older "$BUN"; then
	limits=$(mktemp -d)
	if [ "$BUN_IS_15_PLUS" = 1 ]; then
		"$BUN" build --compile --aot --format=esm --target="bun-$PIBOLT_PLATFORM" realm-limit.mjs --outfile "$limits/aot" >/dev/null 2>&1
	else
		"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" realm-limit.mjs --outfile "$limits/bc" >/dev/null
		BUN_BYTECODE_ORDER_OUT="$limits/order" "$limits/bc" run 2 >/dev/null 2>&1
		env BUN_JSC_useJIT=0 BUN_STATIC_HEAP=1 BUN_AOT=1 BUN_AOT_JIT=0 BUN_JSC_omitBytecodeFromStaticHeap=1 BUN_JSC_useImmutableIntrinsics=1 \
			"$BUN" build --compile --bytecode --format=esm --target="bun-$PIBOLT_PLATFORM" --bytecode-order="$limits/order" realm-limit.mjs \
			--outfile "$limits/aot" >/dev/null 2>&1
	fi
	# Four gigabytes more than the program uses once it runs (stock Bun runs the 48 workers in less).
	limit=$(($("$limits/aot" measure) + 4 * 1024 * 1024))
	check "realms: 48 workers under an address space limit" "workers 48 ok" \
		"$( (ulimit -c 0 && ulimit -v "$limit" && BUN_ENABLE_CRASH_REPORTING=0 "$limits/aot" run 48 2>&1 | grep -m1 '^workers\|ASSERTION') 2>/dev/null)"
	rm -rf "$limits"
fi

# hunt-engine-1
if runtime_is_older "$BUN"; then
	echo "SKIP blob-parts: the runtime is an older engine than this tree's"
else
	check "blob-parts: fetch() sends a slice of a Blob made of Blobs" \
		"whole=ok head=ok middle=ok tail=ok within=ok nested=ok empty=ok fetch; read: whole=ok head=ok middle=ok tail=ok within=ok nested=ok empty=ok" \
		"$("$BUN" blob-parts.mjs 2>&1)"
fi

if runtime_is_older "$BUN"; then
	echo "SKIP vm-cached-data, compile-cache: the runtime is an older engine than this tree's"
else
	# The JIT on, and off as Pi-Bolt runs.
	for jit in 1 0; do
		check "vm-cached-data: cachedData accepted, run, and rejected when it does not fit (useJIT=$jit)" \
			"size=ok accepted=true 10000,function,arrow other=true other broken=true 10000,function,arrow" \
			"$(BUN_JSC_useJIT=$jit "$BUN" vm-cached-data.mjs 2>&1 | head -1)"
	done
	# A standalone executable that turns the compile cache on notes a `// @bun` bundle it requires from disk the first time, makes
	# its bytecode the second time and takes it from the third (NODE_DEBUG_NATIVE says so); a changed file starts over, and a
	# corrupted entry is compiled from source.
	cache=$(mktemp -d)
	"$BUN" build --compile compile-cache.mjs --outfile "$cache/app" >/dev/null
	bundle() { printf '// @bun @bun-cjs\n(function(exports, require, module, __filename, __dirname) {module.exports.answer = () => %s;})\n' "$1" >"$cache/lib.cjs"; }
	run() { # prints the answer, then how many entries were taken
		local out
		out=$(BUN_JSC_useJIT=0 NODE_DEBUG_NATIVE=COMPILE_CACHE "$cache/app" "$cache/cache" "$cache/lib.cjs" 2>&1)
		echo "$(grep -m1 -x '[0-9]*' <<<"$out")/$(grep -c 'was accepted' <<<"$out")"
	}
	bundle 42
	runs="$(run) $(run) $(run) $(run)"
	bundle 43
	runs="$runs $(run) $(run) $(run)"
	for entry in "$cache"/cache/*/*; do case "$entry" in *.seen) ;; *) printf 'garbage' | dd of="$entry" bs=1 seek=$(($(wc -c <"$entry") - 16)) conv=notrunc 2>/dev/null ;; esac; done
	runs="$runs $(run) $(run)"
	check "compile-cache: noted, made, taken; again for another text; a corrupted entry compiled from source" \
		"42/0 42/0 42/1 42/1 43/0 43/0 43/1 43/0 43/1" "$runs"
	rm -rf "$cache"
fi

if runtime_is_older "$BUN"; then
	echo "SKIP dev-tty, write-stream: the runtime is an older engine than this commit's"
else
	check "dev-tty: a key typed at the terminal" "ready key k" "$(python3 dev-tty.py "$(command -v "$BUN")" dev-tty.mjs 2>&1)"
	check "write-stream: queued writes" "together same same same same" "$("$BUN" write-stream.mjs 2>&1)"
fi

port() { python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }
servers=()
serve() { # serve PORT ARGS...: starts a server and waits for it to listen
	python3 keepalive-server.py "$@" &
	servers+=($!)
	for _ in $(seq 50); do (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && return; sleep 0.1; done
}
trap 'kill "${servers[@]}" 2>/dev/null' EXIT

if [ -n "${PIBOLT_RUNTIME_OLDER:-}" ]; then
	echo "SKIP delivery: the runtime is an older engine than this commit's"
else
delivery=$("$BUN" delivery-interval.mjs 2>&1)
if [ "$(grep -c '^ok' <<<"$delivery")" = 12 ] && ! grep -q '^FAIL' <<<"$delivery"; then echo "PASS delivery"; else echo "FAIL delivery"; echo "$delivery"; status=1; fi
fi

plain=$(port); serve "$plain"
# Used again within 4 seconds; a new connection after 7.
check "keepalive: reuse, then a new connection" "1 1 1 2 2" "$("$BUN" keepalive.mjs "http://127.0.0.1:$plain/" 300 1500 7000 300)"
# With the default raised, the same idle time keeps the connection.
check "keepalive: BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT" "1 1" "$(BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT=30 "$BUN" keepalive.mjs "http://127.0.0.1:$plain/" 7000)"
hinted=$(port); serve "$hinted" --hint 12
# The server keeps it for 12 seconds: used again after 7, not after 11.
check "keepalive: the server's Keep-Alive timeout" "1 1 2" "$("$BUN" keepalive.mjs "http://127.0.0.1:$hinted/" 7000 11000)"
silent=$(port); serve "$silent" --silent-after 5
# The connection is dead after 5 idle seconds and nothing says so: the request after 7 must not wait on it.
check "keepalive: a connection that went dead while idle" "1 2" "$("$BUN" keepalive.mjs "http://127.0.0.1:$silent/" 7000)"

# Bun 1.5+: verify --trim works (if the runtime is trimmable) and AOT+aotAllowCodeFromDisk skips tsconfig.json autoloading.
if [ "$BUN_IS_15_PLUS" = 1 ]; then
	tdir=$(mktemp -d)
	mkdir -p "$tdir/run"
	printf 'console.log("ok-" + new Intl.NumberFormat("en-US").format(1234));\n' >"$tdir/app.mjs"
	printf '{ broken tsconfig\n' >"$tdir/run/tsconfig.json"
	if "$BUN" -e '
		const r = await Bun.build({
			entrypoints: [process.argv[1]],
			compile: { outfile: process.argv[2], aot: true, aotAllowCodeFromDisk: true, trim: { allow: ["interpreter"], remove: ["lint"] } },
		});
		process.exit(r.success ? 0 : 1);
	' "$tdir/app.mjs" "$tdir/app" >/dev/null 2>&1; then
		check "bun15: --trim + aotAllowCodeFromDisk ignores cwd tsconfig.json" "ok-1,234" "$(cd "$tdir/run" && "$tdir/app" 2>&1)"
	else
		echo "FAIL bun15: --trim + aotAllowCodeFromDisk build failed"
		status=1
	fi
	rm -rf "$tdir"
fi
exit $status
