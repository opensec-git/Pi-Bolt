"""Draw the backdrops of pi-bolt.opensec.in's feature cards: the hero's storm (./storm.py), one scene per card.

Same engine, alphabets and palette as the hero backdrop: banded cloud across the top, a forked bolt with an amber core
and a blue halo striking the sea, mountains under rain. Each card gets its own composition at the card's size
(1160 x 580 CSS px). The bolt falls in the gap between the card's copy and its picture, the sea runs along the bottom,
and the copy's side stays calm (the scene's wash) so the text reads over it.

    python3 assets/backdrop/cards.py assets/backdrop [--png]    writes backdrop-card-<1..6>.{avif,webp}
"""

import importlib.util
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location("storm", Path(__file__).resolve().parent / "storm.py")
storm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storm)

BASE = dict(W=1160, H=580, SCALE=1.6, k=0.72, horizon=488, top_fade=(0, 50), wash=(250, 250, 300, 230), fade_x=False)


def card(**over):
    L = dict(BASE)
    L.update(over)
    return L


CARDS = {
    # Subagents: one strike forking into many branches
    "card-1": card(
        bolt=dict(top=(440, 70), bottom=(452, 490), seed=11, spread=30, branches=6),
        flash=(444, 60, 230), flash2=(980, 50, 140),
        mountains=(0, 430), rain=(150, 40, 90), shelf=(260, 120, 230),
        anvil=[(820, 40, 360, 60, 1.0), (170, 60, 260, 55, 0.85), (520, 20, 420, 40, 0.7)],
    ),
    # Models: a wide shelf of cloud over a leaning strike
    "card-2": card(
        bolt=dict(top=(462, 55), bottom=(444, 490), seed=3, spread=22, branches=3),
        flash=(455, 45, 260), flash2=(860, 40, 170),
        mountains=(0, 470), rain=(330, 40, 100), shelf=(560, 110, 420),
        anvil=[(560, 30, 560, 65, 1.0), (200, 55, 280, 55, 0.9), (960, 70, 240, 45, 0.7)],
    ),
    # Extensions: mountains and rain, a single clean strike in the gap
    "card-3": card(
        bolt=dict(top=(448, 90), bottom=(444, 490), seed=19, spread=18, branches=2),
        flash=(448, 70, 200), flash2=(150, 60, 120),
        mountains=(0, 480), rain=(90, 50, 160), shelf=(240, 130, 260),
        anvil=[(880, 30, 340, 55, 0.95), (220, 70, 300, 60, 1.0), (560, 15, 380, 35, 0.6)],
    ),
    # Search: a fast, nearly straight strike with a bright flash
    "card-4": card(
        bolt=dict(top=(440, 50), bottom=(446, 490), seed=29, spread=10, branches=1),
        flash=(442, 40, 300), flash2=(1040, 60, 120),
        mountains=(0, 400), rain=(220, 30, 80), shelf=(250, 120, 240),
        anvil=[(760, 25, 440, 55, 1.0), (160, 60, 240, 50, 0.8), (1040, 80, 200, 40, 0.6)],
    ),
    # Editors and agents: a flash inside the cloud over the picture
    "card-5": card(
        bolt=dict(top=(452, 60), bottom=(438, 490), seed=5, spread=20, branches=3),
        flash=(448, 50, 220), flash2=(860, 50, 200),
        mountains=(0, 420), rain=(300, 40, 110), shelf=(300, 120, 260),
        anvil=[(860, 35, 420, 65, 1.0), (300, 60, 260, 55, 0.85), (560, 15, 360, 35, 0.6)],
    ),
    # Remote control: a strike reaching across, a second flash far off
    "card-6": card(
        bolt=dict(top=(420, 60), bottom=(456, 490), seed=41, spread=36, branches=4),
        flash=(432, 50, 240), flash2=(1080, 40, 160),
        mountains=(0, 420), rain=(120, 40, 120), shelf=(260, 120, 250),
        anvil=[(840, 40, 380, 60, 1.0), (180, 60, 280, 55, 0.9), (1080, 20, 180, 35, 0.7)],
    ),
}

if __name__ == "__main__":
    outdir = sys.argv[1]
    png = "--png" in sys.argv
    only = [a for a in sys.argv[2:] if not a.startswith("--")]
    for name, L in CARDS.items():
        if only and name not in only:
            continue
        storm.render(name, L, outdir, png=png)
        print(name)
