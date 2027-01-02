# /// script
# dependencies = ["fonttools==4.60.1", "brotli==1.1.0"]
# ///
"""Writes `files.ts`: Mona Sans in two weights, for the PDF (TrueType) and the page (WOFF2).

    npm pack @fontsource/mona-sans@6.0.2 && tar xzf fontsource-mona-sans-6.0.2.tgz
    uv run packages/reports/src/fonts/build.py package/files

Every digit is as wide as any other, so that columns of numbers line up without a font feature:
a PDF has none. Signs that the font lacks are `safe` in `measure.ts`.
"""

import base64
import io
import sys
import tempfile
from pathlib import Path

from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

FILES = Path(sys.argv[1])
OUT = Path(__file__).with_name("files.ts")
KEEP = [*range(0x20, 0x7F), *range(0xA0, 0x180), 0x2009, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C,
        0x201D, 0x2022, 0x2026, 0x20AC, 0x2122, 0x2190, 0x2191, 0x2192, 0x2193, 0x2212, 0x2264, 0x2265]


def even_digits(font: TTFont) -> None:
    """The digits of the font's own table `tnum`, in the place of the usual ones."""
    table = font["GSUB"].table
    lookups = {i for r in table.FeatureList.FeatureRecord if r.FeatureTag == "tnum" for i in r.Feature.LookupListIndex}
    swap: dict[str, str] = {}
    for index in lookups:
        for part in table.LookupList.Lookup[index].SubTable:
            swap |= getattr(getattr(part, "ExtSubTable", part), "mapping", {})
    for cmap in font["cmap"].tables:
        for code in range(0x30, 0x3A):
            if code in cmap.cmap:
                cmap.cmap[code] = swap.get(cmap.cmap[code], cmap.cmap[code])


def made(weight: int) -> TTFont:
    parts = []
    for name in ("latin", "latin-ext"):
        font = TTFont(FILES / f"mona-sans-{name}-{weight}-normal.woff2")
        if name == "latin":
            even_digits(font)
        font.flavor = None
        if "GSUB" in font:
            del font["GSUB"]
        if name != "latin" and "GPOS" in font:
            del font["GPOS"]
        for table in ("STAT", "DSIG"):
            if table in font:
                del font[table]
        path = Path(tempfile.mkdtemp()) / f"{name}.ttf"
        font.save(path)
        parts.append(str(path))
    font = Merger().merge(parts)
    options = subset.Options(layout_features=["kern"], hinting=False, notdef_outline=True, name_IDs=[0, 1, 2, 4, 6, 13, 14])
    cut = subset.Subsetter(options)
    cut.populate(unicodes=KEEP)
    cut.subset(font)
    # The licence keeps the name Mona for the font as it was published, and this one is changed.
    for entry in font["name"].names:
        if entry.nameID in (1, 4, 6):
            entry.string = "KtraderSans" if entry.nameID == 6 else "Ktrader Sans"
    return font


def packed(font: TTFont, flavor: str | None) -> str:
    font.flavor = flavor
    raw = io.BytesIO()
    font.save(raw)
    return base64.b64encode(raw.getvalue()).decode()


lines = [
    "/**",
    " * Written by `build.py`. Mona Sans, SIL Open Font License 1.1 (`OFL.txt`), as base64: a server",
    " * function finds no file beside itself, and an isolated report may load none.",
    " */",
]
for name, weight in (("REGULAR", 400), ("STRONG", 600)):
    font = made(weight)
    missing = [hex(c) for c in KEEP if c not in font.getBestCmap()]
    digits = {font["hmtx"][font.getBestCmap()[c]][0] for c in range(0x30, 0x3A)}
    if len(digits) != 1:
        raise SystemExit(f"The digits of {weight} differ in width: {digits}")
    print(weight, "lacks", missing)
    lines += [f'export const {name}_TTF =\n  "{packed(font, None)}"', f'export const {name}_WOFF2 =\n  "{packed(font, "woff2")}"']
OUT.write_text("\n".join(lines) + "\n")
print(OUT.stat().st_size)
