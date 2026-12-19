#!/usr/bin/env bash
# Records the runtime's profile for profile-guided optimization (Linux): builds the runtime instrumented (LLVM IR PGO), builds
# Pi with it, runs the release suite's workloads with that Pi against the local fake model (bench/release-suite.sh --quick:
# tool calls, search, a long session, turns, a long answer, startup; subagents with --extension), and merges what they counted
# into profiles/runtime-<platform>.profdata.xz, which scripts/build-runtime.sh optimizes the runtime with. Record it again when
# the engine changed (the patches or sources.json): code that changed since is built without a profile.
# Usage: scripts/train-runtime-pgo.sh [--extension DIR] [-jN]
#   --extension  an opensec-pi-subagents folder, for the subagents workload
# Needs what scripts/build-runtime.sh needs, a built Pi (scripts/prepare-pi.sh), python3, and llvm-profdata, rg and fd on PATH.
source "$(dirname "$0")/lib/common.sh"
[ "$PIBOLT_OS" = linux ] || die "the runtime's profile is recorded on Linux"
JOBS=(); EXTENSION=""
while [ $# -gt 0 ]; do
	case "$1" in
	--extension) EXTENSION="$(abspath "$2")"; shift ;;
	-j*) JOBS=("$1") ;;
	*) die "unknown option $1" ;;
	esac
	shift
done
need python3; need llvm-profdata; need xz; need "${CC:-cc}"
TRAIN="$PIBOLT_WORK/pgo-train"
rm -rf "$TRAIN"; mkdir -p "$TRAIN/raw" "$TRAIN/build-raw"
"$PIBOLT_ROOT/scripts/build-runtime.sh" --pgo-generate "$TRAIN/build-raw" "${JOBS[@]}"
# (What building Pi runs is not what Pi runs: its counts go elsewhere.)
LLVM_PROFILE_FILE="$TRAIN/build-raw/build-%p.profraw" PIBOLT_BUN="$PIBOLT_WORK/runtime-pgo-gen/bun" \
	"$PIBOLT_ROOT/scripts/build-pi.sh" --out "$TRAIN/pi"
"${CC:-cc}" -shared -fPIC -O2 -o "$TRAIN/pgo-flush.so" "$PIBOLT_ROOT/scripts/lib/pgo-flush.c"
PI="$TRAIN/pi/pi-start"; [ -x "$PI" ] || PI="$TRAIN/pi/pi"
STEPS="tools,early-tools,search,write,session,turns,answer,startup"
SUITE=(--quick --only "$STEPS")
[ -n "$EXTENSION" ] && SUITE=(--quick --only "subagents,$STEPS" --old-extension "$EXTENSION" --new-extension "$EXTENSION")
log "training: the release suite's workloads with $PI"
# (The suite of the Pi that is built, which searches its own tree.)
LLVM_PROFILE_FILE="$TRAIN/raw/pi-%p-%m.profraw" LD_PRELOAD="$TRAIN/pgo-flush.so" \
	"$PIBOLT_PI/bench/release-suite.sh" "$TRAIN/suite" "$PI" "$PI" --tree "$PIBOLT_PI" "${SUITE[@]}" || true
grep -q FAILED "$TRAIN/suite/summary.txt" && warn "a workload failed (above): its counts are partial"
count=$(find "$TRAIN/raw" -name '*.profraw' | wc -l)
[ "$count" -gt 0 ] || die "the training wrote no profile"
OUT="$PIBOLT_ROOT/profiles/runtime-$PIBOLT_PLATFORM.profdata"
llvm-profdata merge --num-threads=8 -o "$TRAIN/runtime.profdata" "$TRAIN/raw"
xz -9 -T0 -c "$TRAIN/runtime.profdata" >"$OUT.xz"
log "profile of $count processes: $OUT.xz ($(du -h "$OUT.xz" | cut -f1))"
