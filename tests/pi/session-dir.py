"""A repository's .pi/settings.json is not used before the project is trusted: its sessionDir (a \\\\host\\share, say, which
Windows would connect to at once) is neither created nor written to; and it is used when the user trusts every project
(defaultProjectTrust "always"). Each run answers from bench's local fake model, so that Pi writes its session: the session
folder is made with the first session file.
  python tests/pi/session-dir.py PI
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
from harness import MODEL_ARGS, fake_model, pi_env, pi_home  # noqa: E402


def run(exe, home, repo):
    p = subprocess.run([exe, *MODEL_ARGS, "-p", "hi"], cwd=repo, env=pi_env(home), capture_output=True, timeout=300)
    return p.returncode, (p.stdout + p.stderr).decode("utf-8", "replace").strip()[-300:]


def main():
    exe = str(Path(sys.argv[1]).resolve())
    failed = 0
    with tempfile.TemporaryDirectory(prefix="pibolt-session-dir-") as tmp, fake_model() as port:
        repo = Path(tmp) / "repo"
        elsewhere = Path(tmp) / "sessions-elsewhere"
        (repo / ".pi").mkdir(parents=True)
        (repo / ".pi" / "settings.json").write_text(json.dumps({"sessionDir": str(elsewhere)}))

        with pi_home(port) as home:
            code, out = run(exe, home, repo)
            if code == 0 and not elsewhere.exists():
                print("PASS an untrusted project's sessionDir is not used")
            else:
                failed += 1
                print(f"FAIL an untrusted project's sessionDir was created, or Pi did not answer (exit {code & 0xFFFFFFFF:#x})")
                print(f"   {out}")

        with pi_home(port) as home:
            settings = json.loads((home / "settings.json").read_text())
            (home / "settings.json").write_text(json.dumps({**settings, "defaultProjectTrust": "always"}))
            code, out = run(exe, home, repo)
            sessions = list(elsewhere.rglob("*.jsonl")) if elsewhere.exists() else []
            if code == 0 and sessions:
                print("PASS a project's sessionDir is used when every project is trusted")
            else:
                failed += 1
                print(f"FAIL with defaultProjectTrust always, no session was written to the project's sessionDir "
                      f"(exit {code & 0xFFFFFFFF:#x})")
                print(f"   {out}")
    sys.exit(1 if failed else 0)


main()
