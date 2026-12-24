"""Runs a program on a terminal of its own with /dev/tty as its standard input, as `program </dev/tty` in a script piped to sh
does, types a key once the program says "ready", and prints what it answered.

  dev-tty.py PROGRAM [ARGUMENT...]
"""

import os
import pty
import select
import signal
import sys
import time

pid, terminal = pty.fork()
if pid == 0:
    # (This process becomes the program: its descriptors are the program's.)
    os.dup2(os.open("/dev/tty", os.O_RDWR), 0)
    os.execv(sys.argv[1], sys.argv[1:])
output, typed, end = b"", False, time.monotonic() + 10
while time.monotonic() < end:
    if select.select([terminal], [], [], 0.2)[0]:
        try:
            data = os.read(terminal, 4096)
        except OSError:  # (Linux: the program has ended)
            break
        if not data:
            break
        output += data
    if not typed and b"ready" in output:
        os.write(terminal, b"k")
        typed = True
try:
    os.kill(pid, signal.SIGKILL)
except ProcessLookupError:
    pass  # (The program has ended by itself.)
os.waitpid(pid, 0)
print(" ".join(output.decode(errors="replace").split()))
