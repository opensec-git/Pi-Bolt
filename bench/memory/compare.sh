#!/usr/bin/env bash
# Runs account.py for several builds interleaved, alternating their order every round, into one JSONL file.
# Usage: compare.sh OUT ROUNDS "name=launcher" "name=launcher" ... -- account.py arguments (without --build and --out)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$1"; rounds="$2"; shift 2
builds=()
while [ $# -gt 0 ] && [ "$1" != "--" ]; do builds+=("$1"); shift; done
[ "${1:-}" = "--" ] && shift
for r in $(seq "$rounds"); do
	order=("${builds[@]}")
	if [ $((r % 2)) -eq 0 ]; then
		order=(); for ((i = ${#builds[@]} - 1; i >= 0; i--)); do order+=("${builds[$i]}"); done
	fi
	for b in "${order[@]}"; do
		python3 "$here/account.py" --build "$b" --out "$out" "$@" 2>&1 | sed "s/^/[round $r] /" >&2
	done
done
