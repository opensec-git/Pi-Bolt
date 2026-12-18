#!/usr/bin/env python3
"""A fake OpenAI-compatible model for subagents_scale.py: a main agent that starts N background subagents at once
(opensec-pi-subagents' `Agent` tool), and the N subagents, all talking to this one server.

Who is asking is read from the request's first user message:

  SUBAGENTS-SPAWN <n>       the main agent. Its first turn is one assistant message with n `Agent` tool calls (background,
                            general-purpose), task k's prompt `SUBAGENT-TASK <k> ...`. After that each turn is a short
                            answer that counts the completion notifications (`<task-notification>`) in the conversation;
                            once all n are in, "All n subagent results received."
  SUBAGENT-TASK <k>         subagent k: three turns with one tool call each (read tasks/task-<k>.txt, bash echo, grep in that
                            file), then an answer that quotes what the tools returned. Each turn streams about 40 words of
                            prose first.

What happened is kept in memory and served as JSON at GET /stats: requests by who made them, when each subagent made its
first and last request (time.monotonic(), the clock the harness uses too: on Linux, Android and macOS it is the same for
every process), whether each tool result held what the tool should have returned, and when the spawn turn was sent.

Usage: fake_model_subagents.py PORT [--pace-ms N]"""

import json
import re
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WORDS = ("The task file lists a few lines of notes and the marker that identifies it so the agent reads it checks "
         "the shell and searches for the marker before it reports back to the main session ").split()
SPAWN = re.compile(r"SUBAGENTS-SPAWN (\d+)")
TASK = re.compile(r"SUBAGENT-TASK (\d+)")
# (The notification names the agent by its description, "Bench task <k>", and says how it ended.)
NOTIFIED = re.compile(r'<summary>Agent "Bench task (\d+)" (\w+)')

LOCK = threading.Lock()
STATS = {"requests": 0, "parent_requests": 0, "child_requests": 0, "unknown_requests": 0, "spawn_sent": None,
         "parent_first": None, "children": {}, "notified_max": 0}


def task_prompt(k: int) -> str:
    return (f"SUBAGENT-TASK {k}: read tasks/task-{k}.txt, check the shell with an echo, grep the file for its marker, "
            f"then report what you found in one short paragraph.")


def child_steps(k: int):
    """(tool, arguments, text its result must hold) for each tool turn of subagent k."""
    return [
        ("read", {"path": f"tasks/task-{k}.txt"}, f"marker-{k}-ok"),
        ("bash", {"command": f"echo subagent-{k}-shell-ok"}, f"subagent-{k}-shell-ok"),
        ("grep", {"pattern": f"marker-{k}-ok", "path": f"tasks/task-{k}.txt"}, f"marker-{k}-ok"),
    ]


def chunk(delta=None, finish=None, usage=None):
    body = {"id": "chatcmpl-bench", "object": "chat.completion.chunk", "created": 0, "model": "fake-model",
            "choices": [] if usage else [{"index": 0, "delta": delta or {}, "finish_reason": finish}]}
    if usage:
        body["usage"] = usage
    return f"data: {json.dumps(body)}\n\n".encode()


def text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(p.get("text", "") for p in content if isinstance(p, dict))
    return ""


def prose(n: int) -> list:
    return [chunk({"content": WORDS[i % len(WORDS)] + " "}) for i in range(n)]


def tool_calls(calls) -> list:
    """Chunks for several tool calls in one assistant message: (id, name, arguments) each, arguments in pieces."""
    out = []
    for index, (call_id, name, args) in enumerate(calls):
        out.append(chunk({"tool_calls": [{"index": index, "id": call_id, "type": "function",
                                           "function": {"name": name, "arguments": ""}}]}))
        text = json.dumps(args)
        for i in range(0, len(text), 64):
            out.append(chunk({"tool_calls": [{"index": index, "function": {"arguments": text[i:i + 64]}}]}))
    return out


def parent_turn(messages, n):
    """The main agent's turn: the spawn, then answers counting the notifications."""
    STATS["parent_requests"] += 1
    if STATS["parent_first"] is None:
        STATS["parent_first"] = time.monotonic()
    tool_messages = sum(1 for m in messages if m.get("role") == "tool")
    if tool_messages == 0:
        calls = [(f"call_agent_{k}", "Agent", {"prompt": task_prompt(k), "description": f"Bench task {k}",
                                               "subagent_type": "general-purpose", "run_in_background": True})
                 for k in range(n)]
        return [chunk({"content": f"Starting {n} background agents. "})] + tool_calls(calls) + [chunk(finish="tool_calls")], True
    notified = set()
    for m in messages:
        if m.get("role") == "user":
            notified.update(int(k) for k, _ in NOTIFIED.findall(text_of(m.get("content"))))
    STATS["notified_max"] = max(STATS["notified_max"], len(notified))
    if len(notified) >= n:
        text = f"All {n} subagent results received."
    elif notified:
        text = f"Received {len(notified)} of {n} subagent results; waiting for the rest."
    else:
        text = f"Spawned {n} agents; waiting for their results."
    return [chunk({"content": text}), chunk(finish="stop")], False


def child_turn(messages, k):
    """Subagent k's turn: the next tool call, or the answer once all tool results are in."""
    STATS["child_requests"] += 1
    now = time.monotonic()
    child = STATS["children"].setdefault(str(k), {"first": now, "requests": 0, "final": None, "checks": []})
    child["requests"] += 1
    child["last"] = now
    results = [text_of(m.get("content")) for m in messages if m.get("role") == "tool"]
    steps = child_steps(k)
    # (Each tool result is checked once, when the turn after it asks: its request is the first to hold it.)
    if results and len(child["checks"]) < len(results):
        child["checks"].append(steps[len(results) - 1][2] in results[-1])
    out = prose(40)
    if len(results) < len(steps):
        name, args, _ = steps[len(results)]
        out += tool_calls([(f"call_{k}_{len(results)}", name, args)]) + [chunk(finish="tool_calls")]
    else:
        child["final"] = now
        quoted = results[-1].strip().splitlines()[0][:80] if results[-1].strip() else "(empty)"
        out += [chunk({"content": f"\n\nTask {k} done: the file holds its marker ({quoted})."}), chunk(finish="stop")]
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self):
        super().setup()
        # (Small SSE writes are not held back for the client's delayed ACK: see fake_model.py.)
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

    def log_message(self, *args):
        pass

    def send_json(self, value):
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/stats"):
            with LOCK:
                self.send_json(STATS)
            return
        self.send_json({"object": "list", "data": [{"id": "fake-model", "object": "model"}]})

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        messages = req.get("messages", [])
        first_user = next((text_of(m.get("content")) for m in messages if m.get("role") == "user"), "")
        spawn = False
        with LOCK:
            STATS["requests"] += 1
            if m := TASK.search(first_user):
                out = child_turn(messages, int(m.group(1)))
            elif m := SPAWN.search(first_user):
                out, spawn = parent_turn(messages, int(m.group(1)))
            else:
                STATS["unknown_requests"] += 1
                out = [chunk({"content": "Unknown request."}), chunk(finish="stop")]
        out = [chunk({"role": "assistant", "content": ""})] + out
        out.append(chunk(usage={"prompt_tokens": 1000, "completion_tokens": 60, "total_tokens": 1060}))
        out.append(b"data: [DONE]\n\n")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        if PACE:
            for piece in out:
                self.wfile.write(f"{len(piece):x}\r\n".encode() + piece + b"\r\n")
                self.wfile.flush()
                time.sleep(PACE)
            self.wfile.write(b"0\r\n\r\n")
        else:
            self.wfile.write(b"".join(f"{len(piece):x}\r\n".encode() + piece + b"\r\n" for piece in out) + b"0\r\n\r\n")
        self.wfile.flush()
        if spawn:
            with LOCK:
                STATS["spawn_sent"] = time.monotonic()


class Server(ThreadingHTTPServer):
    # Up to a few hundred clients connect at once (every subagent's first request): the default backlog of 5 would leave
    # some waiting for a SYN retry (a second or more) and count that against the build.
    request_queue_size = 1024
    daemon_threads = True


PACE = 0.0

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 18082
    if "--pace-ms" in sys.argv:
        PACE = float(sys.argv[sys.argv.index("--pace-ms") + 1]) / 1000
    Server(("127.0.0.1", port), Handler).serve_forever()
