#!/usr/bin/env python3
"""bench/fake_model.py, but a kept-alive connection is closed (reset, unanswered) when the next request arrives on it: what a
server that closes idle connections does to a request sent on one just as it closes. Every model turn after the first in a
connection then meets a closed connection. Counts connections and resets in COUNTS (JSON, rewritten after each).

Usage: fake_model_resets.py PORT COUNTS"""
import json
import socket
import struct
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
import fake_model  # noqa: E402

LOCK = threading.Lock()
COUNTS = {"connections": 0, "requests": 0, "resets": 0}


def record(key):
    with LOCK:
        COUNTS[key] += 1
        Path(sys.argv[2]).write_text(json.dumps(COUNTS))


class Handler(fake_model.Handler):
    def setup(self):
        super().setup()
        self.answered = 0
        record("connections")

    def do_POST(self):
        if self.answered >= 1:
            # (A reset: SO_LINGER 0, then close. The request is never read past its headers, nor answered.)
            record("resets")
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            self.close_connection = True
            self.connection.close()
            return
        self.answered += 1
        record("requests")
        super().do_POST()


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
