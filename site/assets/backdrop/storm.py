"""Draw the pi-bolt.opensec.in hero backdrop: a thunderstorm over the sea, printed in monospace glyphs.

Fully procedural and original (no photograph or input image; the only input is the site's own IBM Plex Mono, OFL-1.1,
assets/fonts/). The technique follows opensec.in/arcova's lighthouse backdrop: every cell of a monospace grid takes
a character whose ink coverage matches the scene's brightness there, each material with its own alphabet, so up close
it reads as a memory dump and from a distance as an engraving.

The scene: a storm front with an anvil of banded cloud across the top, lit from inside; on the right a forked bolt
strikes the sea, its core in Pi-Bolt's amber (#F7C04A) with a blue (#4C96EA) halo, glinting on the swell under it; on
the left a mountain range under a shaft of rain, with a faint second flash inside the cloud. The middle stays calm so
the headline sits on dark sky, and the sea fades out where the product window starts.

    python3 assets/backdrop/storm.py assets/backdrop [--png]    writes backdrop-2400.{avif,webp} and backdrop-phone.{avif,webp}
"""

import math
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT = Path(__file__).resolve().parent.parent / "fonts" / "ibm-plex-mono-latin-500-normal.woff2"

BG = (12, 11, 10)  # the page's --bg; every edge lands exactly on it
HAZE = (24, 20, 16)  # warm near-black low over the sea
STORM_HAZE = (15, 17, 22)  # the cool dark inside the cloud
BONE = (232, 228, 218)
SAND = (200, 178, 140)
STORM = (150, 168, 196)  # cloud lit by the flash
AMBER = (247, 192, 74)  # Pi-Bolt amber: the bolt's core
BLUE = (76, 150, 234)  # Pi-Bolt blue: the bolt's halo

CELL_W, CELL_H = 4.5, 8.0
SAMPLES = 3

COMPOSITIONS = {
    "2400": dict(
        W=1440, H=860, SCALE=2400 / 1440, k=1.0,
        horizon=610, wash=(720, 370, 540, 330), top_fade=(0, 120),
        bolt=dict(top=(1265, 150), bottom=(1300, 612), seed=7, spread=46, branches=4),
        flash=(1240, 120, 330), flash2=(170, 90, 190),
        mountains=(0, 520), rain=(300, 60, 130), shelf=(330, 190, 320),
        anvil=[(1150, 120, 420, 95, 1.0), (180, 110, 360, 80, 0.9), (720, 40, 620, 60, 0.75), (930, 210, 220, 50, 0.6)],
    ),
    "phone": dict(
        W=430, H=900, SCALE=2.0, k=0.55,
        horizon=775, wash=(200, 400, 210, 330), top_fade=(0, 50),
        bolt=dict(top=(340, 75), bottom=(352, 777), seed=7, spread=20, branches=3),
        flash=(340, 60, 150), flash2=(50, 60, 90),
        mountains=(0, 210), rain=(70, 22, 50), shelf=(96, 64, 104),
        anvil=[(360, 40, 150, 45, 1.0), (60, 40, 120, 40, 0.9), (215, 10, 300, 25, 0.5)],
    ),
}

# ---------------------------------------------------------------- noise

random.seed(4242)
PERM = list(range(256))
random.shuffle(PERM)
PERM += PERM
GRAD = [(math.cos(a), math.sin(a)) for a in (i * math.tau / 16 for i in range(16))]


def noise(x, y):
    xi, yi = math.floor(x), math.floor(y)
    xf, yf = x - xi, y - yi
    u = xf * xf * xf * (xf * (xf * 6 - 15) + 10)
    v = yf * yf * yf * (yf * (yf * 6 - 15) + 10)

    def g(ix, iy, dx, dy):
        gx, gy = GRAD[PERM[(PERM[ix & 255] + iy) & 255] & 15]
        return gx * dx + gy * dy

    a = g(xi, yi, xf, yf)
    b = g(xi + 1, yi, xf - 1, yf)
    c = g(xi, yi + 1, xf, yf - 1)
    d = g(xi + 1, yi + 1, xf - 1, yf - 1)
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v


def fbm(x, y, octaves=4):
    total, amp, f = 0.0, 0.5, 1.0
    for _ in range(octaves):
        total += amp * noise(x * f, y * f)
        f *= 2.03
        amp *= 0.5
    return total


def hash01(i, j, k=0):
    h = (i * 374761393 + j * 668265263 + k * 2147483647) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFFFF) / 0xFFFFFF


def smooth(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return tuple(a[c] + (b[c] - a[c]) * t for c in range(3))


# ---------------------------------------------------------------- the bolt


def bolt_paths(spec, k):
    """A forked strike by midpoint displacement: the main channel from cloud base to the sea, and a few branches."""
    rnd = random.Random(spec["seed"])

    def channel(p0, p1, spread, depth):
        pts = [p0, p1]
        for _ in range(depth):
            out = [pts[0]]
            for a, b in zip(pts, pts[1:]):
                mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
                dx, dy = b[0] - a[0], b[1] - a[1]
                length = math.hypot(dx, dy) + 1e-6
                off = (rnd.random() - 0.5) * spread * length
                out += [(mx - dy / length * off, my + dx / length * off), b]
            pts = out
        return pts

    main = channel(spec["top"], spec["bottom"], 0.62, 7)
    paths = [(main, 1.0)]
    for n in range(spec["branches"]):
        i = int(len(main) * (0.18 + 0.5 * rnd.random()))
        x0, y0 = main[i]
        side = -1 if n % 2 == 0 else 1
        L = (70 + 90 * rnd.random()) * k
        end = (x0 + side * L * (0.55 + 0.4 * rnd.random()), y0 + L * (0.7 + 0.5 * rnd.random()))
        paths.append((channel((x0, y0), end, 0.7, 5), 0.6 - 0.08 * n))
    return paths


def bolt_maps(L):
    """Core and halo intensity of the bolt as images in CSS px, so the scene can sample them cheaply."""
    W, H, k = L["W"], L["H"], L["k"]
    paths = bolt_paths(L["bolt"], k)
    core = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(core)
    for pts, strength in paths:
        d.line(pts, fill=round(255 * strength), width=max(1, round(3.2 * k * strength + 0.5)), joint="curve")
    def norm(im):
        top = max(1, im.getextrema()[1])
        return im.point(lambda v: min(255, round(v * 255 / top)))

    halo = norm(core.filter(ImageFilter.GaussianBlur(7 * k)))
    wide = norm(core.filter(ImageFilter.GaussianBlur(60 * k)))
    core = core.filter(ImageFilter.GaussianBlur(0.8))
    return core.load(), halo.load(), wide.load(), W, H


# ---------------------------------------------------------------- the scene


class Scene:
    def __init__(self, L):
        self.L = L
        self.k = L["k"]
        self.hz = L["horizon"]
        self.core, self.halo, self.wide, self.mw, self.mh = bolt_maps(L)
        self.strike_x = L["bolt"]["bottom"][0]

    def sample(self, m, x, y):
        xi, yi = int(x), int(y)
        if 0 <= xi < self.mw and 0 <= yi < self.mh:
            return m[xi, yi] / 255
        return 0.0

    def ridge(self, x):
        """The mountain range's crest on the left: two peaks and a long shoulder down to the sea."""
        k = self.k
        x0, x1 = self.L["mountains"]
        hz = self.hz
        if x > x1 + 120 * k:
            return None
        peaks = 0.0
        for px, ph, pw in ((0.32, 0.55, 0.30), (0.72, 0.36, 0.22), (0.05, 0.40, 0.22)):
            cx = x0 + px * (x1 - x0)
            peaks = max(peaks, ph * math.exp(-(((x - cx) / (pw * (x1 - x0))) ** 2) * 1.6))
        h = (hz - self.L["anvil"][1][1] - 40 * k) * peaks
        h *= 1 - smooth(x1 - 40 * k, x1 + 120 * k, x)
        h += 8 * k * fbm(x / (40 * k), 2.2, 4)
        return hz - max(0.0, h)

    def at(self, x, y):
        k = self.k
        hz = self.hz
        core = self.sample(self.core, x, y)
        halo = self.sample(self.halo, x, y)
        wide = self.sample(self.wide, x, y)
        fx, fy, fr = self.L["flash"]
        gx, gy, gr = self.L["flash2"]
        flash = math.exp(-math.hypot(x - fx, (y - fy) * 1.6) / fr)
        flash2 = 0.55 * math.exp(-math.hypot(x - gx, (y - gy) * 1.6) / gr)

        if core > 0.35:
            self.mat = "bolt"
            return 1.0, 1.0, AMBER
        if halo > 0.3 and y < hz:
            self.mat = "bolt"
            lum = min(1.0, 0.05 + 1.1 * halo)
            return lum, 0.0, BLUE

        # ---- mountains on the left, dark, rimmed by the second flash
        ridge = self.ridge(x)
        if ridge is not None and ridge <= y < hz + 2:
            self.mat = "rock"
            depth = y - ridge
            strata = fbm(x / (60 * k) + 0.3 * noise(y / (20 * k), 4.0), y / (9 * k), 4)
            rim = 0.9 * math.exp(-depth / (4 * k)) * (0.45 + 1.6 * flash2 + 0.6 * flash)
            slope = (self.ridge(x + 3 * k) or ridge) - (self.ridge(x - 3 * k) or ridge)
            rim += 0.35 * smooth(0, 6 * k, slope) * math.exp(-depth / (60 * k))
            snow = 0.25 * max(0.0, noise(x / (7 * k), y / (5 * k))) * math.exp(-depth / (26 * k))
            lum = 0.05 + 0.16 * max(0.0, strata + 0.1) + rim + snow
            return min(1.0, lum), 0.1, "storm"

        if y < hz:
            # ---- the storm: banded cloud lit from inside by the flashes, dark sky between
            sky = 0.02 + 0.07 * math.exp(-(hz - y) / (80 * k))
            cx, cy = x / (230 * k), y / (85 * k)
            warp = fbm(cx * 0.6 + 2.3, cy * 0.6, 3)
            cl = fbm(cx + 1.2 * warp, cy + 0.9 * warp, 5)
            billow = abs(noise(x / (60 * k), y / (34 * k)))
            bl, bm, br = self.L["shelf"]
            t = x / self.L["W"]
            base = bl * (1 - t) ** 2 + 2 * bm * t * (1 - t) + br * t * t
            base += 26 * k * fbm(x / (90 * k), 6.1, 3)
            mask = smooth(base + 30 * k, base - 50 * k, y) * (0.75 + 0.25 * smooth(0, 120 * k, y))
            for (bx, by, rx, ry, w) in self.L["anvil"]:
                mask = max(mask, w * math.exp(-(((x - bx) / (rx * k)) ** 2) - (((y - by) / (ry * k)) ** 2)))
            cloud = smooth(-0.18, 0.22, cl) * min(1.0, mask)
            under = smooth(base - 60 * k, base + 10 * k, y)  # the darker underside of the shelf
            lit = (0.34 + 1.5 * flash + 1.2 * flash2 + 1.1 * wide) * (1 - 0.45 * under) * (0.75 + 0.6 * billow)
            lum = sky + cloud * lit * 0.75 + 0.35 * wide * (0.25 + cloud)
            # rain: a slanted shaft under the left cloud, falling onto the mountains
            rx_, rw_, rlen = self.L["rain"]
            ry0 = self.L["anvil"][1][1] + 30 * k
            if ry0 < y and abs((x - rx_) + (y - ry0) * 0.28) < rw_ * k:
                streak = hash01(int(x / CELL_W), int((y + 3 * (x % 7)) / (CELL_H * 3)), 21)
                if streak > 0.8:
                    fall = smooth(hz, ry0 + rlen * k, y)
                    self.mat = "rain"
                    return min(1.0, 0.22 + 0.25 * flash2 + 0.18 * cloud) * (0.5 + 0.5 * fall), 0.0, "storm"
            self.mat = "cloud" if cloud * lit > 0.06 else "sky"
            if cloud < 0.12 and wide < 0.05 and hash01(int(x / CELL_W), int(y / CELL_H), 7) > 0.994 and y < hz - 60 * k:
                self.mat = "sky"
                return 0.25 + 0.5 * hash01(int(x), int(y), 9) ** 2, 0.0, "star"
            warm = min(1.0, 0.35 * math.exp(-(hz - y) / (60 * k)) + 1.2 * wide)
            return min(1.0, lum), warm, ("storm" if cloud * lit > 0.06 and wide < 0.2 else None)

        # ---- sea: dark swells, the strike's glints below the bolt, a little flash on the crests
        self.mat = "sea"
        depth = y - hz
        persp = 1 + depth / (34 * k)
        swell = fbm(x / (220 * k / persp) + 0.25 * noise(depth / (18 * k), 1.0), depth / (2.4 * k) / math.sqrt(persp), 4)
        crest = max(0.0, swell + 0.05) ** 1.4
        sea = 0.03 + 0.26 * crest + 0.12 * math.exp(-depth / (12 * k))
        gw = 40 * k + depth * 0.9
        glint = 1.3 * math.exp(-(((x - self.strike_x) / gw) ** 2)) * (0.2 + 1.6 * crest) * math.exp(-depth / (150 * k))
        splash = 1.4 * math.exp(-math.hypot(x - self.strike_x, depth * 2.2) / (16 * k))
        lum = sea + glint + splash + 0.25 * flash * crest
        return min(1.0, lum), min(1.0, glint * 1.6 + splash), ("amber" if splash > 0.5 else None)


ALPHABETS = {
    "sky": ".`',:",
    "cloud": ".:;+0123456789abcdef",
    "bolt": "|/\\%#&@$",
    "rain": "/,'`",
    "sea": ".-_~=",
    "rock": ".:;0123456789abcdef#%&",
}


def glyph_ramps(font, cw, ch):
    cover = {}
    for c in set("".join(ALPHABETS.values())):
        im = Image.new("L", (int(cw * 2), int(ch * 2)), 0)
        ImageDraw.Draw(im).text((0, 0), c, font=font, fill=255)
        cover[c] = sum(im.tobytes()) / 255
    top = max(cover.values())
    return {m: sorted((cover[c] / top, c) for c in chars) for m, chars in ALPHABETS.items()}


def pick(ramp, level, i, j):
    best = min(range(len(ramp)), key=lambda k: abs(ramp[k][0] - level))
    lo, hi = max(0, best - 2), min(len(ramp) - 1, best + 1)
    return ramp[lo + int(hash01(i, j, 11) * (hi - lo + 1)) % (hi - lo + 1)][1]


GAIN = 1.6


def render(name, L, outdir, png=False):
    W, H, S = L["W"], L["H"], L["SCALE"]
    iw, ih = round(W * S), round(H * S)
    cw, ch = CELL_W * S, CELL_H * S
    font = ImageFont.truetype(str(FONT), round(CELL_W * S / 0.6))
    ramps = glyph_ramps(font, cw, ch)
    scene = Scene(L)
    wx, wy, wrx, wry = L["wash"]
    f0, f1 = L["top_fade"]

    def fade(x, y):
        e = math.hypot((x - wx) / wrx, (y - wy) / wry)
        calm = 0.3 + 0.7 * smooth(0.55, 1.25, e)
        edges = smooth(f0, f1, y) * (1 - smooth(scene.hz + 40 * L["k"], H - 10, y))
        if L.get("fade_x", True):  # the hero fades out at its sides; a card fills its frame (cards.py)
            edges *= smooth(-20, 90, x) * smooth(-20, 90, W - x)
        return calm, edges

    HS = 8
    small = Image.new("RGB", (math.ceil(iw / HS), math.ceil(ih / HS)), BG)
    px = small.load()
    fx, fy, fr = L["flash"]
    for yy in range(small.height):
        y = yy * HS / S
        for xx in range(small.width):
            x = xx * HS / S
            _, edges = fade(x, y)
            warm = math.exp(-abs(y - scene.hz) / (110 * scene.k)) * 0.75
            warm += 0.6 * scene.sample(scene.wide, x, y) * 3
            cool = 0.9 * math.exp(-math.hypot(x - fx, (y - fy) * 1.5) / (fr * 1.2)) * (y < scene.hz)
            col = mix(BG, HAZE, min(1.0, warm) * edges)
            col = mix(col, STORM_HAZE, min(1.0, cool) * edges)
            px[xx, yy] = tuple(round(c) for c in col)
    img = small.resize((iw, ih), Image.BICUBIC)

    draw = ImageDraw.Draw(img)
    cols, rows = math.ceil(W / CELL_W), math.ceil(H / CELL_H)
    for j in range(rows):
        for i in range(cols):
            lum = warm = 0.0
            accent = None
            mat = "sky"
            for sj in range(SAMPLES):
                for si in range(SAMPLES):
                    x = (i + (si + 0.5) / SAMPLES) * CELL_W
                    y = (j + (sj + 0.5) / SAMPLES) * CELL_H
                    l, w, a = scene.at(x, y)
                    if si == sj == SAMPLES // 2:
                        mat = scene.mat
                    lum += l
                    warm += w
                    if a in (AMBER, BLUE) or accent is None:
                        accent = a if a is not None else accent
            n = SAMPLES * SAMPLES
            lum, warm = lum / n, warm / n
            x, y = (i + 0.5) * CELL_W, (j + 0.5) * CELL_H
            calm, edges = fade(x, y)
            vivid = accent in (AMBER, BLUE)
            v = min(1.0, GAIN * lum) * edges * (calm if not vivid else 0.7 + 0.3 * calm)
            if v < 0.04 + 0.06 * hash01(i, j, 5):
                continue
            if accent == "star":
                g = "+" if v > 0.55 else "." if v < 0.4 else "*"
            else:
                g = pick(ramps[mat], min(1.0, 0.04 + 1.1 * v ** 1.15), i, j)
            if accent == AMBER:
                ink = mix(SAND, AMBER, 0.95)
            elif accent == BLUE:
                ink = mix(STORM, BLUE, 0.75)
            else:
                ink = mix(BONE, SAND, min(1.0, 0.35 + 0.65 * warm))
                if accent == "storm":
                    ink = mix(ink, STORM, 0.6)
                if accent == "amber" or warm > 0.55:
                    ink = mix(ink, AMBER, 0.6 * smooth(0.4, 1.0, warm))
            alpha = min(1.0, 0.12 + 0.95 * v) * (1.0 if vivid else 0.88)
            col = tuple(round(BG[c] + (ink[c] - BG[c]) * alpha) for c in range(3))
            draw.text((round(i * cw), round(j * ch + 0.08 * ch)), g, font=font, fill=col)

    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    stem = outdir / f"backdrop-{name}"
    if png:
        img.save(f"{stem}.png")
    img.save(f"{stem}.avif", quality=52 if name == "2400" else 56, speed=0, subsampling="4:4:4")
    img.save(f"{stem}.webp", quality=46 if name == "2400" else 70, method=6)
    for ext in ("avif", "webp"):
        print(f"backdrop-{name}.{ext}", iw, "x", ih, (Path(f"{stem}.{ext}").stat().st_size + 1023) // 1024, "KB")


if __name__ == "__main__":
    outdir = sys.argv[1]
    png = "--png" in sys.argv
    only = [a for a in sys.argv[2:] if not a.startswith("--")]
    for name, L in COMPOSITIONS.items():
        if not only or name in only:
            render(name, L, outdir, png)
