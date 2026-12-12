#!/usr/bin/env bash
# mkopt.sh DIR LAUNCHER NAME=VALUE...: DIR/pi-start (Linux) or DIR/pi (macOS) starts LAUNCHER with these environment
# variables, and DIR has the build's executable beside it (as account.py looks for it).
set -euo pipefail
dir="$1"; launcher="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"; shift 2
mkdir -p "$dir"
real="$(dirname "$launcher")"
if [ "$(uname)" = Darwin ]; then name=pi; ln -sf "$real/pi-bin" "$dir/pi-bin"; else name=pi-start; ln -sf "$real/pi" "$dir/pi"; fi
{ echo '#!/bin/sh'; for kv in "$@"; do echo "export $kv"; done; echo "exec \"$launcher\" \"\$@\""; } > "$dir/$name"
chmod +x "$dir/$name"
