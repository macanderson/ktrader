"""Turn an existing page into a ktrader page. Only the look changes.

    python3 reskin.py old.html new.html

It knows two kinds of page: work plans and reports built on the --ox-* tokens,
and plain pages built on --bg, --ink and --hot. For anything new, start from
template.html instead.
"""

import re
import sys
from pathlib import Path

HERE = Path(__file__).parent
LOGO = HERE.parent / "logo/svg/ktrader-wordmark-on-dark.svg"

FONTS = (
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?'
    "family=JetBrains+Mono:wght@400;500;700&"
    'family=Mona+Sans:wdth,wght@75..125,200..900&display=swap">'
)
SANS = '"Mona Sans", system-ui, -apple-system, "Segoe UI", Arial, sans-serif'
MONO = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace'

# A name that ends in -ink is the light theme's value. Mint is not here on
# purpose: it means money, so only the logo and the cropped k carry it.
TOKENS = {
    "gold": "light-dark(#05080b, #f1f7f7)",
    "gold-bright": "#d0dbe0",
    "gold-deep": "#05080b",
    "gold-hover-ink": "#33434e",
    "on-gold": "light-dark(#f1f7f7, #05080b)",
    "rust": "#f1f7f7",
    "rust-text": "#f1f7f7",
    "rust-ink": "#05080b",
    "rust-text-ink": "#05080b",
    "ink": "#05080b",
    "void": "#0d141a",
    "panel": "#080d11",
    "hl": "#131c23",
    "border": "#1d2a33",
    "rule": "#33434e",
    "paper": "#f1f7f7",
    "paper-void": "#f1f7f7",
    "paper-panel": "#ffffff",
    "paper-hl": "#e4ecef",
    "paper-border": "#d5dadb",
    "paper-rule": "#a9b9c1",
    "text": "#f1f7f7",
    "text-body": "#d0dbe0",
    "muted": "#8497a2",
    "text-ink": "#05080b",
    "text-ink-body": "#1d2a33",
    "muted-ink": "#4e606b",
    "dim-ink": "#7c8f9a",
    "st-allowed": "#f1f7f7",
    "st-allowed-ink": "#05080b",
    "st-allowed-text": "#f1f7f7",
    "st-allowed-text-ink": "#05080b",
    "st-approval": "#ffc857",
    "st-approval-ink": "#8a5a00",
    "st-approval-text": "#ffc857",
    "st-approval-text-ink": "#8a5a00",
    "st-denied": "#ff6b7d",
    "st-denied-ink": "#c0233c",
    "st-denied-text": "#ff6b7d",
    "st-denied-text-ink": "#c0233c",
    "st-proven": "#8ccbff",
    "st-proven-ink": "#1c74bd",
    "font": SANS,
    "font-display": SANS,
    "font-heading": SANS,
    "font-wordmark": SANS,
    "font-mono": MONO,
    "weight-display": "700",
    "weight-logo": "700",
    "weight-heading": "700",
    "weight-ui": "600",
    "radius-card": "14px",
    "radius-field": "8px",
    "radius-pill": "8px",
    "shadow-panel": "none",
    "shadow-panel-ink": "none",
    "shadow-action": "none",
    "shadow-action-ink": "0 0 0 0 transparent",
    "shadow-action-hover": "none",
    "shadow-action-hover-ink": "none",
    "glass-bar-fill": "100%",
    "glass-bar-fill-ink": "100%",
}

BAR = """<header class="kt-bar" id="top"><div class="w">
<a class="kt-logo" href="#top" aria-label="ktrader">{logo}</a>
<div class="kt-actions"><button type="button" class="q" id="kt-theme">Light mode</button><button type="button" class="q" id="kt-print">Print PDF</button></div>
</div></header>
<p id="kt-notice" role="status" hidden>This viewer can’t print. Save the page as a file, open it in your browser and print it there.</p>"""

THEME_FIRST = """<script>
try {
  const t = localStorage.getItem("ktrader:theme")
  if (t === "light" || t === "dark") document.documentElement.dataset.ktTheme = t
} catch {}
</script>"""


def logo() -> str:
    """The wordmark, with the text color and the arm left to CSS."""
    svg = re.sub(r"\s+", " ", LOGO.read_text().strip())
    svg = re.sub(r'\s(?:width|height|role|aria-label)="[^"]*"', "", svg, count=4)
    svg = svg.replace("<svg", '<svg aria-hidden="true" focusable="false"', 1)
    svg = re.sub(r'fill="#3DFFC9"', 'class="gf" fill="#3DFFC9"', svg, flags=re.I)
    return re.sub(r'fill="#F1F7F7"', 'fill="currentColor"', svg, flags=re.I)


def bar_script() -> str:
    """The theme and print buttons, shared with template.html."""
    page = (HERE / "template.html").read_text()
    code = re.search(r"<script data-bar>(.*?)</script>", page, re.S)
    if not code:
        raise SystemExit("template.html has no bar script")
    text = code.group(1)
    for name in ("theme", "print", "notice"):
        text = text.replace(f'getElementById("{name}")', f'getElementById("kt-{name}")')
    return f"<script>{text}</script>"


def swap(page: str, old: str, new: str, count: int = 1) -> str:
    found = page.count(old)
    if found != count:
        raise SystemExit(f"Expected {count} of {old[:60]!r}, found {found}")
    return page.replace(old, new)


def work_plan(page: str) -> str:
    def style(match: re.Match[str]) -> str:
        css = re.sub(r"@font-face\s*\{[^}]*\}\s*", "", match.group(0))
        for name, value in TOKENS.items():
            css = re.sub(
                rf"(?<![\w-])--ox-{name}:\s*[^;]+;", f"--ox-{name}: {value};", css
            )
        return css

    page = re.sub(r"<style\b.*?</style>", style, page, flags=re.S)
    skin = (HERE / "skin-work-plan.css").read_text()
    page = swap(page, "</head>", f"{FONTS}\n<style>\n{skin}</style>\n</head>")
    page, logos = re.subn(
        r'(<a class="brand"[^>]*aria-label=")oxagen("[^>]*>)\s*<svg.*?</svg>',
        lambda m: f"{m.group(1)}ktrader{m.group(2)}{logo()}",
        page,
        flags=re.S | re.I,
    )
    if logos != 1:
        raise SystemExit(f"Expected one logo, found {logos}")
    page = page.replace("oxagen:theme", "ktrader:theme")
    page = page.replace("An Oxagen work plan:", "A ktrader work plan:")
    page = page.replace(
        "Oxagen branding: gold accents, Space Grotesk headings,",
        "ktrader branding: near-black and mint, Mona Sans headings,",
    )
    page = re.sub(r"Brand source oxagen-brand@\w+", "ktrader is not part of Kalshi", page)
    page = page.replace("${year} Oxagen. All rights", "${year} ktrader. All rights")
    page = page.replace("|| 'oxagen-work-plan')", "|| 'ktrader-work-plan')")
    page = page.replace("|| 'oxagen-report')", "|| 'ktrader-report')")
    return page.replace("|| '#4F545D'", "|| '#4e606b'")


def plain(page: str) -> str:
    page = re.sub(r'<link href="https://fonts\.googleapis[^>]*>', FONTS, page, count=1)
    page = page.replace(
        "Plain black and white page with one yellow panel.",
        "ktrader branding: near-black and mint, dark and light themes.",
    )
    skin = (HERE / "skin-plain.css").read_text()
    page = swap(page, "</head>", f"<style>\n{skin}</style>\n{THEME_FIRST}\n</head>")
    page = swap(page, "<body>", "<body>\n" + BAR.format(logo=logo()))
    return swap(page, "</body>", f"{bar_script()}\n</body>")


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    page = Path(sys.argv[1]).read_text()
    if "skin-work-plan" in page or "kt-bar" in page or "ktrader:theme" in page:
        raise SystemExit("This page already has the ktrader look")
    if "--ox-gold" in page:
        page = work_plan(page)
    elif "--hot:" in page and "--plane:" in page:
        page = plain(page)
    else:
        raise SystemExit("Unknown page. Start from template.html instead")
    Path(sys.argv[2]).write_text(page)


if __name__ == "__main__":
    main()
