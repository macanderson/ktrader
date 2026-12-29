"""Writes readme/: the banner and the maps in the repository's README, for dark and light pages.

Each picture is a small web page. Chrome draws it with Mona Sans from Google
Fonts, as in images.py, so this script needs a network. The page measures its
own boxes and draws the arrows between them, so a map changes by changing words.

Mint means money here too: only the logo, the edge and the bot's orders use it.
"""

import json
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from brand import ARM, BLACK, ICE, INK, LEG, MINT, MINT_MAIN, PLAIN_LINE, ROOT, SLOGAN, STEM, WORD_H, WORD_W, poly, wordmark
from images import CHROME

OUT = ROOT / "readme"
W = 1200
FONTS = (
    "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500"
    "&family=Mona+Sans:wdth,wght@75..125,200..900&display=block"
)

LOOKS = {
    "dark": {
        "page": BLACK, "card": INK["850"], "group": INK["900"], "line": INK["700"], "text": ICE,
        "soft": INK["300"], "arrow": INK["400"], "money": MINT["400"], "arm": MINT_MAIN,
        "stem": INK["900"], "leg": INK["850"],
    },
    "light": {
        "page": ICE, "card": "#FFFFFF", "group": INK["100"], "line": INK["200"], "text": BLACK,
        "soft": INK["600"], "arrow": INK["500"], "money": MINT["800"], "arm": MINT["700"],
        "stem": INK["100"], "leg": INK["100"],
    },
}

# Draws one arrow for each entry of ARROWS: from box, side, place along the side (0 to 1), and the same for the end.
ARROW_SCRIPT = """
document.fonts.ready.then(() => {
  const layer = document.querySelector("#arrows")
  const at = ([id, side, along]) => {
    const r = document.getElementById(id).getBoundingClientRect()
    if (side === "l" || side === "r")
      return { x: side === "l" ? r.left : r.right, y: r.top + r.height * along, flat: true, way: side === "l" ? -1 : 1 }
    return { x: r.left + r.width * along, y: side === "t" ? r.top : r.bottom, flat: false, way: side === "t" ? -1 : 1 }
  }
  for (const { from, to, money, dashed } of ARROWS) {
    const a = at(from), b = at(to), gap = 5
    const end = b.flat ? { x: b.x + b.way * gap, y: b.y } : { x: b.x, y: b.y + b.way * gap }
    if (a.flat && b.flat && Math.abs(a.y - end.y) < 3) end.y = a.y
    let d
    if (a.flat && b.flat) { const m = (a.x + end.x) / 2; d = `M${a.x} ${a.y}H${m}V${end.y}H${end.x}` }
    else if (!a.flat && !b.flat) { const m = (a.y + end.y) / 2; d = `M${a.x} ${a.y}V${m}H${end.x}V${end.y}` }
    else d = a.flat ? `M${a.x} ${a.y}H${end.x}V${end.y}` : `M${a.x} ${a.y}V${end.y}H${end.x}`
    const color = money ? "MONEY" : "ARROW"
    const s = 9, w = b.way
    const head = b.flat
      ? `M${end.x} ${end.y}l${w * s} ${-s * 0.62}v${s * 1.24}z`
      : `M${end.x} ${end.y}l${-s * 0.62} ${w * s}h${s * 1.24}z`
    layer.innerHTML +=
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${money ? 3 : 2}" stroke-linejoin="round"${dashed ? ' stroke-dasharray="3 6"' : ""}/>` +
      `<path d="${head}" fill="${color}"/>`
  }
})
"""


def page(look, h, css, body, arrows=()):
    c = LOOKS[look]
    script = ARROW_SCRIPT.replace("ARROWS", json.dumps(list(arrows))).replace("MONEY", c["money"]).replace('"ARROW"', f'"{c["arrow"]}"')
    return f"""<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="{FONTS}"><style>
*{{box-sizing:border-box;margin:0}}
main{{width:{W}px;height:{h}px;overflow:hidden;position:relative;border-radius:20px;background:{c["page"]};color:{c["text"]};
font:480 18px/1.35 "Mona Sans";letter-spacing:-.005em}}
b{{display:block;font-weight:640;font-stretch:108%;font-size:21px;line-height:1.2;letter-spacing:-.015em}}
small{{display:block;font-size:17px;color:{c["soft"]};margin-top:5px}}
code{{font:500 16px/1.3 "JetBrains Mono";letter-spacing:-.03em;color:{c["soft"]};display:block;margin-top:5px}}
.card{{background:{c["card"]};border:1.5px solid {c["line"]};border-radius:12px;padding:15px 18px}}
.group{{background:{c["group"]};border-radius:16px}}
.head{{font-weight:600;font-size:17px;color:{c["soft"]}}}
.money{{color:{c["money"]}}}
#arrows{{position:absolute;inset:0;width:100%;height:100%}}
{css}</style><main>{body}<svg id="arrows"></svg></main><script>{script}</script>"""


def card(name, title, words="", code="", style=""):
    code = f"<code>{code}</code>" if code else ""
    words = f"<small>{words}</small>" if words else ""
    return f'<div class="card" id="{name}" style="{style}"><b>{title}</b>{code}{words}</div>'


def arrow(a, b, **how):
    return {"from": a, "to": b, **how}


# --- Banner -----------------------------------------------------------------


def banner(look):
    c, h = LOOKS[look], 400
    s = h / 48
    dx, dy = 955 - 49 * s, h * 0.45 - 44 * s
    shapes = "".join(
        f'<path fill="{fill}" d="{poly(points, dx, dy, s)}"/>'
        for points, fill in ((STEM, c["stem"]), (LEG, c["leg"]), (ARM, c["arm"]))
    )
    logo_w = 330
    css = """svg.art{position:absolute;inset:0}.words{position:absolute;left:64px;top:80px}
h1{font-weight:640;font-stretch:112%;font-size:62px;line-height:1.05;letter-spacing:-.03em;margin-top:52px}
p{font-size:27px;margin-top:14px}"""
    body = (
        f'<svg class="art" width="{W}" height="{h}">{shapes}</svg><div class="words">'
        f'<svg width="{logo_w}" height="{logo_w * WORD_H / WORD_W:.1f}" viewBox="0 0 {WORD_W} {WORD_H}">{wordmark(c["text"], c["arm"])}</svg>'
        f'<h1>{SLOGAN}</h1><p style="color:{c["soft"]}">{PLAIN_LINE}</p></div>'
    )
    return h, page(look, h, css, body)


# --- Maps -------------------------------------------------------------------


def system(look):
    """What runs, and where data goes."""
    h = 800
    css = """.at{position:absolute}.note{position:absolute;font-size:17px;font-weight:560}"""

    def put(name, x, y, w, high, title, words="", code=""):
        return card(name, title, words, code, f"position:absolute;left:{x}px;top:{y}px;width:{w}px;height:{high}px")

    def head(x, words):
        return f'<div class="head at" style="left:{x}px;top:32px">{words}</div>'

    body = (
        head(40, "Sources") + head(330, "Market stream") + head(620, "Programs") + head(930, "Results")
        + put("exchanges", 40, 74, 220, 122, "Kraken, Bitstamp", "Bitcoin prices")
        + put("kalshi", 40, 226, 220, 426, "Kalshi", "Prices, order books, trades and results")
        + put("hub", 330, 74, 220, 392, "Live hub", "Joins the sources into one stream of events.<br><br>With a Kalshi key, prices come the moment they change. Without one, it asks every few seconds.", "packages/live")
        + put("web", 620, 74, 240, 122, "Web server", "Streams to the browser", "apps/web")
        + put("jobs", 620, 226, 240, 122, "Scheduled jobs", "Predict, check, learn", "apps/web/app/api/cron")
        + put("bot", 620, 378, 240, 122, "Bot", "Trades one rule", "apps/bot")
        + put("recorder", 620, 530, 240, 122, "Recorder", "Reads the sources itself", "apps/recorder")
        + put("browser", 930, 74, 230, 122, "Browser", "Runs the engine, shows the pages", "")
        + put("store", 930, 226, 230, 426, "Storage", """<strong>Postgres</strong><br>The permanent journal, saved rules and bot history
<br><br><strong>Private files</strong><br>What was learned, backtest data and recordings
<br><br><strong>Commands</strong><br>The Bot page writes them. The bot reads them""")
        + '<div class="note money" style="left:284px;top:518px;width:150px">Orders come only from the bot</div>'
        + f"""<div class="group at" style="left:40px;top:690px;width:1120px;height:78px;padding:15px 20px;display:flex;align-items:center;gap:20px">
<b style="white-space:nowrap">Engine</b><code style="margin:0;white-space:nowrap">packages/core</code>
<small style="margin:0">Works out every number. The browser, the jobs and the bot all run it.</small></div>"""
    )
    return h, page(look, h, css, body, [
        arrow(["exchanges", "r", 0.5], ["hub", "l", 0.1556]),
        arrow(["kalshi", "r", 0.1432], ["hub", "l", 0.5434]),
        arrow(["hub", "r", 0.1556], ["web", "l", 0.5]),
        arrow(["hub", "r", 0.5434], ["jobs", "l", 0.5]),
        arrow(["hub", "r", 0.9], ["bot", "l", 0.4]),
        arrow(["bot", "l", 0.87], ["kalshi", "r", 0.67], money=True),
        arrow(["kalshi", "r", 0.8568], ["recorder", "l", 0.5]),
        arrow(["web", "r", 0.5], ["browser", "l", 0.5]),
        arrow(["jobs", "r", 0.5], ["store", "l", 0.143]),
        arrow(["bot", "r", 0.5], ["store", "l", 0.5]),
        arrow(["recorder", "r", 0.5], ["store", "l", 0.857]),
    ])


def packages(look):
    """The workspaces in layers. Code may only import from a layer further down."""
    h = 716
    css = """.row{position:absolute;left:40px;width:1120px;padding:18px 20px;display:grid;gap:16px;align-items:stretch}
.row .head{align-self:center;line-height:1.3}"""

    def row(top, high, name, columns, cards):
        return (
            f'<div class="group row" style="top:{top}px;height:{high}px;grid-template-columns:150px {columns}">'
            f'<div class="head">{name}</div>{"".join(cards)}</div>'
        )

    body = (
        row(36, 142, "Programs", "1fr 1fr 1fr", [
            card("web", "Web app", "Pages, routes, jobs, worker", "apps/web"),
            card("bot", "Bot", "The only part that may trade", "apps/bot"),
            card("recorder", "Recorder", "Order books as they happen", "apps/recorder"),
        ])
        + row(202, 142, "Shared parts", "1fr 1fr", [
            card("ui", "Interface", "Theme and components, for the web app only", "packages/ui"),
            card("live", "Live hub", "One stream, and the logic of the jobs", "packages/live"),
        ])
        + row(368, 142, "Connections", "1fr 1fr 1fr", [
            card("kalshi", "Kalshi", "Clients, signing, orders", "packages/kalshi"),
            card("feeds", "Feeds", "Exchanges, index, news", "packages/feeds"),
            card("db", "Storage", "Tables, files, the viewer", "packages/db"),
        ])
        + row(534, 142, "Engine", "1fr", [
            card("core", "Core", "Odds, fees, signals, learning, rules, simulator and limits. Same input, same answer.", "packages/core"),
        ])
    )
    return h, page(look, h, css, body)


def verdict(look):
    """One call, with made-up numbers."""
    h = 360
    css = """.steps{position:absolute;left:40px;top:40px;width:1120px;height:236px;display:grid;grid-template-columns:repeat(4,1fr);gap:44px}
.steps .card{padding:20px}.big{font-weight:660;font-stretch:112%;font-size:50px;line-height:1;letter-spacing:-.035em;margin:0 0 18px;font-variant-numeric:tabular-nums}
.foot{position:absolute;left:40px;right:40px;top:300px;font-size:17px}"""

    def step(name, number, title, words, money=False):
        return f'<div class="card" id="{name}"><div class="big{" money" if money else ""}">{number}</div><b>{title}</b><small>{words}</small></div>'

    body = (
        '<div class="steps">'
        + step("a", "65%", "Our first odds", "From Bitcoin’s price, the strike, the time left and how much it moves")
        + step("b", "58%", "Our odds", "Kalshi’s 51¢ price, moved toward our first odds as far as past results support")
        + step("c", "−2¢", "Costs", "Kalshi’s fee, and the gap between buy and sell prices")
        + step("d", "+5¢", "Edge", "58 − 51 − 2. A call only when the edge is bigger than our doubt", True)
        + f'</div><div class="foot" style="color:{LOOKS[look]["soft"]}">Made-up numbers. Most of the time the edge is too small, and the answer is “wait.”</div>'
    )
    return h, page(look, h, css, body, [arrow([a, "r", 0.5], [b, "l", 0.5]) for a, b in ("ab", "bc", "cd")])


def draw(job):
    design, look = job
    h, html = design(look)
    target = OUT / f"{design.__name__}-{look}.png"
    with tempfile.TemporaryDirectory() as tmp:
        file = Path(tmp) / "page.html"
        file.write_text(html)
        subprocess.run(
            [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2",
             "--default-background-color=00000000", "--virtual-time-budget=8000", f"--user-data-dir={tmp}/profile",
             f"--window-size={W},{h}", f"--screenshot={target}", file.as_uri()],
            check=True, capture_output=True,
        )


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(draw, [(d, look) for d in (banner, system, packages, verdict) for look in LOOKS]))
