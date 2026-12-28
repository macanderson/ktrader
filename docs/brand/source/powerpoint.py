"""Writes templates/ktrader-dark and ktrader-light, each as .potx and .pptx.

The files are written as raw Office XML, so the layouts, theme colors, chart and
logo are native. The only picture is the wallpaper on two sample slides.
Text is Arial because every computer has it.
"""

import io
import re
import zipfile
from html import escape

from brand import AMBER, ARM, BLACK, CORAL, ICE, INK, K_H, K_W, LEG, LETTERS, MINT, MINT_MAIN, PLAIN_LINE, ROOT, SKY, SLOGAN, STEM, WORD_H, WORD_W

EMU = 914400
W, H = 12192000, 6858000
NS = (
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
)
XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
CT = "application/vnd.openxmlformats-officedocument."
TABLE = "{6B747261-6465-4272-8261-6E646B697431}"

THEMES = {
    "dark": dict(dk1=BLACK, lt1=ICE, dk2=INK["800"], lt2=INK["300"], accent1=MINT_MAIN, accent2=SKY["300"], accent3=CORAL["400"],
                 accent4=AMBER["400"], accent5=INK["400"], accent6=MINT["600"], hlink=SKY["300"], folHlink=INK["300"]),
    "light": dict(dk1=BLACK, lt1="#FFFFFF", dk2=INK["600"], lt2=INK["100"], accent1=MINT["700"], accent2=SKY["600"], accent3=CORAL["700"],
                  accent4=AMBER["700"], accent5=INK["500"], accent6=MINT_MAIN, hlink=SKY["600"], folHlink=INK["500"]),
}
MAPS = {
    "dark": 'bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2"',
    "light": 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"',
}
MAP_TAIL = ' accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"'


def i(inches):
    return round(inches * EMU)


def solid(color):
    if color.startswith("#"):
        return f'<a:solidFill><a:srgbClr val="{color[1:]}"/></a:solidFill>'
    return f'<a:solidFill><a:schemeClr val="{color}"/></a:solidFill>'


class Ids:
    def __init__(self):
        self.n = 1

    def __call__(self):
        self.n += 1
        return self.n


def freeform(ids, name, x, y, w, h, path_w, path_h, path, color):
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{ids()}" name="{name}"><a:extLst><a:ext uri="{{C183D7F6-B498-43B3-948B-1728B52AA6E4}}">'
        f'<adec:decorative xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative" val="1"/></a:ext></a:extLst></p:cNvPr>'
        f'<p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{round(x)}" y="{round(y)}"/><a:ext cx="{round(w)}" cy="{round(h)}"/></a:xfrm>'
        f'<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>'
        f'<a:path w="{path_w}" h="{path_h}">{path}</a:path></a:pathLst></a:custGeom>{solid(color)}<a:ln><a:noFill/></a:ln></p:spPr>'
        f'<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>'
    )


def pt(x, y):
    return f'<a:pt x="{round(x * 100)}" y="{round(y * 100)}"/>'


def polygon(points, x0=0.0, y0=0.0):
    first, *rest = [(x - x0, y - y0) for x, y in points]
    return f"<a:moveTo>{pt(*first)}</a:moveTo>" + "".join(f"<a:lnTo>{pt(*p)}</a:lnTo>" for p in rest) + "<a:close/>"


def piece(ids, name, points, x, y, s, color):
    """One part of the k, as its own shape. x, y is the corner of the whole k, s is EMU a unit."""
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    x0, y0, w, h = min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)
    return freeform(ids, name, x + x0 * s, y + y0 * s, w * s, h * s, round(w * 100), round(h * 100), polygon(points, x0, y0), color)


def k(ids, x, y, height, ink, arm, leg=None):
    s = height / K_H
    return piece(ids, "k stem", STEM, x, y, s, ink) + piece(ids, "k leg", LEG, x, y, s, leg or ink) + piece(ids, "k edge", ARM, x, y, s, arm)


def letters_path():
    out = []
    for cmd, args in re.findall(r"([MLCZ])([^MLCZ]*)", LETTERS):
        n = [float(v) for v in args.split()]
        pts = "".join(pt(n[j], n[j + 1]) for j in range(0, len(n), 2))
        out.append({"M": f"<a:moveTo>{pts}</a:moveTo>", "L": f"<a:lnTo>{pts}</a:lnTo>", "C": f"<a:cubicBezTo>{pts}</a:cubicBezTo>", "Z": "<a:close/>"}[cmd])
    return "".join(out)


def logo(ids, x, y, width, ink, arm):
    s = width / WORD_W
    word = freeform(ids, "trader", x, y, WORD_W * s, WORD_H * s, round(WORD_W * 100), round(WORD_H * 100), letters_path(), ink)
    return k(ids, x, y, K_H * s, ink, arm) + word


# --- Placeholders -----------------------------------------------------------


def levels(sizes, color="tx1", bullets=True, bold=False, align="l"):
    out = ""
    for n, size in enumerate(sizes, 1):
        left = 228600 * n if bullets else 0
        mark = f'<a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>' if bullets else "<a:buNone/>"
        out += (
            f'<a:lvl{n}pPr marL="{left}" indent="{-228600 if bullets else 0}" algn="{align}"><a:lnSpc><a:spcPct val="100000"/></a:lnSpc>'
            f'<a:spcBef><a:spcPts val="{900 if n == 1 else 500}"/></a:spcBef>{mark}<a:defRPr sz="{size * 100}" b="{int(bold)}">{solid(color)}</a:defRPr></a:lvl{n}pPr>'
        )
    return f"<a:lstStyle>{out}</a:lstStyle>"


def ph(ids, name, kind=None, idx=None, box=None, prompt="", style="", anchor=None, vert=None, size=None):
    """A placeholder. Without a box it takes its place from the master."""
    attrs = "".join(f' {a}="{v}"' for a, v in (("type", kind), ("orient", "vert" if vert else None), ("sz", size), ("idx", idx)) if v is not None)
    place = ""
    if box:
        x, y, w, h = (i(v) for v in box)
        place = f'<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>'
    body = "<a:bodyPr" + (f' vert="{vert}"' if vert else "") + (f' anchor="{anchor}"' if anchor else "") + "><a:normAutofit/></a:bodyPr>"
    if isinstance(prompt, str):
        paras = f'<a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-US"/><a:t>{escape(prompt)}</a:t></a:r></a:p>'
        if kind == "sldNum":
            paras = '<a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p>'
        elif kind in ("dt", "ftr"):
            paras = f'<a:p>{f"<a:r><a:rPr lang=\"en-US\"/><a:t>{escape(prompt)}</a:t></a:r>" if prompt else ""}<a:endParaRPr lang="en-US"/></a:p>'
    else:
        paras = "".join(f'<a:p><a:pPr lvl="{n}"/><a:r><a:rPr lang="en-US"/><a:t>{escape(t)}</a:t></a:r></a:p>' for n, t in enumerate(prompt))
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{ids()}" name="{name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph{attrs}/></p:nvPr></p:nvSpPr>'
        f'<p:spPr>{place}</p:spPr><p:txBody>{body}{style or "<a:lstStyle/>"}{paras}</p:txBody></p:sp>'
    )


FIVE = ["Click to add text", "Second level", "Third level", "Fourth level", "Fifth level"]
X, CW = 0.6, 12.133  # left margin and content width, in inches
TOP, DEEP = 1.85, 4.65  # where content starts and how tall it is


def footer(ids):
    return ph(ids, "Date", "dt", 10, size="half") + ph(ids, "Footer", "ftr", 11, size="quarter") + ph(ids, "Slide number", "sldNum", 12, size="quarter")


def layouts():
    """name, type, dark cover or not, shapes. Built fresh for each file."""

    def text(sizes, **kw):
        return levels(sizes, **kw)

    flat = lambda size, color="tx1", bold=False: levels([size] * 5, color, False, bold)
    title = lambda ids, **kw: ph(ids, "Title", "title", prompt="Click to add a title", **kw)

    def cover(ids, arm):
        return lambda x, y, s: piece(ids, "k stem", STEM, x, y, s, f"#{INK['900'][1:]}") + piece(ids, "k leg", LEG, x, y, s, f"#{INK['850'][1:]}") + piece(ids, "k edge", ARM, x, y, s, arm)

    def title_slide(ids, arm):
        return (
            cover(ids, arm)(i(4.9), i(-1.4), i(0.1115)) + logo(ids, i(X), i(0.65), i(2.1), "tx1", arm)
            + ph(ids, "Title", "ctrTitle", box=(X, 2.75, 6.6, 2.1), prompt="Click to add a title", style=flat(54, bold=True), anchor="b")
            + ph(ids, "Subtitle", "subTitle", 1, (X, 5.0, 6.0, 1.0), "Click to add a subtitle", flat(20, "tx2")) + footer(ids)
        )

    def section(ids, arm):
        return (
            cover(ids, arm)(i(7.6), i(0.55), i(0.072))
            + ph(ids, "Title", "title", box=(X, 2.35, 7.2, 2.0), prompt="Click to add a section title", style=flat(48, bold=True), anchor="b")
            + ph(ids, "Text", "body", 1, (X, 4.5, 6.6, 1.1), "Click to add one line about this section", flat(20, "tx2")) + footer(ids)
        )

    def closing(ids, arm):
        return (
            cover(ids, arm)(i(4.9), i(-1.4), i(0.1115)) + logo(ids, i(X), i(0.65), i(2.1), "tx1", arm)
            + ph(ids, "Title", "title", box=(X, 2.75, 6.6, 1.6), prompt="Click to add a last line", style=flat(48, bold=True), anchor="b")
            + ph(ids, "Text", "body", 1, (X, 4.5, 6.0, 0.9), "Click to add a name, link or email", flat(20, "tx2"))
            + ph(ids, "Small print", "body", 13, (X, 5.95, 6.2, 0.6), "18+ only. Trading can lose money, including all you put in.", flat(12, "tx2")) + footer(ids)
        )

    half = (CW - 0.5) / 2
    third = (CW - 0.8) / 3
    obj = lambda ids, name, idx, box, sizes=(20, 18, 16, 14, 14), sz="half": ph(ids, name, None, idx, box, FIVE, text(sizes), size=sz)
    label = lambda ids, name, idx, box, prompt="Click to add a label", size=20, color="tx1", bold=True, anchor="b": ph(ids, name, "body", idx, box, prompt, flat(size, color, bold), anchor=anchor)

    def three_numbers(ids, _):
        out = title(ids)
        for n in range(3):
            x = X + n * (third + 0.4)
            out += label(ids, f"Number {n + 1}", 13 + n, (x, 2.4, third, 1.5), "0", 80) + label(ids, f"Label {n + 1}", 16 + n, (x, 4.0, third, 1.5), "Click to say what it counts", 18, "tx2", False, "t")
        return out + footer(ids)

    def three_columns(ids, _):
        out = title(ids)
        for n in range(3):
            x = X + n * (third + 0.4)
            out += label(ids, f"Heading {n + 1}", 13 + n, (x, TOP, third, 0.6)) + obj(ids, f"Content {n + 1}", 16 + n, (x, TOP + 0.75, third, DEEP - 0.75), (16, 14, 14, 14, 14), "quarter")
        return out + footer(ids)

    side = 4.1
    return [
        ("Title Slide", "title", True, title_slide),
        ("Title and Content", "obj", False, lambda d, a: title(d) + ph(d, "Content", None, 1, None, FIVE) + footer(d)),
        ("Section Header", "secHead", True, section),
        ("Two Content", "twoObj", False, lambda d, a: title(d) + obj(d, "Content left", 1, (X, TOP, half, DEEP)) + obj(d, "Content right", 2, (X + half + 0.5, TOP, half, DEEP)) + footer(d)),
        ("Comparison", "twoTxTwoObj", False, lambda d, a: title(d)
            + label(d, "Heading left", 1, (X, TOP, half, 0.6)) + obj(d, "Content left", 2, (X, TOP + 0.75, half, DEEP - 0.75), (18, 16, 14, 14, 14))
            + label(d, "Heading right", 3, (X + half + 0.5, TOP, half, 0.6)) + obj(d, "Content right", 4, (X + half + 0.5, TOP + 0.75, half, DEEP - 0.75), (18, 16, 14, 14, 14), "quarter") + footer(d)),
        ("Title Only", "titleOnly", False, lambda d, a: title(d) + footer(d)),
        ("Blank", "blank", False, lambda d, a: footer(d)),
        ("Content with Caption", "objTx", False, lambda d, a: ph(d, "Title", "title", box=(X, 0.55, side, 1.7), prompt="Click to add a title", style=flat(28, bold=True), anchor="b")
            + ph(d, "Content", None, 1, (X + side + 0.6, 0.6, CW - side - 0.6, 5.9), FIVE, text((22, 18, 16, 14, 14)))
            + ph(d, "Caption", "body", 2, (X, 2.45, side, 4.05), "Click to add a caption", flat(16, "tx2"), size="half") + footer(d)),
        ("Picture with Caption", "picTx", False, lambda d, a: ph(d, "Title", "title", box=(X, 0.55, side, 1.7), prompt="Click to add a title", style=flat(28, bold=True), anchor="b")
            + ph(d, "Picture", "pic", 1, (X + side + 0.6, 0.6, CW - side - 0.6, 5.9), "Click the icon to add a picture", flat(16, "tx2"))
            + ph(d, "Caption", "body", 2, (X, 2.45, side, 4.05), "Click to add a caption", flat(16, "tx2"), size="half") + footer(d)),
        ("Title and Vertical Text", "vertTx", False, lambda d, a: title(d) + ph(d, "Vertical text", "body", 1, None, FIVE, vert="eaVert") + footer(d)),
        ("Vertical Title and Text", "vertTitleAndTx", False, lambda d, a: ph(d, "Vertical title", "title", box=(10.6, 0.6, 2.1, 5.9), prompt="Click to add a title", vert="eaVert")
            + ph(d, "Vertical text", "body", 1, (X, 0.6, 9.6, 5.9), FIVE, vert="eaVert") + footer(d)),
        ("Agenda", None, False, lambda d, a: ph(d, "Title", "title", box=(X, 0.55, 4.4, 2.0), prompt="Agenda", style=flat(44, bold=True), anchor="t")
            + ph(d, "Agenda items", "body", 1, (5.6, 0.62, 7.13, 5.9), "Click to add topics", levels([26] * 5, "tx1", False).replace("<a:buNone/>", '<a:buClr><a:schemeClr val="tx2"/></a:buClr><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPlain"/>').replace('marL="0" indent="0"', 'marL="685800" indent="-685800"').replace('spcPts val="900"', 'spcPts val="2000"')) + footer(d)),
        ("Three Columns", None, False, three_columns),
        ("Big Number", None, False, lambda d, a: title(d) + label(d, "Number", 13, (X, 1.9, CW, 2.7), "0", 166)
            + label(d, "Meaning", 14, (X, 4.75, 8.2, 1.2), "Click to say what the number means", 22, "tx2", False, "t")
            + label(d, "Source", 15, (X, 6.1, 8.2, 0.4), "Source and date", 12, "tx2", False, "b") + footer(d)),
        ("Three Numbers", None, False, three_numbers),
        ("Quote", None, False, lambda d, a: ph(d, "Quote", "title", box=(X, 1.2, 10.6, 3.7), prompt="Click to add a quote", style=flat(44, bold=True), anchor="b")
            + label(d, "Speaker", 13, (X, 5.15, 10.6, 0.7), "Name, role", 18, "tx2", False, "t") + footer(d)),
        ("Chart and Note", None, False, lambda d, a: title(d) + ph(d, "Chart", "chart", 13, (X, TOP, 7.9, DEEP), "Click the icon to add a chart", flat(16, "tx2"))
            + ph(d, "Note", "body", 14, (8.95, TOP, 3.783, DEEP), "Click to say what the chart shows", flat(18)) + footer(d)),
        ("Table", None, False, lambda d, a: title(d) + ph(d, "Table", "tbl", 13, (X, TOP, CW, DEEP), "Click the icon to add a table", flat(16, "tx2")) + footer(d)),
        ("Full Picture", None, False, lambda d, a: ph(d, "Picture", "pic", 13, (0, 0, 13.3334, 7.5), "Click the icon to add a picture", flat(16, "tx2"))),
        ("Closing", None, True, closing),
    ]


# --- Sample slides ----------------------------------------------------------

BUL = lambda *t: "".join(f'<a:p><a:pPr lvl="{lv}"/><a:r><a:rPr lang="en-US"/><a:t>{escape(s.replace("\x27", "’"))}</a:t></a:r></a:p>' for lv, s in [(x if isinstance(x, tuple) else (0, x)) for x in t])


def fill(ids, name, text, kind=None, idx=None, extra=""):
    attrs = "".join(f' {a}="{v}"' for a, v in (("type", kind), ("idx", idx)) if v is not None) + extra
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{ids()}" name="{name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph{attrs}/></p:nvPr></p:nvSpPr>'
        f'<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>{BUL(*text) if isinstance(text, (list, tuple)) else BUL(text)}</p:txBody></p:sp>'
    )


def number(ids):
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{ids()}" name="Slide number"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr></p:nvSpPr>'
        '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>'
    )


def picture(ids, idx, crop=""):
    return (
        f'<p:pic><p:nvPicPr><p:cNvPr id="{ids()}" name="Picture" descr="Rows of slanted marks. Mint ones trace a price that falls, then rises."/><p:cNvPicPr><a:picLocks noGrp="1" noChangeAspect="1"/></p:cNvPicPr>'
        f'<p:nvPr><p:ph type="pic" idx="{idx}"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/>{crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr/></p:pic>'
    )


def chart_frame(ids):
    x, y, w, h = (i(v) for v in (X, TOP, 7.9, DEEP))
    return (
        f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{ids()}" name="Chart" descr="Bar chart: wait 88, up 7, down 5."/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>'
        f'<p:nvPr><p:ph type="chart" idx="13"/></p:nvPr></p:nvGraphicFramePr><p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></p:xfrm>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>'
    )


ROWS = [("Call", "Our odds", "Price", "Fee", "Edge", "Result"), ("Up", "58%", "51¢", "2¢", "+5¢", "Hit"), ("Down", "61%", "55¢", "2¢", "+4¢", "Missed"),
        ("Wait", "52%", "51¢", "2¢", "−1¢", "No trade"), ("Up", "66%", "60¢", "2¢", "+4¢", "Hit")]


def table_frame(ids):
    x, y, w = i(X), i(TOP), i(CW)
    col, high = w // 6, i(0.62)
    rows = ""
    for row in ROWS:
        cells = "".join(
            f'<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="{"l" if n in (0, 5) else "r"}"/><a:r><a:rPr lang="en-US" sz="1800"/><a:t>{t}</a:t></a:r></a:p></a:txBody><a:tcPr marL="137160" marR="137160" anchor="ctr"/></a:tc>'
            for n, t in enumerate(row)
        )
        rows += f'<a:tr h="{high}">{cells}</a:tr>'
    return (
        f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{ids()}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr><p:ph type="tbl" idx="13"/></p:nvPr></p:nvGraphicFramePr>'
        f'<p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{col * 6}" cy="{high * len(ROWS)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
        f'<a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{TABLE}</a:tableStyleId></a:tblPr><a:tblGrid>{f"<a:gridCol w=\"{col}\"/>" * 6}</a:tblGrid>{rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>'
    )


T = lambda d, s: fill(d, "Title", s, "title")
B = lambda d, n, s, idx: fill(d, n, s, "body", idx)
O = lambda d, n, s, idx: fill(d, n, s, None, idx)
SAMPLES = [
    lambda d: fill(d, "Title", "Write the main point here", "ctrTitle") + fill(d, "Subtitle", "Name and date", "subTitle", 1),
    lambda d: T(d, "One slide makes one point") + O(d, "Content", ["Write the point as the title", "Back it up in three lines or fewer", (1, "Add detail at the second level only when it helps"), "Move the rest to your notes"], 1),
    lambda d: T(d, "Name of the section") + B(d, "Text", "Say in one line what this part covers.", 1),
    lambda d: T(d, "Two ideas, side by side") + O(d, "Content left", ["Use this for two parts of one idea", "Keep both sides about the same length"], 1) + O(d, "Content right", ["This side can hold text, a chart, a table or a picture", "Click an icon in an empty box to add one"], 2),
    lambda d: T(d, "Compare two choices") + B(d, "Heading left", "Trade now", 1) + O(d, "Content left", ["Price is 51¢", "Our odds are 58%", "5¢ left after the fee"], 2) + B(d, "Heading right", "Wait", 3) + O(d, "Content right", ["No cost", "No chance to gain", "Another market opens in 15 minutes"], 4),
    lambda d: T(d, "A title, and room for anything below it"),
    lambda d: "",
    lambda d: T(d, "Content with a caption") + O(d, "Content", ["Put the main content here", "It can be text, a chart, a table or a picture"], 1) + B(d, "Caption", "Use the caption to say what matters about it.", 2),
    lambda d: T(d, "A picture with a caption") + picture(d, 1, '<a:srcRect l="16500" r="15500"/>') + B(d, "Caption", "To swap the picture, delete it and click the icon.", 2),
    lambda d: T(d, "Title and vertical text") + fill(d, "Vertical text", ["For languages that read from top to bottom"], "body", 1, ' orient="vert"'),
    lambda d: fill(d, "Vertical title", "Vertical title", "title", None, ' orient="vert"') + fill(d, "Vertical text", ["For languages that read from top to bottom"], "body", 1, ' orient="vert"'),
    lambda d: T(d, "Agenda") + B(d, "Agenda items", ["What we tried", "What we learned", "What we'll do next"], 1),
    lambda d: T(d, "Three parts of one idea") + "".join(B(d, f"Heading {n + 1}", h, 13 + n) + O(d, f"Content {n + 1}", [t], 16 + n) for n, (h, t) in enumerate((("Odds", "How likely we think it is."), ("Price", "What it costs to get in."), ("Edge", "What's left after the fee.")))),
    lambda d: T(d, "Most of the time, the answer is wait") + B(d, "Number", "88%", 13) + B(d, "Meaning", "of our calls said wait. Nothing was cheap enough after fees.", 14) + B(d, "Source", "Example number", 15),
    lambda d: T(d, "Three numbers that tell the story") + "".join(B(d, f"Number {n + 1}", v, 13 + n) + B(d, f"Label {n + 1}", t, 16 + n) for n, (v, t) in enumerate((("58%", "Our odds"), ("51¢", "The price"), ("+5¢", "The edge, after a 2¢ fee")))),
    lambda d: T(d, "“58% is not a promise. It's 42% wrong, on purpose.”") + B(d, "Speaker", "ktrader brand voice", 13),
    lambda d: T(d, "We said wait far more than we said buy") + chart_frame(d) + B(d, "Note", ["Say what the chart shows in one or two lines.", "These are example numbers. Right-click the chart to edit its data."], 14),
    lambda d: T(d, "Show the losses next to the wins") + table_frame(d),
    lambda d: picture(d, 13),
    lambda d: T(d, SLOGAN) + B(d, "Text", PLAIN_LINE, 1) + B(d, "Small print", "18+ only. Trading can lose money, including all you put in.", 13),
]

DATA = [("Wait", 88), ("Up", 7), ("Down", 5)]


def workbook():
    """The small Excel file behind the chart, so PowerPoint can edit its data."""
    rows = '<row r="1"><c r="A1" t="inlineStr"><is><t>Call</t></is></c><c r="B1" t="inlineStr"><is><t>Share of calls</t></is></c></row>'
    rows += "".join(f'<row r="{n}"><c r="A{n}" t="inlineStr"><is><t>{a}</t></is></c><c r="B{n}"><v>{b}</v></c></row>' for n, (a, b) in enumerate(DATA, 2))
    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", XML + f'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{CT}spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="{CT}spreadsheetml.worksheet+xml"/></Types>')
        z.writestr("_rels/.rels", rels([("officeDocument", "xl/workbook.xml")]))
        z.writestr("xl/workbook.xml", XML + f'<workbook xmlns="{main}" xmlns:r="{REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", rels([("worksheet", "worksheets/sheet1.xml")]))
        z.writestr("xl/worksheets/sheet1.xml", XML + f'<worksheet xmlns="{main}"><sheetData>{rows}</sheetData></worksheet>')
    return buf.getvalue()


def chart():
    n = len(DATA)
    font = lambda size: f'<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="{size}">{solid("tx1")}<a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>'
    points = "".join(f'<c:dPt><c:idx val="{j}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr>{solid(c)}</c:spPr></c:dPt>' for j, c in enumerate(("accent5", "accent1", "accent3")))
    cats = "".join(f'<c:pt idx="{j}"><c:v>{a}</c:v></c:pt>' for j, (a, _) in enumerate(DATA))
    vals = "".join(f'<c:pt idx="{j}"><c:v>{b}</c:v></c:pt>' for j, (_, b) in enumerate(DATA))
    return XML + (
        f'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="{REL}">'
        '<c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>'
        f'<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Share of calls</c:v></c:pt></c:strCache></c:strRef></c:tx>'
        f'<c:spPr>{solid("accent1")}</c:spPr><c:invertIfNegative val="0"/>{points}'
        f'<c:dLbls><c:numFmt formatCode="0&quot;%&quot;" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>{font(2000)}<c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>'
        f'<c:cat><c:strRef><c:f>Sheet1!$A$2:$A${n + 1}</c:f><c:strCache><c:ptCount val="{n}"/>{cats}</c:strCache></c:strRef></c:cat>'
        f'<c:val><c:numRef><c:f>Sheet1!$B$2:$B${n + 1}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="{n}"/>{vals}</c:numCache></c:numRef></c:val></c:ser>'
        '<c:gapWidth val="60"/><c:axId val="111"/><c:axId val="222"/></c:barChart>'
        f'<c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln w="12700">{solid("accent5")}</a:ln></c:spPr>{font(1600)}<c:crossAx val="222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>'
        '<c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling><c:delete val="1"/><c:axPos val="l"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>'
        '<c:spPr><a:noFill/></c:spPr></c:plotArea><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>'
    )


# --- Package ----------------------------------------------------------------


def rels(items):
    rows = "".join(f'<Relationship Id="rId{n}" Type="{t if t.startswith("http") else f"{REL}/{t}"}" Target="{target}"/>' for n, (t, target) in enumerate(items, 1))
    return XML + f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rows}</Relationships>'


def theme(mode):
    c = "".join(f'<a:{k_}><a:srgbClr val="{v[1:]}"/></a:{k_}>' for k_, v in THEMES[mode].items())
    font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>'
    ph_ = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
    line = lambda w: f'<a:ln w="{w}" cap="flat" cmpd="sng" algn="ctr">{ph_}<a:prstDash val="solid"/></a:ln>'
    return XML + (
        f'<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="ktrader {mode}"><a:themeElements><a:clrScheme name="ktrader {mode}">{c}</a:clrScheme>'
        f'<a:fontScheme name="ktrader"><a:majorFont>{font}</a:majorFont><a:minorFont>{font}</a:minorFont></a:fontScheme>'
        f'<a:fmtScheme name="ktrader"><a:fillStyleLst>{ph_ * 3}</a:fillStyleLst><a:lnStyleLst>{line(6350)}{line(12700)}{line(19050)}</a:lnStyleLst>'
        f'<a:effectStyleLst>{"<a:effectStyle><a:effectLst/></a:effectStyle>" * 3}</a:effectStyleLst><a:bgFillStyleLst>{ph_ * 3}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>'
    )


TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'


def master(mode, count):
    ids = Ids()
    small = lambda align: levels([11], "tx2", False, align=align)
    body = (
        ph(ids, "Title", "title", box=(X, 0.5, CW, 1.1), prompt="Click to add a title", anchor="t") + ph(ids, "Text", "body", 1, (X, TOP, CW, DEEP), FIVE)
        + ph(ids, "Date", "dt", 2, (8.4, 6.83, 2.9, 0.36), "", small("r"), "ctr", size="half") + ph(ids, "Footer", "ftr", 3, (1.05, 6.83, 6.5, 0.36), "", small("l"), "ctr", size="quarter")
        + ph(ids, "Slide number", "sldNum", 4, (11.5, 6.83, 1.233, 0.36), "", small("r"), "ctr", size="quarter")
        + k(ids, i(X + 0.02), i(6.86), i(0.3), "tx1", "accent1")
    )
    tstyle = f'<a:lvl1pPr algn="l"><a:lnSpc><a:spcPct val="95000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="3600" b="1" kern="1200" spc="-50">{solid("tx1")}<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr>'
    bstyle = levels((20, 18, 16, 14, 14)).replace("<a:lstStyle>", "").replace("</a:lstStyle>", "").replace("</a:defRPr>", '<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr>')
    other = "".join(f'<a:lvl{n}pPr marL="{457200 * (n - 1)}" algn="l"><a:defRPr sz="1800">{solid("tx1")}<a:latin typeface="+mn-lt"/></a:defRPr></a:lvl{n}pPr>' for n in range(1, 6))
    ids_ = "".join(f'<p:sldLayoutId id="{2147483649 + n}" r:id="rId{n + 1}"/>' for n in range(count))
    return XML + (
        f'<p:sldMaster {NS}><p:cSld><p:bg><p:bgPr>{solid("bg1")}<a:effectLst/></p:bgPr></p:bg><p:spTree>{TREE}{body}</p:spTree></p:cSld><p:clrMap {MAPS[mode]}{MAP_TAIL}/>'
        f'<p:sldLayoutIdLst>{ids_}</p:sldLayoutIdLst><p:txStyles><p:titleStyle>{tstyle}</p:titleStyle><p:bodyStyle>{bstyle}</p:bodyStyle><p:otherStyle>{other}</p:otherStyle></p:txStyles></p:sldMaster>'
    )


def color_map(mode, dark):
    if dark and mode == "light":
        return f'<a:overrideClrMapping {MAPS["dark"]}{MAP_TAIL}/>'
    return "<a:masterClrMapping/>"


def layout(mode, name, kind, dark, shapes):
    ids = Ids()
    # In the light file the covers stay black: they swap the color map.
    swap = dark and mode == "light"
    arm = "accent6" if swap else "accent1"
    over = color_map(mode, dark)
    bg = f'<p:bg><p:bgPr>{solid("bg1")}<a:effectLst/></p:bgPr></p:bg>' if dark else ""
    hide = ' showMasterSp="0"' if dark or name == "Full Picture" else ""
    return XML + (
        f'<p:sldLayout {NS}{hide}{f" type=\"{kind}\"" if kind else ""} preserve="1"{"" if kind else " userDrawn=\"1\""}><p:cSld name="{name}">{bg}<p:spTree>{TREE}{shapes(ids, arm)}</p:spTree></p:cSld>'
        f"<p:clrMapOvr>{over}</p:clrMapOvr></p:sldLayout>"
    )


def table_styles():
    line = lambda c, w: f'<a:ln w="{w}">{solid(c)}</a:ln>'
    none = "<a:ln><a:noFill/></a:ln>"
    return XML + (
        f'<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{TABLE}"><a:tblStyle styleId="{TABLE}" styleName="ktrader">'
        f'<a:wholeTbl><a:tcTxStyle><a:schemeClr val="tx1"/></a:tcTxStyle><a:tcStyle><a:tcBdr><a:left>{none}</a:left><a:right>{none}</a:right><a:top>{none}</a:top><a:bottom>{line("accent5", 6350)}</a:bottom><a:insideH>{line("accent5", 6350)}</a:insideH><a:insideV>{none}</a:insideV></a:tcBdr><a:fill><a:noFill/></a:fill></a:tcStyle></a:wholeTbl>'
        f'<a:firstRow><a:tcTxStyle b="on"><a:schemeClr val="tx1"/></a:tcTxStyle><a:tcStyle><a:tcBdr/><a:fill>{solid("bg2")}</a:fill></a:tcStyle></a:firstRow></a:tblStyle></a:tblStyleLst>'
    )


def build(mode):
    parts, types = {}, []

    def add(path, data, kind=None, relations=None):
        parts[path] = data
        if kind:
            types.append((path, kind))
        if relations is not None:
            folder, _, file = path.rpartition("/")
            parts[f"{folder}/_rels/{file}.rels"] = rels(relations)

    all_layouts = layouts()
    n = len(all_layouts)
    pm = CT + "presentationml."
    add("ppt/theme/theme1.xml", theme(mode), CT + "theme+xml")
    add("ppt/slideMasters/slideMaster1.xml", master(mode, n), pm + "slideMaster+xml", [("slideLayout", f"../slideLayouts/slideLayout{j + 1}.xml") for j in range(n)] + [("theme", "../theme/theme1.xml")])
    for j, (name, kind, dark, shapes) in enumerate(all_layouts, 1):
        add(f"ppt/slideLayouts/slideLayout{j}.xml", layout(mode, name, kind, dark, shapes), pm + "slideLayout+xml", [("slideMaster", "../slideMasters/slideMaster1.xml")])
        ids = Ids()
        shapes_ = SAMPLES[j - 1](ids) + ("" if dark or name == "Full Picture" else number(ids))
        relations = [("slideLayout", f"../slideLayouts/slideLayout{j}.xml")]
        if "<p:pic>" in shapes_:
            relations.append(("image", "../media/image1.png"))
        if "c:chart" in shapes_:
            relations.append(("chart", "../charts/chart1.xml"))
        add(f"ppt/slides/slide{j}.xml", XML + f'<p:sld {NS}><p:cSld><p:spTree>{TREE}{shapes_}</p:spTree></p:cSld><p:clrMapOvr>{color_map(mode, dark)}</p:clrMapOvr></p:sld>', pm + "slide+xml", relations)
    add("ppt/charts/chart1.xml", chart(), CT + "drawingml.chart+xml", [("package", "../embeddings/chart1.xlsx")])
    parts["ppt/embeddings/chart1.xlsx"] = workbook()
    wall = ROOT / "wallpapers/desktop/ktrader-levels-4k-3840x2160.png"
    parts["ppt/media/image1.png"] = wall.read_bytes()
    add("ppt/tableStyles.xml", table_styles(), pm + "tableStyles+xml")
    add("ppt/presProps.xml", XML + f"<p:presentationPr {NS}/>", pm + "presProps+xml")
    add("ppt/viewProps.xml", XML + f"<p:viewPr {NS}/>", pm + "viewProps+xml")
    slides = "".join(f'<p:sldId id="{256 + j}" r:id="rId{j + 2}"/>' for j in range(n))
    presentation = XML + f'<p:presentation {NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>{slides}</p:sldIdLst><p:sldSz cx="{W}" cy="{H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'
    links = [("slideMaster", "slideMasters/slideMaster1.xml")] + [("slide", f"slides/slide{j + 1}.xml") for j in range(n)]
    links += [("theme", "theme/theme1.xml"), ("tableStyles", "tableStyles.xml"), ("presProps", "presProps.xml"), ("viewProps", "viewProps.xml")]
    add("ppt/presentation.xml", presentation, None, links)
    add("docProps/core.xml", XML + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>ktrader presentation</dc:title><dc:creator>ktrader</dc:creator></cp:coreProperties>', "application/vnd.openxmlformats-package.core-properties+xml")
    add("docProps/app.xml", XML + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Office PowerPoint</Application></Properties>', CT + "extended-properties+xml")
    root = rels([("officeDocument", "ppt/presentation.xml"), ("http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"), ("extended-properties", "docProps/app.xml")])

    out = ROOT / "templates"
    out.mkdir(exist_ok=True)
    for ext, main in (("potx", "template"), ("pptx", "presentation")):
        over = "".join(f'<Override PartName="/{p}" ContentType="{t}"/>' for p, t in [("ppt/presentation.xml", f"{pm}{main}.main+xml"), *types])
        content = XML + ('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                         f'<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="xlsx" ContentType="{CT}spreadsheetml.sheet"/>{over}</Types>')
        with zipfile.ZipFile(out / f"ktrader-{mode}.{ext}", "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("[Content_Types].xml", content)
            z.writestr("_rels/.rels", root)
            for path, data in parts.items():
                z.writestr(path, data)


if __name__ == "__main__":
    for mode in THEMES:
        build(mode)
    print("powerpoint templates written")
