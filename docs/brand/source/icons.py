"""Writes logo/, icons/, pwa/ and spinner/. Needs rsvg-convert, and ffmpeg for the GIF."""

import json
import struct
import subprocess
import tempfile
from pathlib import Path

from brand import (
    ARM, BLACK, ICE, INK, K_H, K_W, LEG, MINT, MINT_MAIN, ROOT, STEM, WORD_H, WORD_W, mark, poly, svg, wordmark,
)

WHITE = "#FFFFFF"


def write(path, text):
    path = ROOT / path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def png(source, path, width, height=None):
    path = ROOT / path
    path.parent.mkdir(parents=True, exist_ok=True)
    size = ["-w", str(width), "-h", str(height or width)]
    subprocess.run(["rsvg-convert", *size, "-o", str(path)], input=source.encode(), check=True)
    return path


def centered(size, height, stem, arm, leg=None):
    """The k in the middle of a square."""
    s = height / K_H
    return mark(stem, arm, leg, (size - K_W * s) / 2, (size - height) / 2, s)


def rect(size, fill, r=0):
    return f'<rect width="{size}" height="{size}" fill="{fill}"' + (f' rx="{r}"' if r else "") + "/>"


# --- Logo -------------------------------------------------------------------

LOOKS = {  # name: (ink, arm)
    "on-dark": (ICE, MINT_MAIN),
    "on-light": (BLACK, MINT["700"]),
    "white": (WHITE, WHITE),
    "black": (BLACK, BLACK),
}


def logos():
    for look, (ink, arm) in LOOKS.items():
        for name, w, h, body in (("mark", K_W, K_H, mark(ink, arm)), ("wordmark", WORD_W, WORD_H, wordmark(ink, arm))):
            source = svg(w, h, body, extra=' role="img" aria-label="ktrader"')
            write(f"logo/svg/ktrader-{name}-{look}.svg", source)
            height = 1024 if name == "mark" else 512
            png(source, f"logo/png/ktrader-{name}-{look}.png", round(height * w / h), height)


# --- App icons --------------------------------------------------------------

# Drawn by hand on a 16 px grid, with wider gaps, so the tab icon stays sharp.
S_STEM = [(3, 2), (6, 2), (6, 14), (3, 14)]
S_ARM = [(7, 9), (10.2, 5), (13.6, 5), (9.05, 10.69)]
S_LEG = [(9.6, 11.9), (11.3, 9.8), (13.8, 14), (10.85, 14)]


def small(bg=BLACK, ink=ICE, arm=MINT_MAIN):
    return (
        rect(16, bg, 3.5) + f'<path fill="{ink}" d="{poly(S_STEM)}{poly(S_LEG)}"/><path fill="{arm}" d="{poly(S_ARM)}"/>'
    )


def app_icon(size=512, height=270, bg=BLACK):
    return svg(size, size, rect(size, bg) + centered(size, height, ICE, MINT_MAIN))


SHORTCUTS = ("home", "markets", "bot", "journal")

PHONES = [  # points wide, points high, pixel ratio
    (440, 956, 3), (430, 932, 3), (428, 926, 3), (420, 912, 3), (414, 896, 3), (414, 896, 2), (402, 874, 3),
    (393, 852, 3), (390, 844, 3), (375, 812, 3), (375, 667, 2),
    (1032, 1376, 2), (1024, 1366, 2), (834, 1210, 2), (834, 1194, 2), (820, 1180, 2), (810, 1080, 2), (744, 1133, 2),
]


def ico(path, sizes):
    images = []
    with tempfile.TemporaryDirectory() as tmp:
        for size in sizes:
            source = svg(16, 16, small())
            images.append(png(source, Path(tmp) / f"{size}.png", size).read_bytes())
    head, body, offset = struct.pack("<HHH", 0, 1, len(sizes)), b"", 6 + 16 * len(sizes)
    for size, data in zip(sizes, images):
        head += struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset + len(body))
        body += data
    (ROOT / path).write_bytes(head + body)


def pwa():
    write("pwa/favicon.svg", svg(16, 16, small()))
    ico("pwa/favicon.ico", (16, 32, 48))
    for size in (16, 32, 48):
        png(svg(16, 16, small()), f"pwa/favicon-{size}.png", size)
    icon = app_icon()
    for size in (72, 96, 128, 144, 152, 192, 256, 384, 512, 1024):
        png(icon, f"pwa/icon-{size}.png", size)
    png(icon, "pwa/apple-touch-icon.png", 180)
    maskable = app_icon(height=224)
    for size in (192, 512):
        png(maskable, f"pwa/icon-maskable-{size}.png", size)
    mono = svg(512, 512, centered(512, 270, WHITE, WHITE))
    png(mono, "pwa/icon-monochrome-512.png", 512)
    png(svg(96, 96, centered(96, 72, WHITE, WHITE)), "pwa/notification-badge-96.png", 96)
    write("pwa/safari-pinned-tab.svg", svg(16, 16, f'<path d="{poly(S_STEM)}{poly(S_ARM)}{poly(S_LEG)}"/>'))
    for name in SHORTCUTS:
        art = ICONS[name].replace("ACCENT", MINT_MAIN).replace("currentColor", ICE)
        tile = rect(96, INK["850"]) + f'<g transform="translate(20.400 20.400) scale(2.3)">{STROKE.replace("currentColor", ICE)}{art}</g></g>'
        png(svg(96, 96, tile), f"pwa/shortcut-{name}.png", 96)

    links = []
    for w, h, ratio in PHONES:
        W, H = w * ratio, h * ratio
        k = min(W, H) * 0.2
        s = k / K_H
        body = f'<rect width="{W}" height="{H}" fill="{BLACK}"/>' + mark(ICE, MINT_MAIN, None, (W - K_W * s) / 2, (H - k) / 2, s)
        png(svg(W, H, body), f"pwa/splash/{W}x{H}.png", W, H)
        links.append(
            f'<link\n  rel="apple-touch-startup-image"\n  href="/splash/{W}x{H}.png"\n'
            f'  media="(device-width: {w}px) and (device-height: {h}px) and (-webkit-device-pixel-ratio: {ratio}) and (orientation: portrait)"\n/>'
        )

    write("pwa/manifest.webmanifest", json.dumps(manifest(), indent=2) + "\n")
    write("pwa/head.html", HEAD + "\n".join(links) + "\n")
    write("pwa/offline.html", OFFLINE.replace("LOGO", svg(WORD_W, WORD_H, wordmark(), extra=' role="img" aria-label="ktrader"').strip()))


def manifest():
    icons = [{"src": f"/icon-{s}.png", "sizes": f"{s}x{s}", "type": "image/png", "purpose": "any"} for s in (192, 256, 384, 512)]
    icons += [{"src": f"/icon-maskable-{s}.png", "sizes": f"{s}x{s}", "type": "image/png", "purpose": "maskable"} for s in (192, 512)]
    icons += [{"src": "/icon-monochrome-512.png", "sizes": "512x512", "type": "image/png", "purpose": "monochrome"}]
    pages = {"home": ("Home", "/", "Your accounts and every market your bots trade"), "markets": ("Markets", "/markets", "Every contract type"),
             "bot": ("Bot", "/bot", "What the bot is doing"), "journal": ("Journal", "/journal", "Every call and its result")}
    return {
        "id": "/", "name": "ktrader", "short_name": "ktrader",
        "description": "Live odds, edges after fees, order flow and trading bots for Kalshi's short contracts.",
        "lang": "en", "dir": "ltr", "start_url": "/", "scope": "/", "display": "standalone",
        "background_color": BLACK.lower(), "theme_color": BLACK.lower(), "categories": ["finance"], "icons": icons,
        "shortcuts": [
            {"name": n, "url": u, "description": d, "icons": [{"src": f"/shortcut-{k}.png", "sizes": "96x96", "type": "image/png"}]}
            for k, (n, u, d) in pages.items()
        ],
    }


HEAD = f"""<!-- Tags for the <head>. Copy the files in this folder to the site's public folder first. -->
<link rel="icon" href="/favicon.ico" sizes="32x32" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="mask-icon" href="/safari-pinned-tab.svg" color="{BLACK.lower()}" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" content="{BLACK.lower()}" media="(prefers-color-scheme: dark)" />
<meta name="theme-color" content="{ICE.lower()}" media="(prefers-color-scheme: light)" />
<meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-title" content="ktrader" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta property="og:image" content="/link-preview-1200x630.png" />
<meta name="twitter:card" content="summary_large_image" />
"""

OFFLINE = f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="{BLACK.lower()}" />
    <title>Offline · ktrader</title>
    <style>
      body {{
        margin: 0;
        min-height: 100dvh;
        display: grid;
        place-content: center;
        justify-items: start;
        padding: 32px;
        box-sizing: border-box;
        background: {BLACK.lower()};
        color: {ICE.lower()};
        font: 17px/1.5 "Mona Sans", system-ui, sans-serif;
      }}
      svg {{
        width: 148px;
        height: auto;
      }}
      h1 {{
        margin: 40px 0 8px;
        font-size: 32px;
        line-height: 1.1;
        letter-spacing: -0.02em;
      }}
      p {{
        margin: 0 0 28px;
        max-width: 34ch;
        color: {INK["300"].lower()};
      }}
      button {{
        min-height: 48px;
        padding: 0 22px;
        border: 0;
        border-radius: 10px;
        background: {ICE.lower()};
        color: {BLACK.lower()};
        font: inherit;
        font-weight: 640;
        cursor: pointer;
      }}
      button:focus-visible {{
        outline: 2px solid #8ccbff;
        outline-offset: 3px;
      }}
    </style>
  </head>
  <body>
    LOGO
    <h1>You're offline</h1>
    <p>Prices stopped, so there's no call to show. Check your connection, then try again.</p>
    <button type="button" onclick="location.reload()">Try again</button>
  </body>
</html>
"""

# --- Interface icons --------------------------------------------------------

STROKE = '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="miter" stroke-miterlimit="10">'


def slab(x, y, h, w=None):
    """The mint piece of the logo as a small slab: x, y is its lower left corner."""
    run = h * 0.8
    w = w or h * 0.55
    return f'<path fill="ACCENT" stroke="none" d="M{x:g} {y:g}L{x + run:g} {y - h:g}h{w:g}L{x + w:g} {y:g}Z"/>'


ICONS = {
    # The pages
    "home": '<path d="M2.500 11.500 12 3.500l9.500 8M5 10v11h14V10"/>' + slab(8.6, 18.5, 6, 2.6),
    "now": '<circle cx="12" cy="12" r="9"/>' + slab(7.6, 16, 8, 2.8),
    "levels": '<path d="M3 5h18M3 19h18M3 12h3.500M17.500 12H21"/>' + slab(7.9, 15, 6, 3.4),
    "flow": '<path d="M3 8h15M14 3.500 18.500 8 14 12.500"/><path stroke="ACCENT" d="M21 17H6M10 12.500 5.500 17 10 21.500"/>',
    "markets": '<path d="M3 4h18v16H3zM3 9.500h18M9 9.500V20"/>' + slab(12.2, 17.5, 5, 2.8),
    "backtest": '<path d="M3 4v5h5"/><path d="M3.600 9A9 9 0 1 1 3 12.500"/><path stroke="ACCENT" d="M12 7v5.500l4 2.500"/>',
    "bot": '<path d="M4 8h16v12H4zM12 8V3M9 3h6M1.500 12v4M22.500 12v4"/>' + slab(7.2, 16.5, 4.5, 1.7) + slab(12.7, 16.5, 4.5, 1.7),
    "news": '<path d="M4 3h16v18H4zM8 13h8M8 17h5"/><path fill="ACCENT" stroke="none" d="M8 6h8v4H8z"/>',
    "journal": '<path d="M5 3h14v18H5zM9 3v18"/><path stroke="ACCENT" d="M12.500 8H16M12.500 12H16"/>',
    "lab": '<path d="M8 3h8M10 3v6L4 21h16L14 9V3"/><path fill="ACCENT" stroke="none" d="M9.200 13.500h5.600l2.500 5.500H6.700z"/>',
    # Answers and money
    "up": '<path stroke="ACCENT" d="M12 21V4M5 11l7-7 7 7"/>',
    "down": '<path d="M12 3v17M5 13l7 7 7-7"/>',
    "wait": '<path d="M8 4v16M16 4v16"/>',
    "edge": '<path d="M4 3v18M20 3v18"/>' + slab(6.8, 17.5, 11, 1.6),
    "money": '<circle cx="12" cy="12" r="9"/><path stroke="ACCENT" d="M15.500 9H10.500a1.500 1.500 0 0 0 0 3h3a1.500 1.500 0 0 1 0 3H8.500M12 6.500V9M12 15v2.500"/>',
    "stop": '<path d="M8 3h8l5 5v8l-5 5H8l-5-5V8zM9 9l6 6M15 9l-6 6"/>',
    "alert": '<path d="M5 18V10a7 7 0 0 1 14 0v8M2.500 18h19M9.500 21.500h5"/>',
}


def icons():
    for name, art in ICONS.items():
        body = STROKE + art + "</g>"
        write(f"icons/svg/{name}.svg", svg(24, 24, body.replace("ACCENT", "var(--icon-accent, currentColor)")))
        flat = body.replace("ACCENT", MINT_MAIN).replace("currentColor", ICE)
        png(svg(24, 24, flat), f"icons/png/{name}-96.png", 96)


# --- Spinner ----------------------------------------------------------------


def spinner():
    css = """<style>
.slab{animation:run 1.1s cubic-bezier(.65,0,.35,1) infinite}
@keyframes run{0%{transform:translate(-37px,46px)}42%,58%{transform:none}100%{transform:translate(37px,-46px)}}
@media (prefers-reduced-motion:reduce){.slab{animation:glow 2s ease-in-out infinite}@keyframes glow{50%{opacity:.35}}}
</style>"""

    def moving(ink, arm, track):
        return (
            f'{css}<clipPath id="a"><path d="{poly(ARM)}"/></clipPath>'
            f'<path fill="{ink}" d="{poly(STEM)}{poly(LEG)}"/><path fill="{track}" d="{poly(ARM)}"/>'
            f'<g clip-path="url(#a)"><path class="slab" fill="{arm}" d="{poly(ARM)}"/></g>'
        )

    label = ' role="img" aria-label="Loading"'
    write("spinner/spinner-on-dark.svg", svg(K_W, K_H, moving(ICE, MINT_MAIN, INK["700"]), extra=label))
    write("spinner/spinner-on-light.svg", svg(K_W, K_H, moving(BLACK, MINT["700"], INK["200"]), extra=label))

    bars = """<style>
path{animation:step .9s linear infinite}path:nth-of-type(2){animation-delay:.15s}path:nth-of-type(3){animation-delay:.3s}
@keyframes step{0%,60%,100%{opacity:.22}20%{opacity:1}}
@media (prefers-reduced-motion:reduce){path{animation-duration:2.4s}}
</style>"""
    small_bars = "".join(f'<path fill="currentColor" d="M{x} 20L{x + 9.6:g} 8h5.600L{x + 5.6:g} 20Z"/>' for x in (0.4, 8.4, 16.4))
    write("spinner/spinner-small.svg", svg(32, 28, bars + small_bars, extra=label))

    # Frames for a GIF, for places that cannot play an SVG.
    ease = lambda t: 4 * t**3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2
    frames, fps = 33, 30
    with tempfile.TemporaryDirectory() as tmp:
        for i in range(frames):
            t = i / frames
            k = -1 + ease(t / 0.42) if t < 0.42 else 0 if t < 0.58 else ease((t - 0.58) / 0.42)
            body = (
                rect(128, BLACK)
                + f'<clipPath id="a"><path d="{poly(ARM)}"/></clipPath><g transform="translate(28 20)">'
                + f'<path fill="{ICE}" d="{poly(STEM)}{poly(LEG)}"/><path fill="{INK["700"]}" d="{poly(ARM)}"/>'
                + f'<g clip-path="url(#a)"><path fill="{MINT_MAIN}" d="{poly(ARM, 37 * k, -46 * k)}"/></g></g>'
            )
            png(svg(128, 128, body), Path(tmp) / f"{i:03}.png", 256)
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(fps), "-i", f"{tmp}/%03d.png", "-vf",
             "split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none", str(ROOT / "spinner/spinner.gif")],
            check=True,
        )


if __name__ == "__main__":
    logos()
    icons()
    pwa()
    spinner()
    print("logo, icons, pwa and spinner written")
