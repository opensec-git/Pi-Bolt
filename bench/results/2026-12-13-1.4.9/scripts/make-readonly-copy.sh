#!/bin/bash
# make-readonly-copy.sh SRC DST: a copy of an unpacked extension package whose package.json declares read-only messages
# ("pi": {"messages": "read-only"}); nothing else changes.
set -euo pipefail
rm -rf "$2"; cp -R "$1" "$2"
python3 -I - "$2/package.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p))
d.setdefault("pi", {})["messages"] = "read-only"
open(p, "w").write(json.dumps(d, indent=2) + "\n")
PY
diff -r "$1" "$2" || true
