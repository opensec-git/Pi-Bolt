#!/usr/bin/env bash
# The release comparison: two builds of Pi-Bolt (the previous release and the new one) on the same machine, the measurements
# most used first: subagents, tool calls, long sessions, streaming, startup, idle. One folder of results per run.
#
# Usage: bench/release-suite.sh OUT OLD NEW [--old-name NAME] [--new-name NAME] [--old-extension DIR] [--new-extension DIR]
#                               [--tree DIR] [--cpus LIST] [--quick] [--only STEP[,STEP...]]
#   OLD, NEW         the two Pi-Bolt executables (a release's pi, or pi-start on Linux)
#   --old-extension  the opensec-pi-subagents folder the old build is measured with (the version its release pins); likewise
#   --new-extension  for the new one. Without them the subagents step is left out.
#   --tree           the source tree grep and find search (default: this repository)
#   --cpus           pin the runs to these CPUs where a harness can (a shared machine)
#   --quick          fewer runs, to try the suite
#   --only           only these steps: subagents, tools, early-tools, search, write, session, turns, answer, startup, idle
# Each step writes its own log and JSONL in OUT and the suite goes on when one fails; OUT/summary.txt lists what ran.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

OUT="${1:?results directory}"; OLD="${2:?old build}"; NEW="${3:?new build}"; shift 3
OLD_NAME=old; NEW_NAME=new; OLD_EXT=""; NEW_EXT=""; TREE="$PWD"; CPUS=""; QUICK=""; ONLY=""
while [ $# -gt 0 ]; do
	case "$1" in
	--old-name) OLD_NAME="$2"; shift ;;
	--new-name) NEW_NAME="$2"; shift ;;
	--old-extension) OLD_EXT="$2"; shift ;;
	--new-extension) NEW_EXT="$2"; shift ;;
	--tree) TREE="$2"; shift ;;
	--cpus) CPUS="$2"; shift ;;
	--quick) QUICK=1 ;;
	--only) ONLY=",$2,"; shift ;;
	*) echo "unknown option $1" >&2; exit 2 ;;
	esac
	shift
done
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
BUILDS=(--build "$OLD_NAME=$OLD" --build "$NEW_NAME=$NEW")
PIN=(); [ -n "$CPUS" ] && PIN=(--cpus "$CPUS")
SUMMARY="$OUT/summary.txt"
{ echo "release suite $(date -u +%Y-%m-%dT%H:%M:%SZ) on $(uname -srm)"; echo "$OLD_NAME: $("$OLD" --version 2>&1 | head -1)"; echo "$NEW_NAME: $("$NEW" --version 2>&1 | head -1)"; } >"$SUMMARY"

runs() { if [ -n "$QUICK" ]; then echo "$1"; else echo "$2"; fi; }
step() {
	local name=$1; shift
	if [ -n "$ONLY" ] && [[ "$ONLY" != *",$name,"* ]]; then return; fi
	local start=$SECONDS
	echo "==> $name: $*" | tee -a "$SUMMARY"
	if "$@" >"$OUT/$name.log" 2>&1; then
		echo "    ok ($((SECONDS - start)) s)" | tee -a "$SUMMARY"
	else
		echo "    FAILED ($((SECONDS - start)) s): $(tail -n 3 "$OUT/$name.log" | tr '\n' ' ')" | tee -a "$SUMMARY"
	fi
}

# 1. Subagents: N background agents through opensec-pi-subagents, each release with the version it pins, the model's
#    streaming paced as a model's.
if [ -n "$OLD_EXT" ] && [ -n "$NEW_EXT" ]; then
	step subagents python3 bench/subagents_scale.py "${BUILDS[@]}" --build-extension "$OLD_NAME=$OLD_EXT" \
		--build-extension "$NEW_NAME=$NEW_EXT" --agents "$(runs 10,50 10,50,100)" --runs "$(runs 1 3)" --warmup 1 --pace-ms 2 \
		"${PIN[@]}" --out "$OUT/subagents.jsonl"
fi
# 2. Tool calls: every tool end to end, the first tool calls of a session, search, a large write.
step tools python3 bench/e2e_tools.py --reference "$OLD_NAME=$OLD" --build "$NEW_NAME=$NEW"
step early-tools python3 bench/early_tools.py "${BUILDS[@]}" --runs "$(runs 3 11)" "${PIN[@]}" --jsonl "$OUT/early-tools.jsonl"
step search python3 bench/search_bench.py "${BUILDS[@]}" --tree "$TREE" --corpus bench/search-corpus/pibolt.json \
	--repeat "$(runs 1 3)" --rounds "$(runs 1 2)" --direct --out "$OUT/search.jsonl"
step write python3 bench/large_write.py "${BUILDS[@]}" --sizes 50,200 "${PIN[@]}"
# 3. Long sessions: 40 prompts with tool calls, and the cost of one turn deep into a session.
step session python3 bench/long_session.py "${BUILDS[@]}" --prompts "$(runs 10 40)" --every "$(runs 5 20)" "${PIN[@]}" \
	--out "$OUT/session.jsonl"
step turns python3 bench/turn_cost.py "${BUILDS[@]}" --turns "$(runs 100 100,300,1000)" --mode rpc,tui --rounds "$(runs 1 2)" \
	"${PIN[@]}" --out "$OUT/turns.jsonl"
# 4. Streaming a long answer.
step answer python3 bench/long_answer.py "${BUILDS[@]}" "${PIN[@]}"
# 5. Startup: pi --version, pi -p and an interactive session, in a home as it is after daily use.
step startup python3 bench/benchmark.py "${BUILDS[@]}" --runs "$(runs 3 12)" --warmup 2 --scenarios startup,headless,interactive \
	--home realistic "${PIN[@]}" --out "$OUT/startup.jsonl"
# 6. Idle.
step idle python3 bench/idle.py "${BUILDS[@]}" --seconds "$(runs 10 30)" --rounds "$(runs 1 2)"
echo "done $(date -u +%Y-%m-%dT%H:%M:%SZ)" | tee -a "$SUMMARY"
