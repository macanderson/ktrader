"""Writes templates/ktrader-document.dotx and .docx as raw Office XML.

The cover art sits in the first page's header, so nobody drags it by accident.
The title is a content control: type it once and the page header follows.
"""

import zipfile
from html import escape

from brand import ARM, BLACK, ICE, INK, K_H, LEG, MINT, MINT_MAIN, ROOT, SKY, STEM, WORD_H, WORD_W
from powerpoint import CT, REL, XML, i, letters_path, polygon, rels, solid, theme

NS = (
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    f'xmlns:r="{REL}" '
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" '
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" '
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
)
PAGE_W, PAGE_H = i(8.5), i(11)
HEX = lambda c: c[1:]
TITLE = "Document title"


def clip(points, w, h):
    """Cuts a shape at the page edge, so nothing hangs off the paper."""
    for inside, cross in (
        (lambda p: p[0] >= 0, lambda a, b: (0, a[1] + (b[1] - a[1]) * -a[0] / (b[0] - a[0]))),
        (lambda p: p[0] <= w, lambda a, b: (w, a[1] + (b[1] - a[1]) * (w - a[0]) / (b[0] - a[0]))),
        (lambda p: p[1] >= 0, lambda a, b: (a[0] + (b[0] - a[0]) * -a[1] / (b[1] - a[1]), 0)),
        (lambda p: p[1] <= h, lambda a, b: (a[0] + (b[0] - a[0]) * (h - a[1]) / (b[1] - a[1]), h)),
    ):
        out = []
        for n, b in enumerate(points):
            a = points[n - 1]
            if inside(a) != inside(b):
                out.append(cross(a, b))
            if inside(b):
                out.append(b)
        points = out
    return points


class Art:
    def __init__(self):
        self.n, self.out = 10, ""

    def shape(self, name, x, y, w, h, geometry, color):
        self.n += 1
        self.out += (
            f'<wps:wsp><wps:cNvPr id="{self.n}" name="{name}"/><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="{round(x)}" y="{round(y)}"/><a:ext cx="{round(w)}" cy="{round(h)}"/></a:xfrm>'
            f"{geometry}{solid(color)}<a:ln><a:noFill/></a:ln></wps:spPr><wps:bodyPr/></wps:wsp>"
        )

    def path(self, name, x, y, w, h, pw, ph, path, color):
        self.shape(name, x, y, w, h, f'<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="{pw}" h="{ph}">{path}</a:path></a:pathLst></a:custGeom>', color)

    def poly(self, name, points, x, y, s, color):
        pts = clip([(x + px * s, y + py * s) for px, py in points], PAGE_W, PAGE_H)
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        x0, y0, w, h = min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)
        unit = [(px / 1000, py / 1000) for px, py in pts]
        self.path(name, x0, y0, w, h, round(w / 10), round(h / 10), polygon(unit, x0 / 1000, y0 / 1000), color)

    def k(self, x, y, s, stem, leg, arm):
        self.poly("k stem", STEM, x, y, s, stem)
        self.poly("k leg", LEG, x, y, s, leg)
        self.poly("k edge", ARM, x, y, s, arm)

    def logo(self, x, y, width, ink, arm):
        s = width / WORD_W
        self.k(x, y, s, ink, ink, arm)
        self.path("trader", x, y, width, WORD_H * s, round(WORD_W * 100), round(WORD_H * 100), letters_path(), ink)

    def anchor(self, w, h, x=0, y=0, name="Cover art"):
        return (
            f'<w:r><mc:AlternateContent><mc:Choice Requires="wpg"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1">'
            f'<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>{x}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>{y}</wp:posOffset></wp:positionV>'
            f'<wp:extent cx="{w}" cy="{h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="{self.n + 1}" name="{name}" descr="ktrader"/><wp:cNvGraphicFramePr/>'
            f'<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{w}" cy="{h}"/><a:chOff x="0" y="0"/><a:chExt cx="{w}" cy="{h}"/></a:xfrm></wpg:grpSpPr>{self.out}</wpg:wgp></a:graphicData></a:graphic>'
            f"</wp:anchor></w:drawing></mc:Choice><mc:Fallback/></mc:AlternateContent></w:r>"
        )


# --- Text -------------------------------------------------------------------


def run(text, props=""):
    text = escape(text.replace("'", "’"), quote=False)
    return f'<w:r>{f"<w:rPr>{props}</w:rPr>" if props else ""}<w:t xml:space="preserve">{text}</w:t></w:r>'


def p(text, style=None, extra=""):
    """**Bold** marks bold text."""
    runs = "".join(run(t, "<w:b/>" if n % 2 else "") for n, t in enumerate(text.split("**")) if t)
    return f'<w:p><w:pPr>{f"<w:pStyle w:val=\"{style}\"/>" if style else ""}{extra}</w:pPr>{runs}</w:p>'


def control(tag, text, paragraph=None):
    """A box to type in. The title is stored with the file, so every copy of it changes together."""
    bind = ('<w:dataBinding w:prefixMappings="xmlns:ns0=\'http://purl.org/dc/elements/1.1/\' xmlns:ns1=\'http://schemas.openxmlformats.org/package/2006/metadata/core-properties\' " '
            'w:xpath="/ns1:coreProperties[1]/ns0:title[1]" w:storeItemID="{6C3C8BC8-F283-45AE-878A-BAB7291924A1}"/>') if tag == "Title" else ""
    inner = p(text, paragraph) if paragraph else run(text)
    return f'<w:sdt><w:sdtPr><w:alias w:val="{tag}"/><w:tag w:val="{tag.lower()}"/>{bind}<w:text/></w:sdtPr><w:sdtContent>{inner}</w:sdtContent></w:sdt>'


def table(rows, widths):
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    body = ""
    for n, row in enumerate(rows):
        cells = "".join(
            f'<w:tc><w:tcPr><w:tcW w:w="{w}" w:type="dxa"/></w:tcPr>{p(t, "TableText", "" if c in (0, len(row) - 1) else "<w:jc w:val=\"right\"/>")}</w:tc>' for c, (t, w) in enumerate(zip(row, widths))
        )
        body += f'<w:tr><w:trPr><w:cantSplit/>{"<w:tblHeader/>" if n == 0 else ""}</w:trPr>{cells}</w:tr>'
    return (
        f'<w:tbl><w:tblPr><w:tblStyle w:val="ktraderTable"/><w:tblW w:w="{sum(widths)}" w:type="dxa"/><w:tblLayout w:type="fixed"/>'
        f'<w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>{grid}</w:tblGrid>{body}</w:tbl>'
    )


def styles():
    def style(sid, name, based="Normal", nxt=None, ppr="", rpr="", quick=True, kind="paragraph"):
        return (
            f'<w:style w:type="{kind}" w:styleId="{sid}"><w:name w:val="{name}"/>{f"<w:basedOn w:val=\"{based}\"/>" if based else ""}{f"<w:next w:val=\"{nxt}\"/>" if nxt else ""}'
            f'<w:uiPriority w:val="1"/>{"<w:qFormat/>" if quick else ""}{f"<w:pPr>{ppr}</w:pPr>" if ppr else ""}{f"<w:rPr>{rpr}</w:rPr>" if rpr else ""}</w:style>'
        )

    gap = lambda before, after, line=None: f'<w:spacing w:before="{before}" w:after="{after}"' + (f' w:line="{line}" w:lineRule="auto"' if line else "") + "/>"
    size = lambda pt: f'<w:sz w:val="{round(pt * 2)}"/><w:szCs w:val="{round(pt * 2)}"/>'
    color = lambda c: f'<w:color w:val="{HEX(c)}"/>'
    numbered = lambda num, level=0: f'<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{num}"/></w:numPr>'
    head = lambda n, pt, before, after: style(f"Heading{n}", f"heading {n}", nxt="Normal", ppr=f'<w:keepNext/><w:keepLines/>{gap(before, after, 252)}<w:outlineLvl w:val="{n - 1}"/>', rpr=f'<w:b/><w:bCs/>{color(BLACK)}{size(pt)}')
    toc = lambda n, left: style(f"TOC{n}", f"toc {n}", quick=False, ppr=f'<w:tabs><w:tab w:val="right" w:pos="9360"/></w:tabs>{gap(120 if n == 1 else 20, 20)}<w:ind w:left="{left}"/>', rpr="<w:b/>" if n == 1 else "")
    rule = lambda side: f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="{HEX(INK["200"])}"/>'
    return XML + (
        f"<w:styles {NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme=\"minorHAnsi\" w:hAnsiTheme=\"minorHAnsi\" w:eastAsiaTheme=\"minorEastAsia\" w:cstheme=\"minorBidi\"/>"
        f'{color(INK["800"])}{size(10.5)}<w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>{gap(0, 140, 300)}</w:pPr></w:pPrDefault></w:docDefaults>'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
        '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>'
        '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
        '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:semiHidden/></w:style>'
        + style("Title", "Title", nxt="Subtitle", ppr=f'{gap(8900, 200, 228)}<w:ind w:right="1700"/>', rpr=f"<w:b/>{color(ICE)}{size(44)}")
        + style("Subtitle", "Subtitle", nxt="CoverDetails", ppr=f'{gap(0, 200)}<w:ind w:right="2200"/>', rpr=f'{color(INK["200"])}{size(16)}')
        + style("CoverDetails", "Cover details", ppr=gap(0, 40), rpr=f'{color(INK["300"])}{size(11)}')
        + head(1, 24, 480, 160) + head(2, 16, 320, 100) + head(3, 12, 240, 60)
        + style("Lead", "Lead", nxt="Normal", ppr=gap(0, 240, 310), rpr=f'{color(INK["600"])}{size(14)}')
        + "".join(style(f"ListBullet{n or ''}", f"List Bullet{f' {n}' if n else ''}", ppr=f"{numbered(1, max(n - 1, 0))}{gap(0, 80)}") for n in (0, 2, 3))
        + "".join(style(f"ListNumber{n or ''}", f"List Number{f' {n}' if n else ''}", ppr=f"{numbered(2, max(n - 1, 0))}{gap(0, 80)}") for n in (0, 2))
        + style("Callout", "Callout", ppr=f'<w:keepLines/><w:pBdr>{"".join(f"<w:{s} w:val=\"single\" w:sz=\"48\" w:space=\"4\" w:color=\"{HEX(INK["100"])}\"/>" for s in ("top", "left", "bottom", "right"))}</w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="{HEX(INK["100"])}"/>{gap(240, 300)}<w:ind w:left="180" w:right="180"/>', rpr=f"{color(BLACK)}{size(11)}")
        + style("Quote", "Quote", ppr=f'<w:keepLines/>{gap(280, 280, 288)}<w:ind w:right="1200"/>', rpr=f"<w:b/>{color(BLACK)}{size(17)}")
        + style("Caption", "caption", ppr=f"{gap(100, 240)}", rpr=f'{color(INK["600"])}{size(9)}')
        + style("SmallPrint", "Small print", ppr=gap(120, 80, 270), rpr=f'{color(INK["600"])}{size(8.5)}')
        + style("TableText", "Table text", ppr=gap(70, 70, 252), rpr=size(9.5))
        + style("ContentsHeading", "Contents heading", nxt="Normal", ppr=gap(0, 240), rpr=f"<w:b/>{color(BLACK)}{size(24)}") + toc(1, 0) + toc(2, 240)
        + style("Header", "header", quick=False, ppr=gap(0, 0), rpr=f'{color(INK["600"])}{size(8.5)}')
        + style("Footer", "footer", quick=False, ppr=f'<w:tabs><w:tab w:val="right" w:pos="9360"/></w:tabs>{gap(0, 0)}', rpr=f'{color(INK["600"])}{size(8.5)}')
        + style("Hyperlink", "Hyperlink", "DefaultParagraphFont", rpr=f'{color(SKY["600"])}<w:u w:val="single"/>', quick=False, kind="character")
        + f'<w:style w:type="table" w:customStyle="1" w:styleId="ktraderTable"><w:name w:val="ktrader table"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="40"/><w:qFormat/>'
        f'<w:tblPr><w:tblBorders>{rule("bottom")}{rule("insideH")}</w:tblBorders><w:tblCellMar><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr>'
        f'<w:tblStylePr w:type="firstRow"><w:rPr><w:b/>{color(BLACK)}</w:rPr><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="{HEX(INK["100"])}"/></w:tcPr></w:tblStylePr></w:style></w:styles>'
    )


def numbering():
    def levels(kind):
        out = ""
        for n in range(3):
            left = 340 * (n + 1)
            fmt, text = ("bullet", "•") if kind == "bullet" else (("decimal", "lowerLetter", "lowerRoman")[n], f"%{n + 1}.")
            out += (f'<w:lvl w:ilvl="{n}"><w:start w:val="1"/><w:numFmt w:val="{fmt}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{left}" w:hanging="340"/></w:pPr>'
                    f'<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:color w:val="{HEX(INK["600"])}"/></w:rPr></w:lvl>')
        return out

    return XML + (
        f'<w:numbering {NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>{levels("bullet")}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="multilevel"/>{levels("number")}</w:abstractNum>'
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>'
    )


def headers():
    cover = Art()
    cover.shape("Cover", -45720, -45720, PAGE_W + 91440, PAGE_H + 91440, '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', BLACK)
    cover.k(i(1.15), i(-1.6), i(0.094), INK["900"], INK["850"], MINT_MAIN)
    cover.logo(i(1), i(0.95), i(1.9), ICE, MINT_MAIN)
    small = Art()
    small.k(0, 0, i(0.26) / K_H, BLACK, BLACK, MINT["700"])
    first = f'<w:hdr {NS}><w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr>{cover.anchor(PAGE_W, PAGE_H)}</w:p></w:hdr>'
    rest = f'<w:hdr {NS}><w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="right"/></w:pPr>{small.anchor(round(i(0.26) * 72 / 88), i(0.26), i(1), i(0.52), "ktrader mark")}{control("Title", TITLE)}</w:p></w:hdr>'
    field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
    foot = f'<w:ftr {NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>{run("ktrader")}<w:r><w:tab/></w:r>{field}</w:p></w:ftr>'
    blank = f'<w:ftr {NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr></w:p></w:ftr>'
    return XML + first, XML + rest, XML + foot, XML + blank


HEADINGS = [(1, "Start here", 2), (2, "Styles", 2), (2, "Lists", 2), (1, "Tables and callouts", 3), (2, "A table", 3), (2, "A callout", 3), (2, "A quote", 3), (1, "Before you share it", 4)]


def document():
    def heading(text):
        n = [h[1] for h in HEADINGS].index(text)
        level = HEADINGS[n][0]
        brk = "<w:pageBreakBefore/>" if level == 1 else ""
        return f'<w:p><w:pPr><w:pStyle w:val="Heading{level}"/>{brk}</w:pPr><w:bookmarkStart w:id="{n}" w:name="_Toc{n + 1:03}"/>{run(text)}<w:bookmarkEnd w:id="{n}"/></w:p>'

    lines = ""
    for n, (level, text, page) in enumerate(HEADINGS):
        start = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-2" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' if n == 0 else ""
        end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>' if n == len(HEADINGS) - 1 else ""
        lines += f'<w:p><w:pPr><w:pStyle w:val="TOC{level}"/></w:pPr>{start}<w:hyperlink w:anchor="_Toc{n + 1:03}" w:history="1">{run(text)}<w:r><w:tab/></w:r>{run(str(page))}</w:hyperlink>{end}</w:p>'

    size = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1620" w:right="1440" w:bottom="1300" w:left="1440" w:header="740" w:footer="620" w:gutter="0"/>'
    cover_end = f'<w:p><w:pPr><w:pStyle w:val="CoverDetails"/><w:sectPr><w:headerReference w:type="first" r:id="rId1"/><w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="first" r:id="rId4"/><w:footerReference w:type="default" r:id="rId3"/>{size}<w:titlePg/></w:sectPr></w:pPr></w:p>'
    calls = [("Call", "Our odds", "Price", "Fee", "Edge", "Result"), ("Up", "58%", "51¢", "2¢", "+5¢", "Hit"), ("Down", "61%", "55¢", "2¢", "+4¢", "Missed"), ("Wait", "52%", "51¢", "2¢", "−1¢", "No trade")]
    body = (
        control("Title", TITLE, "Title") + control("Subtitle", "One line that says what this is for", "Subtitle") + control("Details", "Name and date", "CoverDetails") + cover_end
        + p("Contents", "ContentsHeading") + lines
        + heading("Start here")
        + p("Open with the answer. Say in two or three lines what you found and what you want the reader to do.", "Lead")
        + p("Replace this text with your own. Keep each paragraph to one idea and most sentences under 20 words. The brand voice guide has more help.")
        + heading("Styles")
        + p("Pick a style from the Styles gallery instead of changing the font by hand. That way, one change updates the whole file.")
        + p("Headings", "Heading3") + p("Use Heading 1 for a new part, Heading 2 for a topic and Heading 3 for a detail. Heading 1 starts a new page.")
        + p("Text", "Heading3") + p("Use Lead for the opening lines, Normal for the rest and Small print for risk notes.")
        + heading("Lists") + p("Use bullets when the order doesn't matter:")
        + p("Our odds: how likely we think it is", "ListBullet") + p("The price: what it costs to get in", "ListBullet") + p("The fee comes on top of the price", "ListBullet2") + p("The edge: what's left after the fee", "ListBullet")
        + p("Use numbers when it does:") + p("Check the odds.", "ListNumber") + p("Check the price and the fee.", "ListNumber") + p("If nothing is left, wait.", "ListNumber")
        + heading("Tables and callouts") + heading("A table") + p("Line up numbers on the right. Show losses next to wins.")
        + table(calls, [1560] * 6) + p("Table 1. Three example calls. These numbers are made up.", "Caption")
        + heading("A callout") + p("**The point in one line.** Use a callout for the one thing a reader must not miss. One a page is plenty.", "Callout")
        + heading("A quote") + p("“58% is not a promise. It's 42% wrong, on purpose.”", "Quote")
        + heading("Before you share it")
        + p("Is the answer in the first lines?", "ListBullet") + p("Is every number real, or marked as an example?", "ListBullet") + p("Are losses as easy to find as wins?", "ListBullet")
        + p("Did you update the contents? Right-click the list and choose Update Field.", "ListBullet")
        + p("18+ only. Trading can lose money, including all you put in. Past results don't tell you what comes next. ktrader is not part of Kalshi and doesn't give financial advice.", "SmallPrint")
        + f'<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="default" r:id="rId3"/>{size}<w:pgNumType w:start="1"/></w:sectPr>'
    )
    return XML + f"<w:document {NS}><w:body>{body}</w:body></w:document>"


def build():
    first, rest, foot, blank = headers()
    wm = CT + "wordprocessingml."
    core = "application/vnd.openxmlformats-package.core-properties+xml"
    parts = [
        ("word/header1.xml", first, wm + "header+xml"), ("word/header2.xml", rest, wm + "header+xml"), ("word/footer1.xml", foot, wm + "footer+xml"), ("word/footer2.xml", blank, wm + "footer+xml"),
        ("word/styles.xml", styles(), wm + "styles+xml"), ("word/numbering.xml", numbering(), wm + "numbering+xml"), ("word/theme/theme1.xml", theme("light"), CT + "theme+xml"),
        ("word/settings.xml", XML + f'<w:settings {NS}><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-US"/><w:clrSchemeMapping w:bg1="light1" w:t1="dark1" w:bg2="light2" w:t2="dark2" w:accent1="accent1" w:accent2="accent2" w:accent3="accent3" w:accent4="accent4" w:accent5="accent5" w:accent6="accent6" w:hyperlink="hyperlink" w:followedHyperlink="followedHyperlink"/></w:settings>', wm + "settings+xml"),
        ("docProps/core.xml", XML + f'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{TITLE}</dc:title><dc:creator>ktrader</dc:creator></cp:coreProperties>', core),
    ]
    links = rels([("header", "header1.xml"), ("header", "header2.xml"), ("footer", "footer1.xml"), ("footer", "footer2.xml"), ("styles", "styles.xml"), ("numbering", "numbering.xml"), ("theme", "theme/theme1.xml"), ("settings", "settings.xml")])
    root = rels([("officeDocument", "word/document.xml"), ("http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml")])
    for ext, main in (("dotx", "template"), ("docx", "document")):
        over = "".join(f'<Override PartName="/{path}" ContentType="{kind}"/>' for path, _, kind in parts)
        with zipfile.ZipFile(ROOT / f"templates/ktrader-document.{ext}", "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("[Content_Types].xml", XML + f'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="{wm}{main}.main+xml"/>{over}</Types>')
            z.writestr("_rels/.rels", root)
            z.writestr("word/document.xml", document())
            z.writestr("word/_rels/document.xml.rels", links)
            for path, data, _ in parts:
                z.writestr(path, data)


if __name__ == "__main__":
    build()
    print("word template written")
