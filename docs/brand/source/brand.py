"""The ktrader brand in numbers: colors, logo geometry and small helpers.

Every other script in this folder reads this file, so a color or a shape is
written down once. Uses the Python standard library only.
"""

import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# --- Words ------------------------------------------------------------------

SLOGAN = "The price is wrong."
PLAIN_LINE = "Signals and bots for Kalshi"

# --- Colors -----------------------------------------------------------------

INK = {
    "1000": "#020405",
    "950": "#05080B",
    "900": "#080D11",
    "850": "#0D141A",
    "800": "#131C23",
    "700": "#1D2A33",
    "600": "#33434E",
    "500": "#5F727E",
    "400": "#8497A2",
    "300": "#A9B9C1",
    "200": "#D0DBE0",
    "100": "#E4ECEF",
    "50": "#F1F7F7",
}
MINT = {
    "50": "#E9FFF8",
    "100": "#D0FFF1",
    "200": "#A3FFE4",
    "300": "#74FFD7",
    "400": "#3DFFC9",
    "500": "#13E3AF",
    "600": "#00B88C",
    "700": "#008F6E",
    "800": "#007257",
    "900": "#004D3B",
    "950": "#002B21",
}
CORAL = {
    "100": "#FFE3E6",
    "300": "#FF9CA8",
    "400": "#FF6B7D",
    "500": "#F2465C",
    "700": "#C0233C",
    "950": "#33060E",
}
AMBER = {"400": "#FFC857", "700": "#8A5A00"}
SKY = {"200": "#C9E8FF", "300": "#8CCBFF", "400": "#54AEF5", "600": "#1C74BD", "800": "#0E4476"}

BLACK = INK["950"]
ICE = INK["50"]
MINT_MAIN = MINT["400"]

# --- Logo -------------------------------------------------------------------

# The k sits in a box 72 wide and 88 high. Its baseline is y = 88.
K_W, K_H = 72, 88
STEM = [(0, 0), (18, 0), (18, 88), (0, 88)]
ARM = [(26, 54), (50.4, 23.5), (72, 23.5), (39.17, 64.54)]
LEG = [(41.4, 71.4), (52, 58.1), (72, 88), (51.4, 88)]


def poly(points, dx=0.0, dy=0.0, s=1.0):
    pts = [(round(x * s + dx, 3), round(y * s + dy, 3)) for x, y in points]
    return "M" + "L".join(f"{x:g} {y:g}" for x, y in pts) + "Z"


def mark(stem=ICE, arm=MINT_MAIN, leg=None, dx=0.0, dy=0.0, s=1.0):
    """The k as three paths."""
    leg = leg or stem
    return (
        f'<path fill="{stem}" d="{poly(STEM, dx, dy, s)}"/>'
        f'<path fill="{arm}" d="{poly(ARM, dx, dy, s)}"/>'
        f'<path fill="{leg}" d="{poly(LEG, dx, dy, s)}"/>'
    )


# "trader" in Mona Sans, weight 650, width 125, as outlines. Same scale as the k.
_letters = Path(__file__).with_name("wordmark-letters.txt")
LETTERS = _letters.read_text().strip() if _letters.exists() else ""
WORD_W = 453.5  # the right edge of the last r
WORD_H = 89.5  # round letters sit a little below the baseline


def wordmark(ink=ICE, arm=MINT_MAIN, dx=0.0, dy=0.0, s=1.0):
    """The whole name. The k is the mark, so the logo never shows two."""
    return (
        f'<g transform="translate({dx:g} {dy:g}) scale({s:g})">'
        f'{mark(ink, arm)}<path fill="{ink}" d="{LETTERS}"/></g>'
    )


def svg(w, h, body, view=None, extra=""):
    view = view or f"0 0 {w:g} {h:g}"
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:g}" height="{h:g}" '
        f'viewBox="{view}"{extra}>{body}</svg>\n'
    )


# --- Color helpers ----------------------------------------------------------


def rgb(hex_color):
    h = hex_color.lstrip("#")
    return tuple(int(h[i : i + 2], 16) / 255 for i in (0, 2, 4))


def linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def contrast(a, b):
    def lum(h):
        r, g, b_ = (linear(c) for c in rgb(h))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b_

    hi, lo = sorted((lum(a), lum(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def oklch(hex_color, alpha=None):
    r, g, b = (linear(c) for c in rgb(hex_color))
    l_ = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    L = 0.2104542553 * l_ + 0.7936177850 * m - 0.0040720468 * s
    A = 1.9779984951 * l_ - 2.4285922050 * m + 0.4505937099 * s
    B = 0.0259040371 * l_ + 0.7827717662 * m - 0.8086757660 * s
    C = math.hypot(A, B)
    H = math.degrees(math.atan2(B, A)) % 360
    tail = f" / {alpha:g}" if alpha is not None else ""
    return f"oklch({round(L, 4):g} {round(C, 4):g} {round(H, 2):g}{tail})"
