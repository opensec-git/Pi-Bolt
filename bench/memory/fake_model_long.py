#!/usr/bin/env python3
"""A fake OpenAI-compatible model for long memory sessions (bench/memory/account.py). The prompt `SCENARIO long CWD <dir>`
gets four tool turns with large outputs and a Markdown answer of about 4 KB:

  1. bash: `seq 1 60000` (about 400 KB of output: Pi keeps the last 2,000 lines / 50 KB and saves the rest to a file)
  2. read: big/data.txt, a 250 KB file the first prompt writes (Pi returns the first 2,000 lines / 50 KB)
  3. grep: a pattern with 25 matches in big/data.txt
  4. bash: a short command

So every prompt is 5 model turns and some 150 KB of tool results in the conversation: 100 prompts make 500 turns and a
conversation of about 15 MB. Other scenarios are fake_model_stress.py's.

Usage: fake_model_long.py PORT [--pace-ms N]"""

import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import fake_model_stress as stress  # noqa: E402
from fake_model_stress import (  # noqa: E402
    BIG_FILE, MARKDOWN, encode_anthropic, encode_completions, encode_responses, read_conversation,
)

LONG = [
    [("bash", {"command": "seq 1 60000"})],
    [("read", {"path": "big/data.txt"})],
    [("grep", {"pattern": "line 00[0-9][0-9]00 ", "path": "big", "limit": 200})],
    [("bash", {"command": "echo done; ls big | wc -l"})],
]
# (A quarter of BIG_FILE: 2,500 lines, 250 KB. The whole 1 MB in one write call counts as 300,000 tokens.)
WRITE = [("write", {"path": "big/data.txt", "content": "".join(BIG_FILE.splitlines(True)[:2500])})]


class Handler(stress.Handler):
    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        req = json.loads(raw or b"{}")
        path = self.path.split("?", 1)[0]
        api = "anthropic" if path.endswith("/messages") else "responses" if path.endswith("/responses") else "completions"
        scenario, cwd, turn, results, prompts = read_conversation(api, req)
        if scenario != "long":
            # (stress.Handler reads the body itself: hand it back.)
            self.rfile = io.BufferedReader(io.BytesIO(raw))
            return super().do_POST()
        encode = {"completions": encode_completions, "anthropic": encode_anthropic, "responses": encode_responses}[api]
        steps = ([WRITE] if prompts == 1 else []) + LONG
        intro = f"Turn {turn + 1} of prompt {prompts}. "
        if turn < len(steps):
            return self.stream(encode(turn, [intro], steps[turn], 4096))
        body = "".join(MARKDOWN.replace("{n}", f"{prompts}.{n}") for n in range(4))
        texts = [intro] + [body[i:i + 24] for i in range(0, len(body), 24)] + [f"\n\nDone: long, answer {prompts}."]
        self.stream(encode(turn, texts, None, 0))


if __name__ == "__main__":
    port = int(sys.argv[1])
    if "--pace-ms" in sys.argv:
        stress.PACE = float(sys.argv[sys.argv.index("--pace-ms") + 1]) / 1000
    stress.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
