#!/usr/bin/env bash
# The release comparison on this Mac (Apple silicon): the darwin-arm64 archives of the releases, downloaded and checked as the
# workflow does (bench/compare/fetch-builds.sh: SHA256SUMS, its signature where published, the pinned opensec-pi-subagents by
# URL + integrity), then every group of bench/compare/suite.sh in turn (macOS cannot pin a process to a core: nothing is pinned,
# so the machine must be quiet; the load before each step is in the results).
#
# Usage: run-mac.sh [--work DIR] [--group GROUP[,GROUP...]] [--fetch-only] [--max-load N] [--force] [TAG ...]
#   --work        where the archives, builds and results go (default: ../bench-160-mac next to this worktree)
#   --group       default all: startup, streaming, transcript, session, turns, agents
#   --fetch-only  download, check and unpack, then stop
#   --max-load    refuse to start while the 1-minute load average is above N (default 3); --force starts anyway
#   TAG           default: bolt-v1.0.0 bolt-v1.5.0 pi-bolt-v1.6.0 (the first is the baseline)
# Results: WORK/results-<UTC time>/ (a new folder per run: the harnesses append to their JSONL files).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(dirname "$HERE")/bench-160-mac
GROUP=all; FETCH_ONLY=""; MAX_LOAD=3; FORCE=""; TAGS=()
while [ $# -gt 0 ]; do
	case "$1" in
	--work) WORK=$2; shift ;;
	--group) GROUP=$2; shift ;;
	--fetch-only) FETCH_ONLY=1 ;;
	--max-load) MAX_LOAD=$2; shift ;;
	--force) FORCE=1 ;;
	-h | --help) sed -n '7,14p' "$0"; exit 0 ;;
	-*) echo "unknown option $1" >&2; exit 2 ;;
	*) TAGS+=("$1") ;;
	esac
	shift
done
[ ${#TAGS[@]} -gt 0 ] || TAGS=(bolt-v1.0.0 bolt-v1.5.0 pi-bolt-v1.6.0)
[ "$(uname -s)-$(uname -m)" = Darwin-arm64 ] || { echo "run-mac.sh: this is for macOS on Apple silicon" >&2; exit 1; }

missing=()
for tool in gh openssl curl python3 tmux rg fd cc git; do command -v "$tool" >/dev/null || missing+=("$tool"); done
[ ${#missing[@]} -eq 0 ] || { echo "run-mac.sh: missing ${missing[*]} (brew install gh openssl@3 tmux ripgrep fd; xcode-select --install)" >&2; exit 1; }
case "$(openssl version)" in LibreSSL*) echo "run-mac.sh: openssl is LibreSSL; put OpenSSL 3+ first on PATH (pkeyutl -rawin)" >&2; exit 1 ;; esac

mkdir -p "$WORK"
WORK=$(cd "$WORK" && pwd)
STAMP=$(date -u +%Y%m%dT%H%MZ)
RESULTS=$WORK/results-$STAMP
mkdir -p "$RESULTS"

bash "$HERE/bench/compare/fetch-builds.sh" --plat darwin-arm64 --work "$WORK/work" --results "$RESULTS" "${TAGS[@]}"
# The tree grep and find search: this commit's files, as the runners' checkout has them.
rm -rf "$WORK/tree" && mkdir -p "$WORK/tree"
git -C "$HERE" archive HEAD | tar -x -C "$WORK/tree"
[ -z "$FETCH_ONLY" ] || { echo "fetched into $WORK/work; results folder $RESULTS"; exit 0; }

load1=$(sysctl -n vm.loadavg | awk '{ print $2 }')
if awk -v l="$load1" -v m="$MAX_LOAD" 'BEGIN { exit !(l > m) }' && [ -z "$FORCE" ]; then
	echo "run-mac.sh: load average $load1 is above $MAX_LOAD; close what is running (or --force, and say so with the results)" >&2
	exit 1
fi
{
	echo "machine: $(sysctl -n machdep.cpu.brand_string), $(sysctl -n hw.ncpu) CPUs, $(($(sysctl -n hw.memsize) >> 30)) GB; $(sw_vers -productName) $(sw_vers -productVersion) ($(sw_vers -buildVersion))"
	echo "power: $(pmset -g batt | head -n 1 | sed "s/Now drawing from //; s/'//g"); low power mode $(pmset -g | awk '/lowpowermode/ { print $2 }')"
	echo "load at start: $(sysctl -n vm.loadavg)"
	echo "python: $(python3 --version), tmux: $(tmux -V), $(rg --version | head -n 1), $(fd --version)"
	echo "bench: $(git -C "$HERE" rev-parse HEAD); groups: $GROUP; not pinned (macOS)"
} | tee "$RESULTS/environment.txt"

# (caffeinate: no idle sleep while it runs.)
caffeinate -i bash "$HERE/bench/compare/suite.sh" --group "$GROUP" --work "$WORK/work" --results "$RESULTS" --tree "$WORK/tree" \
	2>&1 | tee "$RESULTS/run.log"
echo "load at end: $(sysctl -n vm.loadavg)" | tee -a "$RESULTS/environment.txt"
echo "done: $RESULTS"
