#!/usr/bin/env bash
# The release comparison's measurements, one group at a time, for the builds fetch-builds.sh wrote (WORK/builds, WORK/exts; the
# first build is the baseline). The same commands on GitHub's runners (bench-compare.yml), on a Mac (run-mac.sh) and on a
# Linux machine (run-linux.sh).
#
# Usage: suite.sh --group GROUP[,GROUP...] --work DIR --results DIR [--cpu CPU] [--cpus LIST] [--tree DIR]
#   GROUP    startup, streaming, transcript, session (the suites of the 1.0.0 comparison), turns (the rows of the 1.5.0 notes
#            the 1.0.0 suites lack: turns deep into a session, resuming one, a large write, startup in a home as after daily
#            use), agents (subagents, the first tool calls, search), or all
#   --cpu    the one CPU Pi is pinned to in every group but agents (Linux; GitHub's runners: 1)
#   --cpus   the CPUs the agent work is pinned to (Linux, a shared machine; default: every CPU)
#   --tree   the source tree grep and find search (default: this repository)
# Every step writes RESULTS/NAME.txt (and its JSONL); a step that fails is reported and the group goes on. RESULTS/all.txt
# has everything with the load average before each step, RESULTS/steps.txt how long each step took.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT" || exit 1
GROUPS_=""; WORK=""; RESULTS=""; CPU=""; CPUS=""; TREE=$ROOT
while [ $# -gt 0 ]; do
	case "$1" in
	--group) GROUPS_=$2; shift ;;
	--work) WORK=$2; shift ;;
	--results) RESULTS=$2; shift ;;
	--cpu) CPU=$2; shift ;;
	--cpus) CPUS=$2; shift ;;
	--tree) TREE=$2; shift ;;
	*) echo "unknown option $1" >&2; exit 2 ;;
	esac
	shift
done
[ -n "$GROUPS_" ] && [ -n "$WORK" ] && [ -n "$RESULTS" ] || { sed -n '6,13p' "$0" >&2; exit 2; }
[ "$GROUPS_" = all ] && GROUPS_=startup,streaming,transcript,session,turns,agents
mkdir -p "$RESULTS"
WORK=$(cd "$WORK" && pwd); RESULTS=$(cd "$RESULTS" && pwd)

B=(); while IFS= read -r b; do [ -n "$b" ] && B+=(--build "$b"); done <"$WORK/builds"
E=(); while IFS= read -r e; do [ -n "$e" ] && E+=(--build-extension "$e"); done <"$WORK/exts"
[ ${#B[@]} -gt 0 ] || { echo "no builds in $WORK/builds" >&2; exit 1; }
BASE=$(head -n 1 "$WORK/builds" | cut -d= -f1)
C=(); [ -n "$CPU" ] && C=(--cpus "$CPU")
A=(); [ -n "$CPUS" ] && A=(--cpus "$CPUS")

load() { if [ -r /proc/loadavg ]; then cut -d' ' -f1-3 /proc/loadavg; else sysctl -n vm.loadavg | tr -d '{}' | xargs; fi; }
run() {
	local name=$1 out=$2 start=$SECONDS status
	shift 2
	echo "## $name (load $(load), $(date -u +%H:%M:%SZ))" | tee -a "$RESULTS/all.txt"
	"$@" 2>&1 | grep --line-buffered -vE 'round [0-9]+/' | tee "$RESULTS/$out" | tee -a "$RESULTS/all.txt"
	status=${PIPESTATUS[0]}
	[ "$status" -eq 0 ] || echo "$name failed (exit $status)" | tee -a "$RESULTS/all.txt"
	[ -s "$RESULTS/$out" ] || echo "$name printed nothing" | tee -a "$RESULTS/all.txt"
	printf '%-28s %6d s  exit %d  load before %s\n' "$name" $((SECONDS - start)) "$status" "$(load)" >>"$RESULTS/steps.txt"
}

for group in ${GROUPS_//,/ }; do
	case "$group" in
	startup)
		run benchmark benchmark.txt python3 bench/benchmark.py --runs 21 --warmup 3 "${C[@]}" "${B[@]}" --baseline "$BASE" --out "$RESULTS/benchmark.jsonl"
		run idle idle.txt python3 bench/idle.py --seconds 20 --rounds 2 "${B[@]}"
		run "idle 120 s" idle-120.txt python3 bench/idle.py --seconds 120 --rounds 1 "${B[@]}"
		;;
	streaming)
		for i in 1 2 3; do run "long_answer $i" "long_answer-$i.txt" python3 bench/long_answer.py --sizes 20000,60000 "${C[@]}" "${B[@]}"; done
		run tmux_load tmux_load.txt python3 bench/tmux_load.py --steps md:20000,write:50 "${C[@]}" "${B[@]}"
		# (write:50,200,400 in one session: the 400 KB file written by the model.)
		run pauses pauses.txt python3 bench/pauses.py "${C[@]}" "${B[@]}" --out "$RESULTS/pauses.jsonl"
		;;
	transcript)
		# One size per run, so that a build that fails one does not lose the others; two rounds each, for the medians.
		for n in 0 2292 4000; do
			run "long_transcript $n" "long_transcript-$n.txt" python3 bench/long_transcript.py --entries "$n" --mode fullscreen,regular \
				--rounds 2 --quit-timeout 60 "${C[@]}" "${B[@]}" --json "$RESULTS/long_transcript.jsonl"
		done
		run "long_transcript keys" long_transcript-keys.txt python3 bench/long_transcript.py --entries 2292 --mode fullscreen,regular --keys \
			--rounds 2 --quit-timeout 60 "${C[@]}" "${B[@]}" --json "$RESULTS/long_transcript-keys.jsonl"
		;;
	session)
		for i in 1 2; do run "long_session $i" "long_session-$i.txt" python3 bench/long_session.py --prompts 40 --every 20 "${C[@]}" "${B[@]}" --out "$RESULTS/long.jsonl"; done
		;;
	turns)
		run turns turns.txt python3 bench/turn_cost.py "${B[@]}" --turns 100,300,1000 --mode rpc,tui --rounds 2 "${C[@]}" --out "$RESULTS/turns.jsonl"
		run resume resume.txt python3 bench/session_load.py "${B[@]}" --turns 1000,3000 --runs 7 "${C[@]}" --out "$RESULTS/resume.jsonl"
		run "large write" large_write.txt python3 bench/large_write.py "${B[@]}" --sizes 50,200 "${C[@]}"
		run "startup, realistic home" startup-realistic.txt python3 bench/benchmark.py "${B[@]}" --runs 12 --warmup 2 \
			--scenarios startup,headless,interactive --home realistic "${C[@]}" --baseline "$BASE" --out "$RESULTS/startup-realistic.jsonl"
		;;
	agents)
		run subagents subagents.txt python3 bench/subagents_scale.py "${B[@]}" "${E[@]}" --agents 10,50,100 --runs 5 --warmup 1 --pace-ms 2 \
			"${A[@]}" --out "$RESULTS/subagents.jsonl"
		run early-tools early-tools.txt python3 bench/early_tools.py "${B[@]}" --runs 11 "${A[@]}" --jsonl "$RESULTS/early-tools.jsonl"
		run search search.txt python3 bench/search_bench.py "${B[@]}" --tree "$TREE" --corpus bench/search-corpus/pibolt.json --repeat 3 \
			--rounds 2 --direct --out "$RESULTS/search.jsonl"
		;;
	*) echo "unknown group $group" >&2; exit 2 ;;
	esac
done
