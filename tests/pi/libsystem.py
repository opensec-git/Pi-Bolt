"""macOS: scripts/lib/darwin_libsystem.py makes libsystem/ beside pi-bin whatever path the temporary folder is reached by
(TMPDIR through a symbolic link, as /var is), fails (exit 1, no libsystem/) when it cannot make or check it, and makes none
for an executable that loads libSystem from /usr/lib.
  python3 tests/pi/libsystem.py RUNTIME   (RUNTIME: a macOS runtime's bun, or a build's pi-bin)
"""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "lib" / "darwin_libsystem.py"


def make(directory, tmpdir, path=None):
    """Runs the script for `directory` with TMPDIR (and PATH); its exit code, whether libsystem/ is there, and its output."""
    env = {**os.environ, "TMPDIR": str(tmpdir)}
    if path is not None:
        env["PATH"] = path
    shutil.rmtree(directory / "libsystem", ignore_errors=True)
    run = subprocess.run([sys.executable, str(SCRIPT), str(directory)], env=env, capture_output=True, text=True, timeout=600)
    return run.returncode, (directory / "libsystem" / "libSystem.B.dylib").is_file(), (run.stdout + run.stderr).strip()


def main():
    runtime = Path(sys.argv[1]).resolve()
    failed = 0

    def expect(name, got, wanted):
        nonlocal failed
        ok = got[:2] == wanted
        failed += not ok
        print(f"{'PASS' if ok else 'FAIL'} {name}" + ("" if ok else f": exit {got[0]}, libsystem/ {got[1]}: {got[2]}"))

    with tempfile.TemporaryDirectory(prefix="pibolt-libsystem-") as tmp:
        tmp = Path(tmp)
        build = tmp / "build"
        build.mkdir()
        shutil.copy(runtime, build / "pi-bin")
        real = tmp / "real-tmp"
        real.mkdir()
        (tmp / "linked-tmp").symlink_to(real)
        expect("made with a plain TMPDIR", make(build, real.resolve()), (0, True))
        expect("made with TMPDIR through a symbolic link", make(build, tmp / "linked-tmp"), (0, True))
        # A toolchain that fails: no libsystem/, and the build is told (exit 1).
        tools = tmp / "tools"
        tools.mkdir()
        (tools / "xcrun").write_text("#!/bin/sh\necho 'xcrun: failing on purpose' >&2\nexit 1\n")
        (tools / "xcrun").chmod(0o755)
        expect("fails when it cannot be made", make(build, real, f"{tools}:{os.environ['PATH']}"), (1, False))
        # An executable that loads libSystem from /usr/lib gets none, and that is no failure.
        system = tmp / "system"
        system.mkdir()
        shutil.copy("/bin/echo", system / "pi-bin")
        expect("none for an executable without the rpath", make(system, real), (0, False))
    print("libsystem: all passed" if not failed else f"libsystem: {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
