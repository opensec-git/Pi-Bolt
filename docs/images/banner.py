"""Draw the README's banner: the website hero's storm (site/assets/backdrop/storm.py) under Pi-Bolt's wordmark.

Same engine, alphabets and palette as pi-bolt.opensec.in: banded cloud, a forked bolt with an amber core and a blue halo
striking the sea on the right, mountains under rain on the left; the left stays calm for the wordmark, set in the site's
Space Grotesk with the tagline in IBM Plex Mono (both OFL-1.1, site/assets/fonts/).

    python3 docs/images/banner.py        writes docs/images/readme-banner.webp
"""

import importlib.util
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "site" / "assets"
spec = importlib.util.spec_from_file_location("storm", SITE / "backdrop" / "storm.py")
storm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storm)

L = dict(
    W=1280, H=400, SCALE=2.0, k=0.62,
    horizon=330, wash=(330, 200, 360, 170), top_fade=(0, 40),
    bolt=dict(top=(1040, 40), bottom=(1066, 332), seed=7, spread=26, branches=4),
    flash=(1030, 34, 240), flash2=(560, 30, 160),
    mountains=(0, 420), rain=(250, 30, 80), shelf=(300, 90, 260),
    anvil=[(980, 26, 380, 50, 1.0), (180, 40, 260, 45, 0.8), (640, 10, 420, 30, 0.6)],
)


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        storm.render("banner", L, tmp, png=True)
        img = Image.open(Path(tmp) / "backdrop-banner.png").convert("RGB")
    S = L["SCALE"]
    d = ImageDraw.Draw(img)
    head = ImageFont.truetype(str(SITE / "fonts" / "space-grotesk-latin-500-normal.woff2"), round(92 * S))
    tag = ImageFont.truetype(str(SITE / "fonts" / "ibm-plex-mono-latin-400-normal.woff2"), round(20 * S))
    x, y = round(92 * S), round(126 * S)
    # the bolt mark: docs/images/logo.svg's four polygons (an 800-unit box), scaled to the wordmark's height
    logo = [
        ((247, 192, 74), [(540, 100), (220, 460), (390, 460)]),
        ((233, 164, 44), [(540, 100), (390, 460), (430, 320)]),
        ((76, 150, 234), [(430, 320), (390, 460), (300, 700)]),
        ((42, 120, 214), [(430, 320), (300, 700), (600, 320)]),
    ]
    ls = 0.17 * S
    lx, ly = x - 220 * ls + round(6 * S), y - 100 * ls + round(10 * S)
    for color, poly in logo:
        d.polygon([(lx + px * ls, ly + py * ls) for px, py in poly], fill=color)
    tx = round(lx + 600 * ls + 26 * S)
    d.text((tx, y), "Pi-Bolt", font=head, fill=(245, 243, 238))
    d.text((tx + round(4 * S), y + round(118 * S)), "Pi, the coding agent, compiled to native code.", font=tag, fill=(172, 168, 160))
    out = ROOT / "docs" / "images" / "readme-banner.webp"
    img.save(out, quality=82, method=6)
    print(out, img.size, out.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
