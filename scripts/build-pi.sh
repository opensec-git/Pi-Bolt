#!/usr/bin/env bash
# Builds Pi as a single executable with every function compiled ahead of time.
#
# Usage: scripts/build-pi.sh [options]
#   --pi DIR          a built Pi tree (scripts/prepare-pi.sh). Default: this repository, which is a fork of Pi
#   --out DIR         where to put the executable and its assets. Default: out/pi-bolt
#   --jit on|off      run with the JIT on (code that is not compiled ahead of time, such as extensions loaded at run time, gets
#                     JIT-compiled) or off (least memory; the default)
#   --cpu native|baseline
#                     native: code for this CPU's instruction set (AVX2 class); on a CPU without it the executable falls back to
#                     bytecode. baseline: code for any x86-64 CPU Bun runs on (Nehalem). Default: native. On Linux ARM64 the
#                     default is baseline, code for any ARMv8.0 CPU (native: the extensions this CPU has, such as LSE and
#                     JSCVT); on macOS there is only native, for every CPU with what Apple's M1 has.
#   --profile DIR     the training profile (bytecode order + regular expressions). Default: profiles/pi-<version> if there is one
#   --plugins FILE    compile Pi extensions into the executable: FILE is a manifest module whose default export is the list of
#                     extension factories (see docs/PLUGINS.md and examples/plugins/plugins.ts). Its folder is built along with it.
#   --plugins-from-installed
#                     compile in the extensions installed on this machine: the agent directory's extensions folder and the
#                     paths in its `extensions` setting, plus the packages `pi install` installed. The manifest is generated
#                     into $PIBOLT_WORK/plugins first (scripts/gen-plugin-manifest.mjs). NOT this repository's own
#                     .pi/extensions, which hold test extensions. Not with --plugins
#   --plugins-only LIST
#                     with --plugins-from-installed: only these extensions, by name, separated by commas
#   --plugins-exclude LIST
#                     with --plugins-from-installed: every extension except these, separated by commas
#   --plugins-agent-dir DIR
#                     with --plugins-from-installed: the agent directory to read. Default: ~/.pi/agent
#   --plugins-no-packages
#                     with --plugins-from-installed: leave out the packages `pi install` installed
#   --plugin-worker PATH
#                     a worker script a plugin starts, relative to the manifest's folder (repeatable)
#   --keep-bytecode   keep the bytecode in the prebuilt heap (by default it is left out, which is what lets the compiler inline
#                     Pi's own functions, and saves memory)
#   --stable          build with a stock Bun instead (PIBOLT_STABLE_BUN, default `bun`): the comparison build, no AOT
#   --kit DIR         also write the compile kit to DIR: the files this build read, its compile command and the training
#                     profile, for `pi-bolt compile` to build the same executable with extensions (scripts/make-kit.mjs).
#                     Not with --plugins
# Environment: PIBOLT_BUN (the Pi-Bolt runtime; default $PIBOLT_WORK/runtime/bun); PIBOLT_BUILD_LOG (a file for everything the
#              compiler prints, e.g. with BUN_JSC_verboseAOTCompilation=1)
#              PIBOLT_EXPLAIN (reports of the ahead-of-time compiler for that file, such as json: what compiled to a slow path)
source "$(dirname "$0")/lib/common.sh"

PI_DIR="$PIBOLT_PI"; OUT=""; JIT=off; CPU=""; PROFILE=""; PLUGINS=""; PLUGIN_WORKERS=(); KEEP_BYTECODE=""; STABLE=""
FROM_INSTALLED=""; PLUGINS_ONLY=""; PLUGINS_EXCLUDE=""; PLUGINS_AGENT_DIR=""; PLUGINS_NO_PACKAGES=""; KIT=""
while [ $# -gt 0 ]; do
	case "$1" in
	--pi) PI_DIR="$2"; shift ;;
	--out) OUT="$2"; shift ;;
	--jit) JIT="$2"; shift ;;
	--cpu) CPU="$2"; shift ;;
	--profile) PROFILE="$2"; shift ;;
	--plugins) PLUGINS="$2"; shift ;;
	--plugins-from-installed) FROM_INSTALLED=1 ;;
	--plugins-only) PLUGINS_ONLY="$2"; shift ;;
	--plugins-exclude) PLUGINS_EXCLUDE="$2"; shift ;;
	--plugins-agent-dir) PLUGINS_AGENT_DIR="$2"; shift ;;
	--plugins-no-packages) PLUGINS_NO_PACKAGES=1 ;;
	--plugin-worker) PLUGIN_WORKERS+=("$2"); shift ;;
	--keep-bytecode) KEEP_BYTECODE=1 ;;
	--stable) STABLE=1 ;;
	--kit) KIT="$2"; shift ;;
	-h | --help) sed -n '2,38p' "$0"; exit 0 ;;
	*) die "unknown option $1" ;;
	esac
	shift
done
[ "$JIT" = on ] || [ "$JIT" = off ] || die "--jit takes on or off"
[ -n "$CPU" ] || { [ "$PIBOLT_PLATFORM" = linux-arm64 ] && CPU=baseline; } || CPU=native
[ "$CPU" = native ] || [ "$CPU" = baseline ] || die "--cpu takes native or baseline"
# (On macOS there is one build: every Apple silicon CPU has what the compiler uses, and the executable checks it at launch.)
[ "$CPU" = native ] || [ "$PIBOLT_OS" = linux ] || die "--cpu baseline is for Linux only"
[ -z "$FROM_INSTALLED" ] || [ -z "$PLUGINS" ] || die "--plugins-from-installed and --plugins are two ways to say the same thing: use one"
[ -z "$KIT" ] || { [ -z "$PLUGINS" ] && [ -z "$FROM_INSTALLED" ] && [ -z "$STABLE" ]; } || die "--kit is for a build of Pi alone (no plugins, not --stable)"
if [ -z "$FROM_INSTALLED" ]; then
	[ -z "$PLUGINS_ONLY" ] || die "--plugins-only needs --plugins-from-installed"
	[ -z "$PLUGINS_EXCLUDE" ] || die "--plugins-exclude needs --plugins-from-installed"
	[ -z "$PLUGINS_AGENT_DIR" ] || die "--plugins-agent-dir needs --plugins-from-installed"
	[ -z "$PLUGINS_NO_PACKAGES" ] || die "--plugins-no-packages needs --plugins-from-installed"
fi

AGENT="$(pi_agent_dir "$PI_DIR")"
VERSION="$(pi_version "$AGENT")"
# The executable is made from Pi's built output (each package's dist), not from its sources: a source changed since its package
# was built would be left out.
for package in "$(dirname "$AGENT")"/*/; do
	[ -d "$package/src" ] && [ -d "$package/dist" ] || continue
	built="$(find "$package/dist" -maxdepth 1 -name '*.js' -print -quit)"
	[ -n "$built" ] || built="$(find "$package/dist" -name '*.js' -print -quit)"
	[ -n "$built" ] || continue
	stale="$(find "$package/src" -name '*.ts' ! -name '*.d.ts' -newer "$built" -print -quit)"
	[ -z "$stale" ] || die "Pi's sources changed since it was built ($stale): build it again (scripts/prepare-pi.sh, or npm run build:offline in $(dirname "$(dirname "$AGENT")"))"
done
PIBOLT_VERSION="$(cat "$PIBOLT_ROOT/VERSION")"
# (Named as the archives are: on ARM64, baseline is the build. With musl: x64-musl, x64-musl-baseline, x64-musl-jit.)
ARCH_VARIANT=$PIBOLT_ARCH${PIBOLT_LIBC:+-$PIBOLT_LIBC}
CPU_VARIANT=$ARCH_VARIANT; [ "$CPU" = baseline ] && [ "$PIBOLT_ARCH" = x64 ] && CPU_VARIANT=$ARCH_VARIANT-baseline; [ "$JIT" = on ] && CPU_VARIANT=$ARCH_VARIANT-jit
OUT="$(abspath "${OUT:-$PIBOLT_ROOT/out/pi-bolt}")"
PROFILE="$(abspath "${PROFILE:-$PIBOLT_ROOT/profiles/pi-$VERSION}")"

# The manifest for this machine's extensions, generated before anything is built.
if [ -n "$FROM_INSTALLED" ]; then
	need node
	GEN_ARGS=()
	[ -z "$PLUGINS_ONLY" ] || GEN_ARGS+=(--only "$PLUGINS_ONLY")
	[ -z "$PLUGINS_EXCLUDE" ] || GEN_ARGS+=(--exclude "$PLUGINS_EXCLUDE")
	[ -z "$PLUGINS_AGENT_DIR" ] || GEN_ARGS+=(--agent-dir "$PLUGINS_AGENT_DIR")
	[ -z "$PLUGINS_NO_PACKAGES" ] || GEN_ARGS+=(--no-packages)
	log "the extensions installed on this machine:"
	PLUGINS="$(node "$PIBOLT_ROOT/scripts/gen-plugin-manifest.mjs" --out "$PIBOLT_WORK/plugins" "${GEN_ARGS[@]}")"
	[ -n "$PLUGINS" ] || die "no plugin manifest was generated"
fi

ENTRY=""
CLEANUP_PATHS=()
cleanup_build_temps() {
	local p
	for p in "${CLEANUP_PATHS[@]}"; do
		[ -n "$p" ] && rm -rf "$p"
	done
}
trap cleanup_build_temps EXIT
if [ -n "$PLUGINS" ]; then
	CLEANUP_PATHS+=("$AGENT/.pibolt-plugins")
	ENTRY="$(stage_plugins "$AGENT" "$PLUGINS")"
fi
mapfile -t ENTRIES < <(pi_entries "$AGENT" "$ENTRY")
# Workers a plugin starts (new Worker(new URL("./worker.ts", import.meta.url))) are entry points of their own.
for worker in "${PLUGIN_WORKERS[@]}"; do
	[ -n "$PLUGINS" ] || die "--plugin-worker needs --plugins"
	[ -f "$(dirname "$PLUGINS")/$worker" ] || die "--plugin-worker: $(dirname "$PLUGINS")/$worker not found"
	ENTRIES+=("./.pibolt-plugins/src/$worker")
done

stage_assets() {
	local dir="$1" root
	root="$(realpath "$PI_DIR")"
	cp "$AGENT/package.json" "$AGENT/README.md" "$AGENT/CHANGELOG.md" "$dir/"
	# Pi's documentation and example extensions: Pi points the model (its system prompt) and the user (the first run, /login) at
	# them, next to the README.
	cp -R "$AGENT/docs" "$AGENT/examples" "$dir/"
	# Not the documentation's pictures (2.5 MB of PNG, about 4% of the download): the model reads the text, and a terminal
	# shows none of them (the one the docs show has its alt text).
	rm -rf "$dir/docs/images"
	# With Pi-Bolt's own that `pi-bolt doctor` points at (#63).
	cp "$PIBOLT_ROOT/docs/PLUGINS.md" "$PIBOLT_ROOT/docs/ACP.md" "$PIBOLT_ROOT/docs/TROUBLESHOOTING.md" "$dir/docs/"
	mkdir -p "$dir/theme" "$dir/assets" "$dir/export-html/vendor" "$dir/native/$PIBOLT_OS/prebuilds"
	cp "$AGENT"/src/modes/interactive/theme/*.json "$dir/theme/"
	cp "$AGENT"/src/modes/interactive/assets/* "$dir/assets/"
	cp "$AGENT/src/core/export-html/template.html" "$dir/export-html/"
	[ -f "$AGENT/src/core/export-html/template.css" ] && cp "$AGENT/src/core/export-html/template.css" "$AGENT/src/core/export-html/template.js" "$dir/export-html/"
	cp "$AGENT"/src/core/export-html/vendor/*.js "$dir/export-html/vendor/" 2>/dev/null || true
	cp "$root/node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm" "$dir/"
	cp -R "$root/packages/tui/native/$PIBOLT_OS/prebuilds/$PIBOLT_PLATFORM" "$dir/native/$PIBOLT_OS/prebuilds/"
	# The counter is optional for builders without development headers. Both the
	# normal JavaScript fallback and the addon work with the JIT disabled.
	local cc="${CC:-cc}" node_include=""
	local -a addon_flags=(-shared -fPIC -O3 -pthread -DNAPI_VERSION=8)
	if [[ "$PIBOLT_OS" == darwin ]]; then
		addon_flags+=(-arch "${PIBOLT_ARCH/x64/x86_64}" -mmacosx-version-min=13.0 -undefined dynamic_lookup)
	elif [[ "$PIBOLT_OS" == linux ]]; then
		# Portable ELF optimization flags: hidden default visibility (NAPI_MODULE_INIT exports napi_register_module_v1),
		# no PLT overhead on libc calls, dead-section GC, stripped. Runtime CPUID in count-lines.c dispatches AVX2/AVX-512BW.
		addon_flags+=(-fvisibility=hidden -fno-plt -fno-semantic-interposition -fomit-frame-pointer -ffunction-sections -fdata-sections "-Wl,--gc-sections,--as-needed,-O1" -s)
		[[ "$PIBOLT_ARCH" != x64 ]] || addon_flags+=(-march=nehalem -mtune=generic)
	fi
	if [[ "$PIBOLT_OS" == linux || "$PIBOLT_OS" == darwin ]] && command -v "$cc" >/dev/null; then
		if command -v node >/dev/null; then
			node_include="$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')" || node_include=""
		fi
		# A standalone Node executable or Bun-only Linux host may use distro Node-API headers.
		if [[ ( -z "$node_include" || ! -f "$node_include/node_api.h" ) && "$PIBOLT_OS" == linux ]]; then
			node_include=/usr/include/node
		fi
		[[ -n "$node_include" && -f "$node_include/node_api.h" ]] || return 0
		if ! "$cc" "${addon_flags[@]}" -I"$node_include" "$PIBOLT_ROOT/scripts/lib/count-lines.c" -o "$dir/native/count-lines.node"; then
			rm -f "$dir/native/count-lines.node"
			log "native line counter unavailable; using the JavaScript counter"
		fi
	fi
}

rm -rf "$OUT" && mkdir -p "$OUT"
if [ -n "$STABLE" ]; then
	BUN="${PIBOLT_STABLE_BUN:-bun}"
	need "$BUN"
	log "Pi $VERSION with stock Bun $("$BUN" --version) (bytecode, no AOT) -> $OUT"
	# Named Pi-Bolt as the builds it is compared with are (PRODUCT_NAME, in messages and the window title), on stock Bun.
	# (--root: the workers keep the paths that Pi starts them by, ./src/extensions/codemode/worker.ts for one.)
	(cd "$AGENT" && "$BUN" build --compile --root . --no-compile-autoload-bunfig --no-compile-autoload-dotenv --target="bun-$PIBOLT_PLATFORM" --bytecode --format=esm \
		--define "PIBOLT_BUILD=\"$PIBOLT_VERSION $PIBOLT_ARCH-stable jit-on\"" \
		--define "PI_VERSION=\"$VERSION\"" --define "PI_BUN_BINARY=true" --define "PI_PLATFORM=\"$PIBOLT_OS\"" \
		"${ENTRIES[@]}" --outfile "$OUT/pi" >/dev/null)
	stage_assets "$OUT"
	log "done: $OUT/pi"
	exit 0
fi

BUN="$(runtime_bun)"
BUN_VER="$("$BUN" --version 2>/dev/null || echo 0.0.0)"
BUN_IS_150=""
if [ "$(printf '%s\n1.5.0\n' "${BUN_VER%%-*}" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = 1.5.0 ]; then
	BUN_IS_150=1
fi
ORDER_ARGS=(); REGEXPS=""
if [ -f "$PROFILE/bytecode.order" ]; then
	ORDER_ARGS=(--bytecode-order="$PROFILE/bytecode.order")
	[ -f "$PROFILE/regexps.txt" ] && REGEXPS="$PROFILE/regexps.txt"
elif [ -z "$BUN_IS_150" ]; then
	warn "no training profile at $PROFILE: building without one (run scripts/train-profile.sh for the fastest startup)"
fi

# Which engine the runtime is (scripts/runtime-stamp.sh), for `pi-bolt doctor`: PIBOLT_RUNTIME_STAMP (the release workflow's),
# else the RUNTIME_STAMP that build-runtime.sh or fetch-runtime.sh put beside the runtime; unknown otherwise.
RUNTIME_STAMP="${PIBOLT_RUNTIME_STAMP:-$(cat "$(dirname "$BUN")/RUNTIME_STAMP" 2>/dev/null || true)}"
[[ "$RUNTIME_STAMP" =~ ^[0-9a-f]{16}$ ]] || RUNTIME_STAMP=""
# Everything the compiler prints, for when the build stops: the reason is often an "AOT: " line, which is not shown otherwise.
TEMP_DIR="${TMPDIR:-/tmp}"
TRIM_RECORD=""
BUILD_LOG="${PIBOLT_BUILD_LOG:-$(mktemp "${TEMP_DIR%/}/pibolt-build.XXXXXX")}"
PIBOLT_BUILD_STR="$PIBOLT_VERSION $CPU_VARIANT jit-$JIT${RUNTIME_STAMP:+ $RUNTIME_STAMP}"
if [ -n "$BUN_IS_150" ]; then
	# On macOS, if $BUN still links /usr/lib/libSystem.B.dylib (e.g. stock Bun rather than build-runtime.sh),
	# patch a temporary copy with @rpath/libSystem.B.dylib before compiling so pi-bin inherits the rpath and
	# darwin_libsystem.py can build libsystem/ for ~5x faster dyld startup binding.
	COMPILE_BUN="$BUN"
	if [ "$PIBOLT_OS" = darwin ] && otool -L "$BUN" 2>/dev/null | grep -q '/usr/lib/libSystem\.B\.dylib'; then
		RPATH_BUN_DIR="$(mktemp -d "${TEMP_DIR%/}/pibolt-bun-rpath.XXXXXX")"
		CLEANUP_PATHS+=("$RPATH_BUN_DIR")
		cp "$BUN" "$RPATH_BUN_DIR/bun"
		if install_name_tool -change /usr/lib/libSystem.B.dylib @rpath/libSystem.B.dylib \
			-add_rpath @executable_path/libsystem -add_rpath /usr/lib "$RPATH_BUN_DIR/bun" 2>/dev/null &&
			codesign -s - -f -i bun "$RPATH_BUN_DIR/bun" 2>/dev/null; then
			COMPILE_BUN="$RPATH_BUN_DIR/bun"
		fi
	fi
	TARGET_STR="bun-$PIBOLT_PLATFORM"
	[ "$CPU" = baseline ] && [ "$PIBOLT_ARCH" = x64 ] && TARGET_STR="${TARGET_STR}-baseline"
	# Probe whether this Bun runtime was built with --trimmable=on (native macOS/Windows links without lld lack a trim table).
	HAS_TRIM=0
	TRIM_PROBE_DIR="$(mktemp -d "${TEMP_DIR%/}/pibolt-trim-probe.XXXXXX")"
	CLEANUP_PATHS+=("$TRIM_PROBE_DIR")
	printf 'console.log(0)\n' >"$TRIM_PROBE_DIR/p.js"
	if "$COMPILE_BUN" -e '
		const res = await Bun.build({
			entrypoints: [process.argv[1]],
			compile: { outfile: process.argv[2], trim: { remove: ["lint"] } },
		});
		process.exit(res.success ? 0 : 1);
	' "$TRIM_PROBE_DIR/p.js" "$TRIM_PROBE_DIR/p" >/dev/null 2>&1; then
		HAS_TRIM=1
	fi
	rm -rf "$TRIM_PROBE_DIR"
	# Detect whether this Bun 1.5+ runtime includes Pi-Bolt's zero-copy Blob::Parts + early fetch body release (#47790).
	HAS_BLOB_PARTS=0
	if "$COMPILE_BUN" -e '
		const a = new Blob([new Uint8Array(2 * 1024 * 1024)]);
		const r0 = process.memoryUsage().rss;
		const b = new Blob(Array(16).fill(a));
		const delta = process.memoryUsage().rss - r0;
		process.exit(b.size === 33554432 && delta < 16 * 1024 * 1024 ? 0 : 1);
	' >/dev/null 2>&1; then
		HAS_BLOB_PARTS=1
	fi
	# The regular expressions that Pi and its packages make out of strings (highlight.js, most of its own): the compiler makes
	# code for those the profile lists, if this Bun can read the list (an unknown option stops it).
	REGEXPS=""
	if [ "$JIT" = off ] && [ -f "$PROFILE/regexps.txt" ] &&
		BUN_JSC_aotRegExpsPath="$PROFILE/regexps.txt" "$COMPILE_BUN" -e 0 >/dev/null 2>&1; then
		REGEXPS="$PROFILE/regexps.txt"
	fi
	AOT_ORDERS=()
	for f in "$PROFILE/aot-version.order" "$PROFILE/aot-headless.order" "$PROFILE/aot-tui.order" "$PROFILE/aot.order"; do
		[ -f "$f" ] && AOT_ORDERS+=("$f")
	done
	AOT_ORDER_JOINED=$(IFS=:; echo "${AOT_ORDERS[*]}")
	if [ "$JIT" = off ]; then
		log "Pi $VERSION, Bun $BUN_VER ahead of time (--aot$([ "$HAS_TRIM" = 1 ] && echo " --trim")$([ -n "$AOT_ORDER_JOINED" ] && echo " --aot-order")$([ -n "$REGEXPS" ] && echo " regexps")$([ "$HAS_BLOB_PARTS" = 1 ] && echo " blob-parts")): JIT $JIT, CPU $CPU$([ -n "$PLUGINS" ] && echo ", plugins from $PLUGINS") -> $OUT"
	else
		log "Pi $VERSION, Bun $BUN_VER bytecode$([ "$HAS_TRIM" = 1 ] && echo " (--trim)")$([ "$HAS_BLOB_PARTS" = 1 ] && echo " (blob-parts)"): JIT $JIT, CPU $CPU$([ -n "$PLUGINS" ] && echo ", plugins from $PLUGINS") -> $OUT"
	fi
	# (For the kit: BUILD_ARGS are `bun build`'s, which has no option for the lists of what to keep and leave out.)
	[ -z "$KIT" ] || { TRIM_RECORD="$(mktemp "${TEMP_DIR%/}/pibolt-trim.XXXXXX")"; CLEANUP_PATHS+=("$TRIM_RECORD"); }
	BUILD_ENV=()
	[ -z "$REGEXPS" ] || BUILD_ENV+=("BUN_JSC_aotRegExpsPath=$REGEXPS")
	BLOB_PARTS_STR=false
	[ "$HAS_BLOB_PARTS" = 1 ] && BLOB_PARTS_STR=true
	BUILD_ARGS=(build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv --compile-autoload-package-json
		--target="$TARGET_STR" --format=esm --splitting --compile-exec-argv=--smol
		--define "PI_VERSION=\"$VERSION\"" --define "PI_BUN_BINARY=true" --define "PI_PLATFORM=\"$PIBOLT_OS\""
		--define "PIBOLT_BLOB_PARTS=$BLOB_PARTS_STR")
	if [ "$JIT" = off ]; then
		BUILD_ARGS+=(--aot --aot-allow-code-from-disk)
		# (An extension may send a function's source to a browser page or a worker; Pi's own code does not.)
		[ -n "$PLUGINS" ] || BUILD_ARGS+=(--no-compile-function-source)
		for f in "${AOT_ORDERS[@]}"; do BUILD_ARGS+=(--aot-order="$f"); done
	else
		BUILD_ARGS+=(--bytecode)
	fi
	if ! (
		cd "$AGENT" || exit 1
		[ -z "$REGEXPS" ] || export "${BUILD_ENV[@]}"
		PIBOLT_OUT="$OUT/pi" PIBOLT_TARGET="$TARGET_STR" PIBOLT_JIT="$JIT" PIBOLT_HAS_TRIM="$HAS_TRIM" \
		PIBOLT_HAS_BLOB_PARTS="$HAS_BLOB_PARTS" PIBOLT_AOT_ORDERS="$AOT_ORDER_JOINED" \
		PIBOLT_AOT_RECORD_ORDER="${PIBOLT_AOT_RECORD_ORDER:-}" PIBOLT_EXPLAIN="${PIBOLT_EXPLAIN:-}" \
		PIBOLT_PI_VERSION="$VERSION" PIBOLT_OS_NAME="$PIBOLT_OS" PIBOLT_BUILD_STR="$PIBOLT_BUILD_STR" PIBOLT_TRIM_RECORD="$TRIM_RECORD" \
		PIBOLT_HAS_PLUGINS="${PLUGINS:+1}" \
		"$COMPILE_BUN" -e '
			const jitOff = process.env.PIBOLT_JIT === "off";
			const hasTrim = process.env.PIBOLT_HAS_TRIM === "1";
			const hasBlobParts = process.env.PIBOLT_HAS_BLOB_PARTS === "1";
			const aotOrders = (process.env.PIBOLT_AOT_ORDERS || "").split(":").filter(Boolean);
			const aotRecordOrder = process.env.PIBOLT_AOT_RECORD_ORDER === "1";
			// Extensions and scripts loaded from disk use APIs that Pi itself does not, and the compiler sees only what Pi
			// uses: "allow" keeps the others. "install" and "run" are the package manager that installs extensions where npm
			// is not, and the scripts of install.sh (BUN_BE_BUN=1). Left out: tools no program calls, and in the default build
			// the JIT and bun:ffi, which works only with it (jit-hint.ts names the build that has them).
			const allow = [
				"interpreter", "install", "run",
				"archive", "bundler", "color", "cookie", "cron", "csrf", "dialogs", "fs-router", "html-rewriter", "http3",
				"image", "inspector", "json5", "jsonc", "markdown", "open-in-editor", "password", "profiler", "redis", "s3",
				"secrets", "shadow-realm", "shell", "sql", "sqlite", "temporal", "test", "toml", "url-pattern",
				"webassembly", "webview", "xml", "yaml",
			];
			const remove = ["lint", "fmt", "check", "aot", "repl", "create", "upgrade", "macros", "reload"];
			if (jitOff) remove.push("jit", "ffi");
			const compile = {
				outfile: process.env.PIBOLT_OUT,
				target: process.env.PIBOLT_TARGET,
				autoloadBunfig: false,
				autoloadDotenv: false,
				autoloadPackageJson: true,
				execArgv: ["--smol"],
			};
			if (jitOff) {
				compile.aot = true;
				compile.aotAllowCodeFromDisk = true;
				compile.functionSource = process.env.PIBOLT_HAS_PLUGINS === "1";
				if (process.env.PIBOLT_EXPLAIN) compile.explain = process.env.PIBOLT_EXPLAIN.split(",");
				if (aotRecordOrder) {
					compile.aotRecordOrder = true;
				} else if (aotOrders.length > 0) {
					compile.aotOrder = aotOrders;
				}
			} else {
				// Bun 1.5+ AOT images unconditionally disable JSC JIT (applyCompiledCodeDefaults);
				// --jit on uses bytecode + JIT so runtime extensions and bun:ffi have full JIT.
				compile.bytecode = true;
			}
			if (hasTrim) {
				compile.trim = { allow, remove };
				if (process.env.PIBOLT_TRIM_RECORD) await Bun.write(process.env.PIBOLT_TRIM_RECORD, JSON.stringify(compile.trim));
			}
			const res = await Bun.build({
				entrypoints: process.argv.slice(1),
				// The workers keep the paths that Pi starts them by, ./src/extensions/codemode/worker.ts for one (--aot keeps them itself).
				...(jitOff ? {} : { root: process.cwd() }),
				splitting: true,
				format: "esm",
				define: {
					PI_VERSION: JSON.stringify(process.env.PIBOLT_PI_VERSION),
					PI_BUN_BINARY: "true",
					PI_PLATFORM: JSON.stringify(process.env.PIBOLT_OS_NAME),
					PIBOLT_BUILD: JSON.stringify(process.env.PIBOLT_BUILD_STR),
					PIBOLT_BLOB_PARTS: hasBlobParts ? "true" : "false",
				},
				compile,
			});
			for (const l of res.logs) {
				if (l.level === "error" || process.env.PIBOLT_EXPLAIN) console.error(l.message);
			}
			if (!res.success) process.exit(1);
		' -- "${ENTRIES[@]}" >"$BUILD_LOG" 2>&1
	); then
		tail -n 12 "$BUILD_LOG" >&2
		die "the build stopped (above: the end of what the compiler printed; all of it: $BUILD_LOG)"
	fi
	tail -n 5 "$BUILD_LOG"
else
	log "Pi $VERSION, ahead of time: JIT $JIT, CPU $CPU, $([ -n "$KEEP_BYTECODE" ] && echo "bytecode kept" || echo "bytecode left out")$([ -n "$PLUGINS" ] && echo ", plugins from $PLUGINS") -> $OUT"
	BUILD_ENV=(BUN_JSC_useJIT=0 BUN_STATIC_HEAP=1 BUN_AOT=1)
	[ "$JIT" = off ] && BUILD_ENV+=(BUN_AOT_JIT=0)
	[ "$CPU" = baseline ] && BUILD_ENV+=(BUN_AOT_CPU=baseline)
	[ -z "$KEEP_BYTECODE" ] && BUILD_ENV+=(BUN_JSC_omitBytecodeFromStaticHeap=1)
	# Loops get a fast copy, without slow paths, that exits to a generic copy when a check fails: hot loops (string scanning,
	# number crunching, in Pi and in plugins) run several times faster. Policy 5 also splits loops whose calls the fast copy
	# does away with or that index arrays (pi-tui's text measuring: 2x), for about 6 MB of code. BUN_JSC_useAOTLoopSplitting=0
	# turns it off; BUN_JSC_aotLoopSplittingPolicy=3 limits it to loops that make no calls.
	BUILD_ENV+=("BUN_JSC_useAOTLoopSplitting=${BUN_JSC_useAOTLoopSplitting:-1}")
	BUILD_ENV+=("BUN_JSC_aotLoopSplittingPolicy=${BUN_JSC_aotLoopSplittingPolicy:-5}")
	# Profile-guided hot-loop inline fast paths + compact cold loop splitting: inline polymorphic GetById/PutById and hot-loop fast
	# paths only in functions marked hot by bytecode.order, while keeping cold functions on policy 3. Probe the runtime first so
	# building against an older prebuilt runtime (e.g. CI before a runtime release) skips unknown JSC options cleanly.
	if env BUN_JSC_useAOTInlineFastPathsInHotLoops=1 BUN_JSC_aotColdLoopSplittingPolicy=3 "$BUN" -e "1" >/dev/null 2>&1; then
		BUILD_ENV+=("BUN_JSC_useAOTInlineFastPathsInHotLoops=${BUN_JSC_useAOTInlineFastPathsInHotLoops:-1}")
		BUILD_ENV+=("BUN_JSC_aotColdLoopSplittingPolicy=${BUN_JSC_aotColdLoopSplittingPolicy:-3}")
	fi
	# Optional cap on 16-bit Yarr RegExp machine-code blobs in JIT-off builds (default 0 = disabled; setting e.g. 8192 saves ~3.5 MiB
	# of binary size at the cost of falling back to the Yarr interpreter on large 16-bit subjects).
	if [ "$JIT" = off ] && [ -n "${BUN_JSC_aotMax16BitRegExpCodeBytes:-}" ]; then
		BUILD_ENV+=("BUN_JSC_aotMax16BitRegExpCodeBytes=${BUN_JSC_aotMax16BitRegExpCodeBytes}")
	fi
	# The standard objects' own methods (Array.prototype.map, Math.floor, ...) are what they were when the realm was made: the
	# compiler then inlines them, callbacks and all (forEach, map, filter, reduce: 5-10x in loops). Code that overwrites one of
	# them gets a TypeError; adding methods is fine. BUN_JSC_useImmutableIntrinsics=0 turns it off (docs/PLUGINS.md).
	BUILD_ENV+=("BUN_JSC_useImmutableIntrinsics=${BUN_JSC_useImmutableIntrinsics:-1}")
	[ -n "$REGEXPS" ] && BUILD_ENV+=("BUN_JSC_aotRegExpsPath=$REGEXPS")
	# The functions whose executables Pi's runs touch (scripts/train-heap.ps1, on Windows): made side by side in the prebuilt heap.
	[ -f "$PROFILE/heap-functions.txt" ] && BUILD_ENV+=("BUN_STATIC_HEAP_FUNCTIONS_FIRST=$PROFILE/heap-functions.txt")
	# No .env from the working directory (in both builds): Pi on Node never loads one into its environment, and looking for it
	# in a large directory cost a millisecond or more at every start.
	# Extensions resolve their own packages as on Node, which needs their package.json files (the "exports" and "main" of
	# sharp, for one). Pi's own code still resolves nothing in the working directory (the runtime: tests/runtime, workdir).
	# --splitting: what Pi imports with import() (the rest of Pi after `pi --version`, the interactive mode, the providers' APIs) is a
	# chunk of its own, loaded when it is imported. One file is one module, and all of a module's function declarations are created
	# before any of it runs: `pi --version` made every function of Pi (87 -> 73 M instructions on the M5 without them), `pi -p` every
	# function of the interactive mode (-4 M; -12 M with the JIT on).
	BUILD_ARGS=(build --compile --root . --no-compile-autoload-bunfig --no-compile-autoload-dotenv --compile-autoload-package-json
		--target="bun-$PIBOLT_PLATFORM" --bytecode --format=esm --splitting "${ORDER_ARGS[@]}"
		--define "PI_VERSION=\"$VERSION\"" --define "PI_BUN_BINARY=true" --define "PI_PLATFORM=\"$PIBOLT_OS\""
		--compile-exec-argv=--smol)
	if ! (
		cd "$AGENT" || exit 1
		# What `pi --version` and `pi update` know themselves by (packages/coding-agent/src/pi-bolt.ts).
		env "${BUILD_ENV[@]}" "$BUN" "${BUILD_ARGS[@]}" \
			--define "PIBOLT_BUILD=\"$PIBOLT_BUILD_STR\"" \
			"${ENTRIES[@]}" --outfile "$OUT/pi" >"$BUILD_LOG" 2>&1
	); then
		tail -n 12 "$BUILD_LOG" >&2
		die "the build stopped (above: the end of what the compiler printed; all of it: $BUILD_LOG)"
	fi
	{ grep -v "^AOT: " "$BUILD_LOG" || true; } | tail -3
fi
[ -n "${PIBOLT_BUILD_LOG:-}" ] || rm -f "$BUILD_LOG"
# macOS: 1.4.x static-heap builds need pi as a launcher for pi-bin (fixed-address launch, pi-spawn helper, cold read-ahead).
# Bun 1.5+ has no static heap and runs pi directly without wrapper/execv overhead, keeping libsystem/ beside pi for fast dyld binding.
if [ "$PIBOLT_OS" = darwin ]; then
	if [ -z "$BUN_IS_150" ]; then
		mv "$OUT/pi" "$OUT/pi-bin"
		CLANG=(xcrun clang -O2 -Wall -arch arm64 -mmacosx-version-min=13.0 -I"$PIBOLT_ROOT/scripts/lib")
		"${CLANG[@]}" -o "$OUT/pi" "$PIBOLT_ROOT/scripts/lib/darwin-launcher.c" "$PIBOLT_ROOT/scripts/lib/darwin-spawn-helper.c"
		"${CLANG[@]}" -o "$OUT/pi-spawn" "$PIBOLT_ROOT/scripts/lib/darwin-spawn-proxy.c"
	fi
	# A libSystem through which dyld binds pi-bin/pi's imports in a fifth of the time (scripts/lib/darwin_libsystem.py). Only
	# for speed, but a build without it starts slower and nothing else shows it: one that cannot be made stops the build.
	python3 "$PIBOLT_ROOT/scripts/lib/darwin_libsystem.py" "$OUT" ||
		die "no libsystem/ beside executable (above: why). It is checked in a temporary folder (TMPDIR)."
fi
# Linux ARM64: room in the loader's path for Termux's longer one, which install.sh writes over it (scripts/lib/elf_interp_room.py).
if [ "$PIBOLT_PLATFORM" = linux-arm64 ]; then
	python3 "$PIBOLT_ROOT/scripts/lib/elf_interp_room.py" "$OUT/pi" || die "no room for another loader's path in $OUT/pi (above: why)"
fi
stage_assets "$OUT"
printf 'Pi-Bolt %s (Pi %s), %s-%s, JIT %s, built %s\n' "$PIBOLT_VERSION" "$VERSION" "$PIBOLT_OS" "$CPU_VARIANT" "$JIT" "$(date -u +%Y-%m-%d)" >"$OUT/pi-bolt.txt"

if [ -n "$BUN_IS_150" ]; then
	if [ "$JIT" = off ]; then
		check=$(BUN_AOT_VERBOSE=1 "$OUT/pi" --version 2>&1)
		grep -Eq '\[aot\] image: [0-9]+ bytes' <<<"$check" && grep -q "Pi-Bolt " <<<"$check" || die "the Bun 1.5+ AOT executable failed check:"$'\n'"$check"
	else
		check=$("$OUT/pi" --version 2>&1)
		grep -q "Pi-Bolt " <<<"$check" || die "the Bun 1.5+ JIT executable did not report Pi-Bolt version:"$'\n'"$check"
	fi
else
	check=$(BUN_STATIC_HEAP_VERBOSE=1 "$OUT/pi" --version 2>&1)
	grep -q "image registered: true" <<<"$check" || die "the executable does not use its compiled code:"$'\n'"$check"
fi
executable="$OUT/pi"; [ -f "$OUT/pi-bin" ] && executable="$OUT/pi-bin"
# macOS: on 1.4.x builds with darwin-launcher, list the hot pages of pi-bin for cold read-ahead.
if [ "$PIBOLT_OS" = darwin ] && [ -f "$OUT/pi-bin" ]; then
	python3 "$PIBOLT_ROOT/scripts/lib/darwin_hot_pages.py" "$OUT" || { rm -f "$OUT/pi-bin.hot" "$OUT/pi-bin.headless.hot"; log "no pi-bin.hot (see above)"; }
fi
# Keep pi usable as a standalone executable. The npm launcher uses the optional
# companion to overlap Linux executable reads with startup on a cold page cache.
if [[ "$PIBOLT_OS" = linux && ( "$JIT" = off || "$PIBOLT_PLATFORM" = linux-x64 ) && -z "$PLUGINS" ]]; then
	hot_dir="$(mktemp -d "${TEMP_DIR%/}/pibolt-pages.XXXXXX")"
	CLEANUP_PATHS+=("$hot_dir")
	if python3 "$PIBOLT_ROOT/scripts/lib/linux_hot_pages.py" "$OUT/pi" >"$hot_dir/linux-hot-pages.h" &&
		"${CC:-cc}" -static -Os -s -ffunction-sections -fdata-sections -Wl,--gc-sections -Wall -Wextra -I"$hot_dir" "$PIBOLT_ROOT/scripts/lib/linux-launcher.c" -o "$hot_dir/pi-start"; then
		mv "$hot_dir/pi-start" "$OUT/pi-start"
	else
		log "Linux startup profile unavailable; using pi directly"
	fi
	rm -rf "$hot_dir"
fi
log "done: $OUT/pi ($(du -h "$executable" | cut -f1), $(tail -1 <<<"$check"))"

# The compile kit: what this build read and how it was compiled, for `pi-bolt compile` (packages/coding-agent/src/pi-bolt-compile.ts).
if [ -n "$KIT" ]; then
	record="$(mktemp "${TEMP_DIR%/}/pibolt-kit.XXXXXX")"
	CLEANUP_PATHS+=("$record")
	python3 -c 'import json, sys
trim = open(sys.argv[2]).read() if sys.argv[2] else ""
argv = sys.argv[3:]
n = int(argv[0]); env = argv[1:1 + n]; argv = argv[1 + n:]
n = int(argv[0]); args = argv[1:1 + n]; entries = argv[1 + n:]
json.dump({"env": dict(e.split("=", 1) for e in env), "args": args, "entries": entries, **({"trim": json.loads(trim)} if trim else {})}, open(sys.argv[1], "w"), indent=1)' \
		"$record" "$TRIM_RECORD" "${#BUILD_ENV[@]}" "${BUILD_ENV[@]}" "${#BUILD_ARGS[@]}" "${BUILD_ARGS[@]}" "${ENTRIES[@]}"
	"$BUN" "$PIBOLT_ROOT/scripts/make-kit.mjs" --bun "$BUN" --pi "$(realpath "$PI_DIR")" --agent "$AGENT" --record "$record" \
		--profile "$PROFILE" --platform "$PIBOLT_RELEASE_PLATFORM" --version "$PIBOLT_VERSION" --out "$(abspath "$KIT")"
	rm -f "$record"
fi
