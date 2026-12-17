"""Compose the README's two scenes: a real window floating over a glyph landscape, the way a desktop wallpaper frames it.

- readme-hero.webp: the Pi-Bolt terminal session (site/assets/hero/pibolt-poster-1984.webp, a frame of the site's real
  recording) over the website hero's storm (site/assets/backdrop/backdrop-2400.webp), set a little left so the bolt
  strikes beside it.
- readme-arcova.webp: Arcova's window (opensec.in/product/desktop/window-2560.webp, a real recorded run) over
  opensec.in/arcova's lighthouse (opensec.in/product/desktop/backdrop-2400.webp).

    python3 docs/images/hero.py [path to opensec.in's public/product/desktop]
"""

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "docs" / "images"
W, H = 2400, 1440


def cover(img, w, h, ax=0.5, ay=0.5):
    s = max(w / img.width, h / img.height)
    img = img.resize((round(img.width * s), round(img.height * s)), Image.LANCZOS)
    x, y = round((img.width - w) * ax), round((img.height - h) * ay)
    return img.crop((x, y, x + w, y + h))


def rounded(size, r):
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), r, fill=255)
    return m


def compose(bg, shot, out, frac, left, top, radius, lift=1.0):
    canvas = cover(bg.convert("RGB"), W, H, ay=0.0)
    if lift != 1.0:
        canvas = Image.eval(canvas, lambda v: min(255, round(v * lift)))
    sw = round(W * frac)
    sh = round(shot.height * sw / shot.width)
    shot = shot.convert("RGBA").resize((sw, sh), Image.LANCZOS)
    x, y = round(W * left), round(H * top)
    mask = rounded((sw, sh), radius)
    if shot.getchannel("A").getextrema()[0] < 255:
        mask = Image.fromarray(__import__("numpy").minimum(__import__("numpy").array(mask), __import__("numpy").array(shot.getchannel("A"))))
    shadow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(shadow).rounded_rectangle((x + 10, y + 34, x + sw - 10, y + sh + 34), radius, fill=200)
    shadow = shadow.filter(ImageFilter.GaussianBlur(48))
    canvas.paste((0, 0, 0), (0, 0), shadow)
    ring = Image.new("L", (sw + 4, sh + 4), 0)
    ImageDraw.Draw(ring).rounded_rectangle((0, 0, sw + 3, sh + 3), radius + 2, outline=70, width=2)
    canvas.paste((245, 243, 238), (x - 2, y - 2), ring)
    canvas.paste(shot.convert("RGB"), (x, y), mask)
    canvas.save(out, quality=86, method=6)
    print(out.name, canvas.size, out.stat().st_size // 1024, "KB")


def main(opensec_desktop: Path) -> None:
    storm = Image.open(ROOT / "site" / "assets" / "backdrop" / "backdrop-2400.webp")
    term = Image.open(ROOT / "site" / "assets" / "hero" / "pibolt-poster-1984.webp")
    compose(storm, term, OUT / "readme-hero.webp", frac=0.76, left=0.07, top=0.13, radius=18, lift=1.35)
    sea = Image.open(opensec_desktop / "backdrop-2400.webp")
    window = Image.open(opensec_desktop / "window-2560.webp")
    compose(sea, window, OUT / "readme-arcova.webp", frac=0.8, left=0.1, top=0.12, radius=16, lift=1.2)


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "opensec-website" / "opensec-concepts" / "public" / "product" / "desktop")
