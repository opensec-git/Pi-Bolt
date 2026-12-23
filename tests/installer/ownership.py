#!/usr/bin/env python3
"""What install.sh may replace and remove: only what it put there. Each run has a home folder of its own and a release
made here (unsigned, as those before 0.6.0, installed by its pinned checksums); nothing is downloaded.

Run with: python3 tests/installer/ownership.py
PIBOLT_TEST_SHELL: the shell that runs the installer (default sh).
"""

import hashlib
import os
from pathlib import Path
import shlex
import subprocess
import tarfile
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SHELL = shlex.split(os.environ.get("PIBOLT_TEST_SHELL", "sh"))
VERSION = "0.5.99"
BUILD = "pi-bolt-darwin-arm64"
# The installer without its last line, on a Mac, asked for the action in $CHOICE.
STUBS = r'''
uname() { case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac; }
sw_vers() { echo 13; }
has_tty() { [ -n "${CHOICE:-}" ]; }
read_key() { if [ -f "$HOME/asked" ]; then printf n; else touch "$HOME/asked"; printf '%s' "$CHOICE"; fi; }
'''


@unittest.skipIf(os.name == "nt", "POSIX installer")
class OwnershipTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="installer-ownership-")
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.install = self.home / "Shared tools"
        self.bin = self.home / "bin"
        self.command = self.bin / "pi-bolt"
        self.bin.mkdir()
        self.functions = (ROOT / "install.sh").read_text().rsplit('main "$@"', 1)[0] + STUBS
        self.release()

    def release(self, label="first"):
        """The release to install: both macOS builds, whose executables log what they are asked."""
        mirror = self.home / f"mirror-{label}"
        sums = f"# pi-bolt {VERSION}\n"
        for name in (BUILD, f"{BUILD}-jit"):
            build = mirror / name
            build.mkdir(parents=True)
            program = build / "pi"
            program.write_text(f'#!/bin/sh\necho "$*" >>"$HOME/calls"\necho "{label}"\n')
            program.chmod(0o755)
            (build / "pi-bolt.txt").write_text(f"Pi-Bolt {VERSION} {label}\n")
            archive = mirror / f"{name}.tar.gz"
            with tarfile.open(archive, "w:gz") as tar:
                tar.add(build, arcname=name)
            sums += f"{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n"
        (mirror / "SHA256SUMS").write_text(sums)
        self.source = {"PIBOLT_DOWNLOAD_BASE": mirror.as_uri(),
                       "PIBOLT_UNVERIFIED": hashlib.sha256(sums.encode()).hexdigest()}

    def run_installer(self, stubs="", status=0, **options):
        (self.home / "asked").unlink(missing_ok=True)
        (self.home / "calls").unlink(missing_ok=True)
        script = self.home / "installer"
        script.write_text(self.functions + stubs + '\nmain "$@"\n')
        env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "TMPDIR": str(self.home),
               "PIBOLT_INSTALL": str(self.install), "PIBOLT_BIN_DIR": str(self.bin),
               "PIBOLT_VERSION": f"bolt-v{VERSION}", "PIBOLT_SOURCE": "github", "PIBOLT_NO_START": "1",
               "PIBOLT_EXTENSIONS": "no", "PIBOLT_PASEO": "no", **self.source, **options}
        result = subprocess.run([*SHELL, str(script)], cwd=self.home, env=env, text=True, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
        self.assertEqual(result.returncode, status, result.stdout)
        return result.stdout

    def test_a_command_that_is_no_link_is_kept(self):
        program = self.install / BUILD / "pi"
        self.command.write_text("#!/bin/sh\necho mine\n")
        output = self.run_installer()
        self.assertEqual(self.command.read_text(), "#!/bin/sh\necho mine\n")
        self.assertIn(f"{self.command} already exists and is not a link to Pi-Bolt", output)
        self.assertIn("Run it with: ~/Shared tools/pi-bolt-darwin-arm64/pi", output)
        self.assertIn("service restart", (self.home / "calls").read_text())

        self.command.unlink()
        self.command.mkdir()
        output = self.run_installer()
        self.assertEqual(list(self.command.iterdir()), [])
        self.assertIn("already exists and is not a link to Pi-Bolt", output)
        self.assertIn("Run it with: ~/Shared tools/pi-bolt-darwin-arm64/pi", output)

        # A link is the installer's own, or another installation's: it is pointed at this one.
        self.command.rmdir()
        for target in (self.home / "elsewhere", self.home):
            self.command.unlink(missing_ok=True)
            self.command.symlink_to(target)
            self.assertNotIn("already exists", self.run_installer())
            self.assertEqual(self.command.readlink(), program)


if __name__ == "__main__":
    unittest.main()
