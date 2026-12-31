"""The icon, the logo and the start screen of the app in `apps/widget`, for iPhone and Mac.

Run it after a change in brand.py: python3 apple.py. Needs rsvg-convert.
"""

import json
import subprocess

from brand import BLACK, ICE, INK, K_H, K_W, MINT, ROOT, WORD_H, WORD_W, mark, svg, wordmark

WIDGET = ROOT.parent.parent / "apps/widget"
APP = WIDGET / "App/Assets.xcassets"
SHARED = WIDGET / "Shared/Brand.xcassets"
INFO = {"author": "xcode", "version": 1}
DARK = [{"appearance": "luminosity", "value": "dark"}]
TINTED = [{"appearance": "luminosity", "value": "tinted"}]

# The k on the start screen, in points. `Splash` in the app starts with it at the same place.
START_K_H = 56


def contents(folder, **what):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "Contents.json").write_text(json.dumps({**what, "info": INFO}, indent=2) + "\n")


def png(path, size, drawing):
    run = ["rsvg-convert", "-w", str(size), "-h", str(size), "-o", str(path)]
    subprocess.run(run, input=drawing.encode(), check=True)


def icon(ground, ink, arm, inset=0, radius=0):
    """The k as in pwa/icon-1024.png, on a square or on the smaller round one that a Mac wants."""
    side = 1024 - 2 * inset
    s = side * 540 / 1024 / K_H
    back = f'<rect x="{inset}" y="{inset}" width="{side}" height="{side}" rx="{radius}" fill="{ground}"/>'
    return svg(1024, 1024, back + mark(ink, arm, None, 512 - K_W * s / 2, 512 - K_H * s / 2, s))


def icons():
    folder = APP / "AppIcon.appiconset"
    phone = {"idiom": "universal", "platform": "ios", "size": "1024x1024"}
    images = [
        {"filename": "iphone.png", **phone},
        {"appearances": DARK, "filename": "iphone.png", **phone},
        {"appearances": TINTED, "filename": "iphone-tinted.png", **phone},
    ]
    contents(folder)
    png(folder / "iphone.png", 1024, icon(BLACK, ICE, MINT["400"]))
    # The iPhone colors it by its brightness, so the arm keeps a tone of its own.
    png(folder / "iphone-tinted.png", 1024, icon("#000000", "#FFFFFF", INK["300"]))
    for size in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            name = f"mac-{size * scale}.png"
            png(folder / name, size * scale, icon(BLACK, ICE, MINT["400"], 100, 185))
            images.append(
                {"filename": name, "idiom": "mac", "scale": f"{scale}x", "size": f"{size}x{size}"}
            )
    contents(folder, images=images)


def picture(folder, dark, light=None):
    """Drawn sharp at every size. With `light` it follows the look of the system."""
    images = [{"filename": "light.svg" if light else "dark.svg", "idiom": "universal"}]
    if light:
        images.append({"appearances": DARK, "filename": "dark.svg", "idiom": "universal"})
    keep = {"preserves-vector-representation": True}
    contents(folder, images=images, properties=keep)
    for name, drawing in (("dark", dark), ("light", light)):
        if drawing:
            (folder / f"{name}.svg").write_text(drawing)


def logos():
    for folder in (APP, SHARED):
        contents(folder)
    small = (18, 22)
    on_light = (BLACK, MINT["700"])
    picture(
        SHARED / "Mark.imageset",
        svg(*small, mark(), f"0 0 {K_W} {K_H}"),
        svg(*small, mark(*on_light), f"0 0 {K_W} {K_H}"),
    )
    word = (round(24 * WORD_W / WORD_H, 2), 24)
    view = f"0 0 {WORD_W} {WORD_H}"
    picture(
        APP / "Wordmark.imageset",
        svg(*word, wordmark(), view),
        svg(*word, wordmark(*on_light), view),
    )
    s = START_K_H / K_H
    k = svg(round(K_W * s, 2), START_K_H, mark(), f"0 0 {K_W} {K_H}")
    name = svg(round(WORD_W * s, 2), round(WORD_H * s, 2), wordmark(), view)
    picture(APP / "StartMark.imageset", k)
    picture(APP / "StartWordmark.imageset", name)


def black():
    parts = {c: f"0x{BLACK[i : i + 2]}" for c, i in (("red", 1), ("green", 3), ("blue", 5))}
    color = {"color-space": "srgb", "components": {**parts, "alpha": "1.000"}}
    contents(APP / "StartGround.colorset", colors=[{"color": color, "idiom": "universal"}])


icons()
logos()
black()
