#!/usr/bin/env python3
"""What install.sh may replace and remove: only what it put there. Each run has a home folder of its own and a release
made here (unsigned, as those before 0.6.0, installed by its pinned checksums); nothing is downloaded.

Run with: python3 tests/installer/ownership.py
PIBOLT_TEST_SHELL: the shell that runs the installer (default sh).
"""

import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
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


def node_runs_typescript():
    node = shutil.which("node")
    return node is not None and subprocess.run([node, "-p", "!!process.features.typescript"], text=True,
                                               stdout=subprocess.PIPE).stdout.strip() == "true"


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

    def test_uninstall_leaves_the_other_files_of_a_shared_folder(self):
        others = ["cache/other-tool/index", "channel", "compile.json", "compile.log", "pi-bolt-darwin-guides/notes",
                  "other-tool/notes"]
        for name in others:
            file = self.install / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("not Pi-Bolt's\n")
        self.run_installer()
        self.assertIn("Pi-Bolt was uninstalled.", self.run_installer(CHOICE="u"))
        left = sorted(str(path.relative_to(self.install)) for path in self.install.rglob("*") if path.is_file())
        self.assertEqual(left, sorted(others))
        self.assertFalse(self.command.is_symlink())

    def test_uninstall_takes_everything_of_pi_bolt(self):
        self.run_installer()
        self.release("second")
        self.run_installer(PIBOLT_CHANNEL="stable")
        self.assertTrue((self.install / f"{BUILD}.previous").is_dir())
        for name, text in {
            "cache/SHA256SUMS": "", "cache/SHA256SUMS.sig": "",
            "cache/0123456789abcdef-pi-bolt-kit-darwin-arm64.tar.gz": "",
            "cache/0123456789abcdef-pi-bolt-runtime-darwin-arm64.tar.gz": "",
            "cache/0123456789abcdef-pi-bolt-runtime-darwin-arm64.tar.gz.unpacked/.ready": "",
            "cache/0123456789abcdef-pi-bolt-kit-darwin-arm64.tar.gz.part-12": "",
            "channel": "beta\n",
            "compile.json": '{\n\t"version": "1.7.0",\n\t"extensions": []\n}\n',
            "compile.log": "# pi-bolt compile: all of what the compiler printed, 2026-12-24T00:00:00.000Z\n",
            ".compile-a1B2c3/stage/pi": "", ".download.a1B2c3/part.0": "",
            "auto-update.json": "{}", "auto-update.log": "", "auto-update.lock/x": "", "auto-update.skip": "1.6.0\n",
        }.items():
            file = self.install / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(text)
        self.run_installer(CHOICE="u")
        self.assertFalse(self.install.exists(), list(self.install.rglob("*")) if self.install.exists() else "")

    def service(self, platform, program, path):
        """The service file `pi-bolt service install` writes to run `program` with `path` as its PATH."""
        files = (ROOT / "packages/coding-agent/src/remote-control/service-files.ts").as_uri()
        spec = {"program": [str(program), "service", "run"], "env": {"PATH": path}, "home": str(self.home),
                "stderrPath": str(self.home / "err")}
        write = f"""import {{ launchAgentPlist, serviceFilePath, systemdUserUnit }} from {json.dumps(files)};
import {{ mkdirSync, writeFileSync }} from "node:fs";
import {{ dirname }} from "node:path";
const spec = {json.dumps(spec)};
const file = serviceFilePath("{platform}", spec.home, spec.home);
mkdirSync(dirname(file), {{ recursive: true }});
writeFileSync(file, "{platform}" === "darwin" ? launchAgentPlist(spec) : systemdUserUnit(spec));
"""
        subprocess.run(["node", "--input-type=module", "--no-warnings", "-e", write], cwd=ROOT, check=True)
        return self.home / ("Library" if platform == "darwin" else ".config")

    @unittest.skipUnless(node_runs_typescript(), "Node 22.18 or later writes the service files")
    def test_uninstall_ends_the_service_of_this_installation_only(self):
        for platform in ("darwin", "linux"):
            for folder in ("plain", "R&D 'x' 100% $HOME", "slash/"):
                self.install = self.home / folder
                program = self.install / BUILD / "pi"
                other = self.home / "other/pi-bolt"
                for service, path, asked in ((program, "/bin", True), (other, f"{program.parent}:/bin", False)):
                    with self.subTest(platform=platform, folder=folder, service=str(service)):
                        given = {"PIBOLT_INSTALL": f"{self.home}/{folder}"}
                        self.run_installer(**given)
                        files = self.service(platform, service, path)
                        self.run_installer(CHOICE="u", **given)
                        calls = (self.home / "calls").read_text() if (self.home / "calls").exists() else ""
                        self.assertEqual("service uninstall" in calls, asked)
                        shutil.rmtree(files)

    def test_uninstall_is_offered_when_only_another_build_is_installed(self):
        self.assertNotIn("Uninstall Pi-Bolt", self.run_installer(CHOICE="n"))
        self.run_installer(PIBOLT_VARIANT="jit")
        output = self.run_installer(CHOICE="u")
        self.assertIn("Uninstall Pi-Bolt", output)
        self.assertIn("Pi-Bolt was uninstalled.", output)
        self.assertFalse(self.install.exists())
        self.assertFalse(self.command.is_symlink())

    def test_a_build_that_cannot_be_moved_into_place_leaves_the_one_before(self):
        program = self.install / BUILD / "pi"
        self.run_installer()
        blocked = 'mv() { case "$1" in */.download.*/pi-bolt-*) return 1 ;; esac; command mv "$@"; }\n'
        for label in ("first", "second"):
            with self.subTest(release=label):
                if label == "second":
                    self.release(label)
                output = self.run_installer(stubs=blocked, status=1)
                self.assertIn("could not move the new build", output)
                self.assertIn('echo "first"', program.read_text())
                self.assertEqual(self.command.resolve(), program)
                self.assertEqual([path.name for path in self.install.iterdir()], [BUILD])

    def test_two_installations_at_once_leave_one_whole_build(self):
        # The other installation puts its build there just before this one's last move.
        other = f'mv() {{ case "$1" in */.download.*/pi-bolt-*) cp -R "$HOME/mirror-$OTHER/{BUILD}" "$2" ;; esac; command mv "$@"; }}\n'
        self.release("second")
        for label, status in (("second", 0), ("first", 1)):
            with self.subTest(other=label):
                output = self.run_installer(stubs=other, status=status, OTHER=label)
                if status:
                    self.assertIn("another installation of Pi-Bolt ran at the same time", output)
                self.assertFalse((self.install / BUILD / BUILD).exists())
                self.assertIn(f'echo "{label}"', (self.install / BUILD / "pi").read_text())


if __name__ == "__main__":
    unittest.main()
