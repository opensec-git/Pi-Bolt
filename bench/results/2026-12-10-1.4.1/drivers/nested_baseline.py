"""nested.py's 8 Mi case, with the RPC process's private memory and CPU also read before the edit is appended (after the
subscription's history arrived), to tell a different starting point from a different cost of the preview itself."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from records import b, run_record

# The fixture of nested.py, as it is there.
cut = "\n… (cut for the phone)"


def edit(args):
    return {"role":"assistant","content":[{"type":"toolCall","name":"edit","id":"edit-1","arguments":args}]}


def case(mib):
    line = '    return {"path": "src/main.ts", "label": "東京", "escaped": "\\\\n"}\n'
    replacement = (line * (mib * 2**20 // len(line) + 1))[:mib * 2**20]
    edits = [{"oldText":"original","newText":replacement}, {"oldText":"next","newText":"last"}]
    payload = {"type":"message","message":edit({"path":"src/main.ts","edits":edits})}
    size = len(json.dumps(payload,ensure_ascii=False).encode())
    compact = json.dumps(edits,ensure_ascii=False,separators=(",",":"))
    expected = edit({"path":"src/main.ts","edits":compact[:131072] + cut})
    digest = hashlib.sha256(json.dumps(expected,ensure_ascii=False).encode()).hexdigest()
    return payload, expected, digest, size


def before(pid, child):
    return dict(before_private_mib=b.harness.memory_mb(pid)["own"], before_cpu_ms=b.harness.cpu_ms(pid))


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--build", action="append", required=True)
parser.add_argument("--pairs", type=int, default=6)
parser.add_argument("--mib", type=int, default=8)
args = parser.parse_args()
builds = b.parse_builds(args.build)
with b.fake_model() as port:
    record, expected, digest, size = case(args.mib)
    for pair in range(args.pairs):
        for build in builds if pair % 2 == 0 else reversed(builds):
            row = run_record(build, port, size, record, expected, digest, before_append=before)
            print(json.dumps(dict(build=build.name, pair=pair, source_mib=args.mib, **row)), flush=True)
