#!/usr/bin/env bash
# Says "true" when the checked out commit is the merge of a pull request whose own run of a workflow passed on the same files,
# else "false": a push to pi-bolt then does not wait for macOS machines, which are scarce, to test the same code again.
# (The same files: the merge has the tree of the pull request's last commit, so pi-bolt had nothing that commit lacked.)
#
# Usage: scripts/tested-in-pr.sh ci.yml     (needs GH_TOKEN with actions: read, and the commit's parents)
set -euo pipefail
workflow=$1
if [ "${GITHUB_EVENT_NAME:-}" != push ] || [[ "${GITHUB_REF:-}" != refs/heads/* ]] || ! head=$(git rev-parse -q --verify 'HEAD^2') ||
	[ "$(git rev-parse 'HEAD^{tree}')" != "$(git rev-parse "$head^{tree}")" ]; then
	echo false
	exit 0
fi
passed=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$workflow/runs?head_sha=$head&event=pull_request&status=success" \
	--jq .total_count 2>/dev/null) || passed=0
if [[ "$passed" =~ ^[1-9][0-9]*$ ]]; then echo true; else echo false; fi
