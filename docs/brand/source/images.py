"""Writes wallpapers/ and social/.

Wallpapers are pure shapes and need rsvg-convert. Social images hold text, so
Chrome draws them with Mona Sans from Google Fonts: this script needs a network.
"""

import math
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from brand import ARM, BLACK, ICE, INK, K_H, K_W, LEG, MINT_MAIN, PLAIN_LINE, ROOT, SLOGAN, STEM, WORD_H, WORD_W, mark, poly, svg, wordmark

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

SCREENS = {
    "phone": [("iphone", 1320, 2868), ("android", 1440, 3200)],
    "desktop": [("4k", 3840, 2160), ("macbook", 3456, 2234), ("ultrawide", 3440, 1440)],
}


def path(points, fill, dx, dy, s):
    return f'<path fill="{fill}" d="{poly(points, dx, dy, s)}"/>'


def cut(w, h):
    """The k far larger than the screen. The mint piece crosses it; the rest is black on black."""
    tall = h > w
    s = h / 62 if tall else h / 44
    cx, cy = (w * 0.50, h * 0.60) if tall else (w * 0.62, h * 0.42)
    dx, dy = cx - 49 * s, cy - 44 * s
    return (
        f'<rect width="{w}" height="{h}" fill="{INK["1000"]}"/>'
        + path(STEM, INK["900"], dx, dy, s) + path(LEG, INK["850"], dx, dy, s) + path(ARM, MINT_MAIN, dx, dy, s)
    )


def levels(w, h):
    """Rows of price levels. The lit pieces trace a price that rises and falls."""
    tall = h > w
    cols = 9 if tall else 25 if w / h < 2 else 31
    pitch = w / cols
    high = pitch * 0.74
    rows = math.ceil(h / pitch) + 1
    top = (h - rows * pitch) / 2
    out = [f'<rect width="{w}" height="{h}" fill="{INK["1000"]}"/>']
    low, span = (0.70, 0.13) if tall else (0.56, 0.24)
    for c in range(-1, cols + 1):
        t = c / cols
        wave = 0.62 * math.sin(t * 6.1 + 0.5) + 0.38 * math.sin(t * 14.3 + 2.2)
        live = round((low - span * wave) * rows)
        for r in range(rows):
            x, y = c * pitch + pitch * 0.12, top + r * pitch + high
            away = abs(r - live)
            fill = MINT_MAIN if away == 0 else INK["700"] if away == 1 else INK["800"] if away == 2 else INK["850"] if away <= 5 else INK["900"]
            out.append(f'<path fill="{fill}" d="M{x:.1f} {y:.1f}l{high * 0.8:.1f} {-high:.1f}h{pitch * 0.33:.1f}l{-high * 0.8:.1f} {high:.1f}z"/>')
    return "".join(out)


def quiet(w, h):
    """Almost all black, with the k small and low."""
    k = min(w, h) * (0.13 if h > w else 0.11)
    s = k / K_H
    y = h * 0.72 if h > w else (h - k) / 2
    return f'<rect width="{w}" height="{h}" fill="{BLACK}"/>' + mark(ICE, MINT_MAIN, None, (w - K_W * s) / 2, y, s)


def wallpapers():
    def one(job):
        kind, (screen, w, h), design = job
        target = ROOT / f"wallpapers/{kind}/ktrader-{design.__name__}-{screen}-{w}x{h}.png"
        target.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["rsvg-convert", "-o", str(target)], input=svg(w, h, design(w, h)).encode(), check=True)

    jobs = [(k, screen, d) for k, screens in SCREENS.items() for screen in screens for d in (cut, levels, quiet)]
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, jobs))


# --- Social -----------------------------------------------------------------

FONTS = "https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@75..125,200..900&display=block"


POOL = []


def page(w, h, body):
    return f"""<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="{FONTS}"><style>
*{{box-sizing:border-box;margin:0}}body{{width:{w}px;height:{h}px;overflow:hidden;position:relative;background:{BLACK};
color:{ICE};font-family:"Mona Sans";font-weight:640;font-stretch:112%;letter-spacing:-.025em;line-height:1.04}}
body>*{{position:absolute}}p{{color:{INK["300"]};font-weight:480;font-stretch:100%;letter-spacing:-.01em;line-height:1.35}}
</style>{body}"""


def shot(name, w, h, body):
    POOL.append((name, w, h, body))


def draw(job):
    name, w, h, body = job
    target = ROOT / "social" / name
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        html = Path(tmp) / "page.html"
        html.write_text(page(w, h, body))
        subprocess.run(
            [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
             "--virtual-time-budget=8000", f"--user-data-dir={tmp}/profile", f"--window-size={w},{h}",
             f"--screenshot={target}", html.as_uri()],
            check=True, capture_output=True,
        )


def art(w, h, inner):
    return f'<svg style="left:0;top:0" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{inner}</svg>'


def big_k(cx, cy, s, stem=INK["900"], leg=INK["850"]):
    """The cropped k, centered on its mint piece."""
    dx, dy = cx - 49 * s, cy - 44 * s
    return path(STEM, stem, dx, dy, s) + path(LEG, leg, dx, dy, s) + path(ARM, MINT_MAIN, dx, dy, s)


def logo(x, y, width):
    s = width / WORD_W
    return f'<svg style="left:{x}px;top:{y}px" width="{width}" height="{WORD_H * s:.1f}" viewBox="0 0 {WORD_W} {WORD_H}">{wordmark()}</svg>'


def text(x, y, size, words, tag="div", extra=""):
    return f'<{tag} style="left:{x}px;top:{y}px;font-size:{size}px;{extra}">{words}</{tag}>'


def social():
    # Avatars: the platforms crop to a circle, so the k stays well inside it.
    for look, bg, stem, arm in (("black", BLACK, ICE, MINT_MAIN), ("mint", MINT_MAIN, BLACK, BLACK)):
        k = 470
        s = k / K_H
        body = f'<rect width="1024" height="1024" fill="{bg}"/>' + mark(stem, arm, None, (1024 - K_W * s) / 2 + 8, (1024 - k) / 2, s)
        for size in (1024, 400):
            target = ROOT / f"social/avatar/ktrader-avatar-{look}-{size}.png"
            target.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size), "-o", str(target)], input=svg(1024, 1024, body).encode(), check=True)

    # X: the avatar covers the lower left corner, and phones trim the top and bottom.
    shot("x/ktrader-x-header-1500x500.png", 1500, 500,
         art(1500, 500, big_k(1190, 250, 11)) + logo(84, 84, 250) + text(84, 178, 74, SLOGAN) + text(84, 274, 32, PLAIN_LINE, "p"))

    # LinkedIn: the company logo or the photo covers the lower left.
    shot("linkedin/ktrader-linkedin-company-1128x191.png", 1128, 191,
         art(1128, 191, big_k(935, 84, 4.6)) + logo(330, 30, 150) + text(330, 76, 40, SLOGAN) + text(330, 130, 20, PLAIN_LINE, "p"))
    shot("linkedin/ktrader-linkedin-personal-1584x396.png", 1584, 396,
         art(1584, 396, big_k(1270, 180, 9)) + logo(500, 82, 230) + text(500, 158, 58, SLOGAN) + text(500, 234, 28, PLAIN_LINE, "p"))

    # YouTube: only the middle 1546 x 423 shows on every screen.
    left, top = (2560 - 1546) // 2, (1440 - 423) // 2
    shot("youtube/ktrader-youtube-banner-2560x1440.png", 2560, 1440,
         art(2560, 1440, big_k(1930, 720, 20)) + logo(left + 40, top + 62, 330) + text(left + 40, top + 168, 92, SLOGAN) + text(left + 40, top + 290, 42, PLAIN_LINE, "p"))
    subprocess.run(["rsvg-convert", "-w", "150", "-h", "150", "-o", str(ROOT / "social/youtube/ktrader-youtube-watermark-150.png")],
                   input=svg(150, 150, mark("#FFFFFF", "#FFFFFF", None, 35.7, 27, 96 / K_H)).encode(), check=True)
    shot("youtube/ktrader-youtube-thumbnail-1280x720.png", 1280, 720,
         art(1280, 720, big_k(1030, 330, 13)) + logo(64, 60, 220) + text(64, 400, 104, "Why we<br>said wait"))

    # TikTok has no banner. These are the first frame and the last frame of a video.
    # The app covers the top 130, the right 130 and the bottom 480 or so.
    shot("tiktok/ktrader-tiktok-cover-1080x1920.png", 1080, 1920,
         art(1080, 1920, big_k(650, 1330, 18)) + logo(84, 210, 300) + text(84, 400, 132, "We said<br>wait.<br>Here’s why."))
    shot("tiktok/ktrader-tiktok-end-card-1080x1920.png", 1080, 1920,
         logo(180, 700, 720) + text(180, 890, 76, SLOGAN) + text(180, 990, 42, PLAIN_LINE, "p")
         + text(180, 1090, 32, "18+ only. Trading can lose money.", "p"))

    # Shared pieces.
    shot("link-preview/link-preview-1200x630.png", 1200, 630,
         art(1200, 630, big_k(940, 315, 12.5)) + logo(72, 72, 250) + text(72, 300, 104, "The price<br>is wrong.") + text(72, 534, 34, PLAIN_LINE, "p"))
    card = "".join(
        text(x, 740, 34, name, "p") + text(x, 796, 104, value, extra=f"color:{color};font-variant-numeric:tabular-nums")
        for x, name, value, color in ((84, "Our odds", "58%", ICE), (400, "Price", "51¢", INK["300"]), (700, "Edge", "+5¢", MINT_MAIN))
    )
    shot("post/ktrader-post-example-1080x1350.png", 1080, 1350,
         logo(84, 84, 250) + text(84, 330, 124, "Up looks<br>5¢ cheap.") + card
         + text(84, 1190, 30, "Example numbers, after a 2¢ fee. 18+ only.<br>Trading can lose money.", "p"))
    shot("post/ktrader-post-blank-1080x1350.png", 1080, 1350, art(1080, 1350, big_k(700, 760, 20)) + logo(84, 84, 250))
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(draw, POOL))


if __name__ == "__main__":
    jobs = sys.argv[1:] or ["wallpapers", "social"]
    if "wallpapers" in jobs:
        wallpapers()
    if "social" in jobs:
        social()
    print(*jobs, "written")
