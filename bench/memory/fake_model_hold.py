#!/usr/bin/env python3
"""fake_model.py that holds its answer to the Nth request for a while, so that a `pi -p` can be measured before it exits:
it creates HOLD_FILE, waits HOLD_SECONDS, removes it and answers.

Usage: fake_model_hold.py PORT   env HOLD_AT (default 5: the final answer of benchmark.py's headless prompt), HOLD_FILE,
HOLD_SECONDS (default 3)"""

import os
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import fake_model  # noqa: E402

COUNT = 0
LOCK = threading.Lock()


class Handler(fake_model.Handler):
    def do_POST(self):
        global COUNT
        with LOCK:
            COUNT += 1
            n = COUNT
        if n == int(os.environ.get("HOLD_AT", "5")) and os.environ.get("HOLD_FILE"):
            Path(os.environ["HOLD_FILE"]).write_text(str(n))
            time.sleep(float(os.environ.get("HOLD_SECONDS", "3")))
            Path(os.environ["HOLD_FILE"]).unlink(missing_ok=True)
        super().do_POST()


if __name__ == "__main__":
    fake_model.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
