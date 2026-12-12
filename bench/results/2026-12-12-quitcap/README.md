# /quit with a row budget for the exit transcript

Pi-Bolt 1.4.1's runtime (engine `710691eb0ea6cd84`, released) with Pi from `release/1.4.2` (`645f29fcb`, Pi 1.10.0, here
"base") and from `perf/quit-transcript` (here "final"), both built by `scripts/build-pi.sh` (JIT off, profile `pi-1.10.0`).
Only local fake model servers; a throwaway HOME for every run.

## What changed

- `fullscreenExitRows` (default 10,000; `0` or `"all"`: everything): with `fullscreenExitOutput: "transcript"`, leaving
  fullscreen writes the last N rows of the transcript, then the editor and footer, below a dim line such as
  `1,234 earlier entries not shown (to see all: pi-bolt -c, or /export)`. The rows are the last N rows of what the exit wrote
  before, byte for byte; entries left out are not rendered (nor built while deferred).
- A full frame of the regular renderer tells text lines from image lines once instead of scanning every line for a Kitty
  image header after formatting it.
- An unchanged hidden-thinking label no longer rebuilds every resident assistant message. Every exit (and session
  invalidation) set it again: the regular-mode `/quit` cost that grew with the session.

## Tools

- `../../exit_rows.py`: Pi continues (`-c`) a session of N entries (`long_transcript.py`'s: thinking, Markdown with code
  blocks, bash calls and results, user messages), settles, and quits; CPU (and macOS instructions) from `/quit` to the exit,
  bytes written. `--save DIR --compare --reference base` checks the exit frames: a capped frame must be the notice and the last
  rows of the uncapped frame, byte for byte (after the pseudo-terminal's carriage returns, the random Kitty image IDs and the
  temporary directory in the footer are normalized), a budget that covers everything must write what "all" writes, and each
  build's "all" frame must equal the reference's.
- `../../turn_cost.py` (from `2026-12-12-turn`) with `--warmup 0 --prompts 1`: a session of N model turns, one prompt, then
  `/quit` (`quit_cpu_ms`, macOS `quit_minstr`).
- `summarize.py DIR`: the medians of both.

## Data

- `linux/`: `resume-quit.jsonl` (5 rounds), `turn-quit.jsonl` (3 rounds), EPYC 9355P, shared, load 9-15; `e2e_exit.txt`
  (the frame comparisons), `e2e_transcript.txt` and `e2e_screen.txt` (`../../e2e_transcript.py`, `../../e2e_screen.py`:
  final against base, every screen the same).
- `mac/`: `resume-quit.jsonl` (3 rounds), `turn-quit.jsonl` (2 rounds), `e2e.txt` (the frame comparisons), M5 shared with
  other agents (load 10-50): use the instruction counts, not the times. Its regular-mode rows after resuming 2,292 entries
  (and one of the two at 4,000 turns) are not usable: the regular renderer was still drawing the resumed transcript
  (highlighting loaded on demand draws entries again) when `/quit` was sent, in both builds.
- `summary.md`: the medians (`summarize.py linux mac`).
