#!/usr/bin/env bash
# The release comparison on the shared Linux x86-64 machine, driven from this Mac. Everything on the machine stays in
# ~/pi-bolt/w160-bench; it runs on CPUs 8-15 only (Pi pinned to CPU 8 in the one-CPU groups, the agent work on 8-15, the
# harness and the scripted model on 9-15), in a tmux session of our own (w160-bench); nothing of anyone else's is stopped.
#
# Usage: run-linux.sh prepare [TAG ...]   download and check the linux-x64 archives here (bench/compare/fetch-builds.sh), copy
#                                         them, the pinned opensec-pi-subagents tarballs and this commit's files to the machine,
#                                         check them again there and unpack them (each build answers --version; nothing else)
#        run-linux.sh start [GROUP,...]   start the groups (default all) in the background on the machine
#        run-linux.sh status              the run's progress (steps done, the log's tail, the machine's load)
#        run-linux.sh fetch               copy the results back to ../bench-160-linux/
#        run-linux.sh stop                end our tmux session (only ours)
# TAG defaults to bolt-v1.0.0 bolt-v1.5.0 pi-bolt-v1.6.0 (the first is the baseline).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
HOST=${HOST:-contactus_opensec_in@207.244.246.6}
RDIR=pi-bolt/w160-bench # (relative to the home folder on the machine)
LOCAL=$(dirname "$HERE")/bench-160-linux
SESSION=w160-bench
remote() { ssh -o BatchMode=yes "$HOST" "$@"; }

cmd=${1:-}; shift || true
case "$cmd" in
prepare)
	TAGS=("$@"); [ ${#TAGS[@]} -gt 0 ] || TAGS=(bolt-v1.0.0 bolt-v1.5.0 pi-bolt-v1.6.0)
	mkdir -p "$LOCAL"
	bash "$HERE/bench/compare/fetch-builds.sh" --plat linux-x64 --work "$LOCAL/work" --results "$LOCAL/fetch" --download-only "${TAGS[@]}"
	printf '%s\n' "${TAGS[@]}" >"$LOCAL/tags"
	remote "set -e; mkdir -p ~/$RDIR/bin ~/$RDIR/work/dl ~/$RDIR/work/ext; rm -rf ~/$RDIR/repo; mkdir ~/$RDIR/repo"
	git -C "$HERE" archive HEAD | remote "tar -x -C ~/$RDIR/repo"
	for tag in "${TAGS[@]}"; do
		v=${tag#pi-}; v=${v#bolt-v}
		rsync -a --delete -e "ssh -o BatchMode=yes" "$LOCAL/work/dl/$v/" "$HOST:$RDIR/work/dl/$v/"
	done
	rsync -a -e "ssh -o BatchMode=yes" "$LOCAL"/work/ext/*.tgz "$HOST:$RDIR/work/ext/"
	printf '%s\n' "${TAGS[@]}" | remote "cat >~/$RDIR/tags"
	remote bash -s -- "$RDIR" <<-'EOF'
		set -euo pipefail
		cd ~/"$1"
		# ripgrep and fd: our own copies (the machine has none on PATH).
		for t in rg fd; do
			[ -x bin/$t ] || cp ~/pi-bolt/w150-bench/bin/$t bin/$t
		done
		missing=""
		for t in python3 tmux taskset cc openssl curl xz; do command -v $t >/dev/null || missing="$missing $t"; done
		[ -z "$missing" ] || { echo "missing on the machine:$missing" >&2; exit 1; }
		[ "$(nproc)" -ge 16 ] || { echo "fewer than 16 CPUs" >&2; exit 1; }
		bash repo/bench/compare/fetch-builds.sh --plat linux-x64 --work work --results fetch --offline $(cat tags)
	EOF
	echo "prepared on $HOST:~/$RDIR"
	;;
start)
	GROUP=${1:-all}
	remote bash -s -- "$RDIR" "$SESSION" "$GROUP" <<-'EOF'
		set -euo pipefail
		cd ~/"$1"
		if tmux has-session -t "$2" 2>/dev/null; then echo "our tmux session $2 is still running (run-linux.sh status)" >&2; exit 1; fi
		[ -s work/builds ] || { echo "not prepared (run-linux.sh prepare)" >&2; exit 1; }
		stamp=$(date -u +%Y%m%dT%H%MZ); results=$PWD/results-$stamp
		mkdir -p "$results" && cp fetch/builds.txt "$results/"
		{
			echo "machine: $(uname -srm), $(nproc) CPUs, $(lscpu | sed -n 's/^Model name: *//p' | head -n 1); shared"
			echo "pinned: Pi on CPU 8 (one-CPU groups), agent work on 8-15, harness on 9-15"
			echo "load at start: $(cut -d' ' -f1-3 /proc/loadavg), $(who | wc -l) sessions logged in"
			echo "python: $(python3 --version), tmux: $(tmux -V), $(bin/rg --version | head -n 1), $(bin/fd --version)"
			echo "groups: $3"
		} | tee "$results/environment.txt"
		tmux new-session -d -s "$2" "PATH=$PWD/bin:\$PATH taskset -c 9-15 bash repo/bench/compare/suite.sh --group $3 --work work \
			--results $results --cpu 8 --cpus 8-15 --tree $PWD/repo >$results/run.log 2>&1; \
			echo \"load at end: \$(cut -d' ' -f1-3 /proc/loadavg)\" >>$results/environment.txt; echo done >>$results/run.log"
		echo "started: $HOST:~/$1/results-$stamp (tmux session $2)"
	EOF
	;;
status)
	remote bash -s -- "$RDIR" "$SESSION" <<-'EOF'
		cd ~/"$1" || exit 1
		latest=$(ls -d results-* 2>/dev/null | tail -n 1)
		tmux has-session -t "$2" 2>/dev/null && echo "running ($latest)" || echo "not running ($latest)"
		echo "load: $(cut -d' ' -f1-3 /proc/loadavg)"
		[ -n "$latest" ] && { cat "$latest/steps.txt" 2>/dev/null; echo ...; tail -n 5 "$latest/run.log" 2>/dev/null; }
	EOF
	;;
fetch)
	mkdir -p "$LOCAL"
	rsync -a -e "ssh -o BatchMode=yes" "$HOST:$RDIR/results-*" "$LOCAL/"
	ls -d "$LOCAL"/results-*
	;;
stop)
	remote "tmux kill-session -t $SESSION 2>/dev/null && echo stopped || echo 'not running'"
	;;
*)
	sed -n '6,13p' "$0"; exit 2 ;;
esac
