#!/usr/bin/env python3
"""A fake OpenAI-compatible model that replays a list of grep and find tool calls, one per model turn, then answers
"Done: searches replayed." (search_bench.py).

Usage: fake_model_search.py PORT STEPS.json [EVICT_TREE|- EVERY [TURNS_LOG]], where STEPS.json is a list of {"tool": "grep" | "find",
"args": {...}}. With EVICT_TREE (Linux), the tree's file pages are dropped from the page cache before every EVERY-th call is sent
(search_bench.py --cold): before the call starts, so that its time is not counted."""

import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STEPS = json.load(open(sys.argv[2])) if len(sys.argv) > 2 else []
EVICT = (sys.argv[3], int(sys.argv[4])) if len(sys.argv) > 4 and sys.argv[3] != "-" else None
# With TURNS_LOG, each request's arrival and each answer's end (time.monotonic(), seconds) are appended to it: the time from a
# tool call sent to the next request is the call's whole cost as the model sees it, whenever Pi writes its events.
TURNS_LOG = sys.argv[5] if len(sys.argv) > 5 else None


def log_turn(kind, turn):
    if TURNS_LOG:
        with open(TURNS_LOG, "a") as f:
            f.write(f"{kind} {turn} {time.monotonic():.6f}\n")


def chunk(delta=None, finish=None):
    return b"data: " + json.dumps({"id": "fake", "object": "chat.completion.chunk", "model": "fake-model",
                                   "choices": [{"index": 0, "delta": delta or {}, "finish_reason": finish}]}).encode() + b"\n\n"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        body = json.dumps({"object": "list", "data": [{"id": "fake-model", "object": "model"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        turn = sum(1 for m in req.get("messages", []) if m.get("role") == "tool")
        log_turn("request", turn)
        out = [chunk({"role": "assistant", "content": ""})]
        if turn < len(STEPS):
            step = STEPS[turn]
            if EVICT and turn % EVICT[1] == 0:
                from search_bench import evict
                evict(EVICT[0])
            out.append(chunk({"tool_calls": [{"index": 0, "id": f"call_{turn}", "type": "function",
                                               "function": {"name": step["tool"], "arguments": json.dumps(step["args"])}}]}))
            out.append(chunk(finish="tool_calls"))
        else:
            out.append(chunk({"content": "Done: searches replayed."}))
            out.append(chunk(finish="stop"))
        out.append(b"data: [DONE]\n\n")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        for piece in out:
            self.wfile.write(f"{len(piece):x}\r\n".encode() + piece + b"\r\n")
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()
        log_turn("sent", turn)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
