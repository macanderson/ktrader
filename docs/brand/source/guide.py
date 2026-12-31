"""Writes guide.html. Its styles are in guide.css, next to this file.

To make guide.pdf, open guide.html in a browser and choose Print PDF.
"""

import re
from html import escape
from pathlib import Path

from brand import (
    AMBER, ARM, BLACK, CORAL, ICE, INK, K_H, K_W, LEG, MINT, MINT_MAIN, PLAIN_LINE,
    ROOT, SKY, SLOGAN, STEM, WORD_H, WORD_W, contrast, mark, poly, wordmark,
)
from tokens import ROLES, WASHES

CSS = Path(__file__).with_name("guide.css").read_text()


def E(text):
    return escape(text.replace("'", "’"), quote=False)


def role_colors(n):
    """Every color role as a CSS variable. n is 0 for dark and 1 for light."""

    def rgba(color, alpha):
        r, g, b = (int(color[i : i + 2], 16) for i in (1, 3, 5))
        return f"rgb({r} {g} {b} / {alpha:g})"

    solid = "".join(f"--{k}:{v[n]};" for k, v in ROLES.items())
    return solid + "".join(f"--{k}:{rgba(*v[n])};" for k, v in WASHES.items())


def k(stem, arm, style=""):
    return f'<svg viewBox="0 0 {K_W} {K_H}" aria-hidden="true" style="{style}">{mark(stem, arm)}</svg>'


def full_name(ink, arm):
    return f'<svg class="name" viewBox="0 0 {WORD_W} {WORD_H}" role="img" aria-label="ktrader">{wordmark(ink, arm)}</svg>'


def icon(file):
    source = (ROOT / f"icons/svg/{file}.svg").read_text()
    body = re.search(r"<svg[^>]*>(.*)</svg>", source, re.S)[1]
    return f'<svg viewBox="0 0 24 24" aria-hidden="true">{body}</svg>'


def img(path, alt, cls=""):
    head = (ROOT / path).read_bytes()[:24]  # a PNG keeps its size here
    w, h = int.from_bytes(head[16:20]), int.from_bytes(head[20:24])
    return f'<img class="{cls}" src="{path}" alt="{E(alt)}" width="{w}" height="{h}">'


def fig(inner, caption, cls=""):
    return f'<figure class="{cls}">{inner}<figcaption>{E(caption)}</figcaption></figure>'


def panel(inner, bg=BLACK, cls=""):
    return f'<div class="panel {cls}" style="background:{bg}">{inner}</div>'


def table(head, body):
    h = "".join(f"<th>{c}</th>" for c in head)
    b = "".join("<tr>" + "".join(f'<td data-l="{head[n]}">{c}</td>' for n, c in enumerate(row)) + "</tr>" for row in body)
    return f"<table><thead><tr>{h}</tr></thead><tbody>{b}</tbody></table>"


SECTIONS = []


def section(sid, title, lead, body):
    SECTIONS.append((sid, title))
    return f'<section id="{sid}"><header><h2>{title}</h2><p>{lead}</p></header>{body}</section>'


# --- Sections ---------------------------------------------------------------


def idea():
    def bar(label, value, start, width, color, text):
        place = f"left:{start / 60:.2%};width:{width / 60:.2%};background:var(--{color})"
        return f'<div class="bar"><span>{label}</span><div><i style="{place}"></i></div><b style="color:var(--{text})">{value}</b></div>'

    return section(
        "idea", "The idea", "A price can be off. The mint piece of the k is that gap, and so is the edge.",
        f'<div class="idea"><div class="bigk">{k("var(--foreground)", "var(--up-mark)")}</div><div class="bars">'
        + bar("Our odds", "58¢", 0, 58, "model-mark", "foreground")
        + bar("The price", "51¢", 0, 51, "market", "soft")
        + bar("The fee", "2¢", 51, 2, "market", "soft")
        + bar("The edge", "+5¢", 53, 5, "up-mark", "up")
        + "<p>Example numbers. These colors stay the same everywhere: ktrader’s odds are white or black, the market’s price is gray, and the edge is mint.</p></div></div>",
    )


def logo():
    versions = [
        (BLACK, ICE, MINT_MAIN, "On black. Use this one first."),
        ("#FFFFFF", BLACK, MINT["700"], "On white. The mint is darker so it stays clear."),
        (MINT_MAIN, BLACK, BLACK, "On mint. One color."),
        (SKY["800"], "#FFFFFF", "#FFFFFF", "On a photo or another color. One color."),
    ]
    shut = (
        f'<svg viewBox="0 0 {K_W} {K_H}" aria-hidden="true"><path fill="{ICE}" d="{poly(STEM)}"/>'
        f'<path fill="{MINT_MAIN}" d="{poly(ARM, -8, 0)}"/><path fill="{ICE}" d="{poly(LEG, -10, -5)}"/></svg>'
    )
    stretched = f'<svg viewBox="0 0 {K_W} {K_H}" preserveAspectRatio="none" aria-hidden="true" style="width:120px;height:56px">{mark()}</svg>'
    double = f'<svg viewBox="0 0 {WORD_W + 104} {WORD_H}" aria-hidden="true" style="width:84%;height:auto">{mark()}{wordmark(dx=104)}</svg>'
    wrong = [
        (k(ICE, CORAL["400"]), "Change the mint piece to another color"),
        (k(MINT_MAIN, MINT_MAIN), "Make the whole k mint"),
        (stretched, "Stretch it"),
        (k(ICE, MINT_MAIN, "transform:rotate(-18deg)"), "Tilt it"),
        (shut, "Close the gaps"),
        (double, "Put the k next to the full name"),
    ]
    space = (
        f'<svg viewBox="-24 -24 {WORD_W + 48} {K_H + 48}" role="img" aria-label="The logo with clear space on every side">'
        f'<rect x="-18" y="-18" width="{WORD_W + 36}" height="{K_H + 36}" fill="{INK["700"]}"/>'
        f'<rect width="{WORD_W}" height="{K_H}" fill="{BLACK}"/>{wordmark()}</svg>'
    )
    sizes = "".join(f'<span>{k(ICE, MINT_MAIN, f"height:{h}px;width:auto")}{h}px</span>' for h in (96, 48, 32, 16))
    return section(
        "logo", "Logo", "The k is the first letter of the name. Use the full name when there’s room and the k alone when there isn’t.",
        '<div class="g2">' + "".join(fig(panel(full_name(ink, arm), bg), text) for bg, ink, arm, text in versions) + '</div><div class="g2">'
        + fig(panel(space), "Keep space on every side as wide as the k's upright.")
        + fig(panel(sizes, cls="sizes"), "Smallest sizes: 16 pixels high for the k, 80 pixels wide for the full name.")
        + '</div><h3>Don’t</h3><div class="g6">' + "".join(fig(panel(art, cls="small"), text) for art, text in wrong) + "</div>",
    )


def color():
    fields = [
        ("Black", BLACK, ICE, "The background. It leans blue, so it looks cold.", "f-black"),
        ("Mint", MINT_MAIN, MINT["950"], "Money: gains, prices going up, the edge and the buy button.", "f-mint"),
        ("Ice", ICE, BLACK, "Main text, and ktrader’s own odds.", ""),
        ("Steel", INK["400"], BLACK, "The market’s price, and labels.", ""),
        ("Coral", CORAL["400"], CORAL["950"], "Losses and prices going down.", ""),
        ("Amber", AMBER["400"], BLACK, "Warnings only.", ""),
        ("Sky", SKY["300"], BLACK, "The focus ring and order sizes.", ""),
    ]
    blocks = "".join(f'<div class="{cls}" style="background:{bg};color:{fg}"><b>{n}</b><code>{bg}</code><span>{t}</span></div>' for n, bg, fg, t, cls in fields)

    def scale(name, colors):
        steps = "".join(f'<span style="background:{c};color:{max((ICE, BLACK), key=lambda t: contrast(c, t))}">{s}</span>' for s, c in colors.items())
        return f'<div class="scale" role="img" aria-label="{name} scale">{steps}</div>'

    def cells(role):
        out = [f"<code>{role}</code>", E(ROLES[role][2])]
        for n in (0, 1):
            c = ROLES[role][n]
            out += [f'<i class="chip" style="background:{c}"></i><code>{c.lower()}</code>', f"{contrast(c, ROLES['background'][n]):.1f}"]
        return out

    used = ("foreground", "soft", "muted-foreground", "up", "down", "warn", "market")
    return section(
        "color", "Color", "Mostly black, with a little mint. Mint means money, so when it shows up, it matters.",
        f'<div class="fields">{blocks}</div><div class="notes">'
        "<p><b>Keep mint for money.</b> Don’t use it for links, borders or decoration. The logo and the big cropped k are the only exceptions.</p>"
        "<p><b>Never use color alone.</b> Up and down also get a sign, an arrow or a word.</p>"
        "<p><b>Main buttons are ice on black.</b> On a light page, they’re black. Only a buy button is mint.</p></div>"
        f'<h3>Scales</h3>{scale("Ink", INK)}{scale("Mint", MINT)}<h3>Text colors</h3>'
        + table(["Role", "Use", "Dark", "Dark contrast", "Light", "Light contrast"], [cells(r) for r in used])
        + '<p class="note">Contrast compares each color with the page behind it. Text needs 4.5 or more. The market color is for marks in charts, which need 3.</p>',
    )


def typeset():
    return section(
        "type", "Type", "Mona Sans does almost everything. It’s free to use and comes from Google Fonts.",
        f'<div class="spec"><p style="font-size:clamp(44px,8vw,92px);font-weight:700;font-stretch:115%">{SLOGAN}</p><small>Mona Sans, weight 700, width 115. Slogans and page titles.</small></div>'
        '<div class="spec"><p style="font-size:30px;font-weight:650;font-stretch:106%">Wait. Nothing’s cheap right now.</p><small>Mona Sans, weight 650. Headings, always in sentence case.</small></div>'
        '<div class="spec"><p class="body">Every 15 minutes, a new market asks if Bitcoin will be up or down. We work out our own odds and show you the gap.</p><small>Mona Sans, weight 420, 16 or 17 pixels, up to 70 characters a line.</small></div>'
        '<div class="spec"><p class="nums">58% 51¢ +5¢ −$5.10</p><small>Tabular figures, so columns line up and digits don’t jump.</small></div>'
        '<div class="spec"><p class="mono">KXBTC15M</p><small>JetBrains Mono, for tickers and code only.</small></div>'
        '<p class="note">PowerPoint and Word files use Arial, because almost every computer has it.</p>',
    )


def icons():
    tint = {"up": "var(--up-mark)", "edge": "var(--up-mark)", "money": "var(--up-mark)", }
    names = "home now levels flow markets backtest bot news journal lab up down wait edge money stop alert".split()
    grid = "".join(f'<li class="{n}" style="--icon-accent:{tint.get(n, "currentColor")}">{icon(n)}{n.capitalize()}</li>' for n in names)
    spinner = lambda look: f'<img src="spinner/spinner-on-{look}.svg" alt="Spinner" width="72" height="88">'
    apps = [("icon-192", "App icon"), ("icon-maskable-192", "Android app icon"), ("shortcut-home", "Home shortcut"), ("shortcut-markets", "Markets shortcut"), ("shortcut-bot", "Bot shortcut"), ("shortcut-journal", "Journal shortcut")]
    return section(
        "icons", "Icons and spinner", "Icons are 24 pixels square with 2-pixel lines and sharp corners. Money icons get mint. The rest match the text.",
        f'<ul class="icons">{grid}</ul><h3>Spinner</h3><div class="g2">'
        + fig(panel(spinner("dark")), "The mint piece slides through the k. For people who turn off motion, it fades instead.")
        + fig(panel(spinner("light"), "#FFFFFF"), "The light version. A small one takes the color of the text around it.")
        + '</div><h3>App icons</h3><div class="apps">' + "".join(img(f"pwa/{f}.png", alt, "app") for f, alt in apps) + "</div>",
    )


def calls():
    cards = [
        ("up", "Up", "5¢ cheap", "Our odds 58%, price 51¢, fee 2¢"),
        ("wait", "Wait", "The price is fair", "Our odds 52%, price 51¢, fee 2¢"),
        ("down", "Loss", "−$5.10", "The call was 58%. This was the other 42%."),
    ]
    return section(
        "app", "Calls in the app", "A call, a wait and a loss get the same space and the same type size.",
        '<div class="g3">' + "".join(f'<div class="call {c}"><div>{icon(c)}<b>{a}</b></div><p>{b}</p><small>{d}</small></div>' for c, a, b, d in cards)
        + '</div><div class="buttons"><button type="button" class="b1">Open on Kalshi</button><button type="button" class="b2">Buy up at 51¢</button><button type="button">See the math</button></div>'
        '<p class="note">Example numbers. The first button is the main one, the second is for buying, and the third is for everything else.</p>',
    )


def wallpapers():
    designs = ("cut", "levels", "quiet")
    desk = "".join(img(f"wallpapers/desktop/ktrader-{d}-4k-3840x2160.png", f"{d.capitalize()} desktop wallpaper") for d in designs)
    phone = "".join(img(f"wallpapers/phone/ktrader-{d}-iphone-1320x2868.png", f"{d.capitalize()} phone wallpaper") for d in designs)
    return section(
        "wallpapers", "Wallpapers", "Three designs for phones and desktops: cut, levels and quiet. Phone versions stay calm behind the clock.",
        f'<div class="walls"><div class="desk">{desk}</div><div class="phones">{phone}</div></div>',
    )


def social():
    wide = [
        ("x/ktrader-x-header-1500x500", "X header, 1500 × 500"),
        ("linkedin/ktrader-linkedin-personal-1584x396", "LinkedIn personal banner, 1584 × 396"),
        ("linkedin/ktrader-linkedin-company-1128x191", "LinkedIn company cover, 1128 × 191"),
        ("link-preview/link-preview-1200x630", "Link preview, 1200 × 630"),
        ("youtube/ktrader-youtube-banner-2560x1440", "YouTube banner, 2560 × 1440. Phones show only the middle."),
        ("youtube/ktrader-youtube-thumbnail-1280x720", "YouTube thumbnail, 1280 × 720"),
    ]
    tall = [
        ("tiktok/ktrader-tiktok-cover-1080x1920", "TikTok cover. TikTok has no banner.", ""),
        ("tiktok/ktrader-tiktok-end-card-1080x1920", "TikTok end card", ""),
        ("post/ktrader-post-example-1080x1350", "Post, 1080 × 1350", ""),
        ("avatar/ktrader-avatar-black-1024", "Profile photo", "round"),
        ("avatar/ktrader-avatar-mint-1024", "Second profile photo", "round"),
    ]
    return section(
        "social", "Social images", "Words stay clear of the profile photo and the buttons that each site puts on top.",
        '<div class="g3">' + "".join(fig(img(f"social/{f}.png", t), t) for f, t in wide) + '</div><div class="g5">' + "".join(fig(img(f"social/{f}.png", t), t, c) for f, t, c in tall) + "</div>",
    )


def voice():
    traits = [
        ("Quick", "The answer first. The reason in one line."), ("Plain", "Words a friend would use."), ("Straight", "Losses get the same size and words as wins."),
        ("Dry", "A light joke is fine. Never about a loss."), ("Open", "We show the math and say what we don't know."),
    ]
    lines = [
        ("X", "The price is wrong. By 5¢, after fees."), ("TikTok", "We said wait 40 times today. Here's the one time we didn't."), ("Alert", "Up looks 5¢ cheap at 51¢. 9 min left."),
        ("A loss", "Down $5.10. The call was 58%, and this was the other 42%."), ("X", "58% is not a promise. It's 42% wrong, on purpose."), ("Daily stop", "You hit your $60 stop. The bot is off until tomorrow."),
    ]
    words = [
        ("edge", "alpha, free money, sure thing"), ("call", "tip, pick, lock"), ("wait", "no signal, hold off"),
        ("up, down", "bullish, bearish, moon, dump"), ("what you can lose", "downside exposure"), ("practice money", "paper, simulated capital"),
    ]
    never = [
        "Promise a profit, or call a trade safe or sure.", "Show wins without the losses, or made-up results as real.", "Rush anyone. No “last chance” and no “don't miss out.”",
        "Reward trading more. No streaks, confetti or badges.", "Tell someone to win back a loss.", "Suggest that Kalshi runs, backs or approves ktrader.", "Write for anyone under 18.",
    ]
    return section(
        "voice", "Voice", "For people aged 18 to 34 who are new to trading, live on their phones and spot hype fast. Talk like the friend who checked the math.",
        f'<div class="slogan"><p>{SLOGAN}</p><span>{PLAIN_LINE}</span></div><div class="notes">'
        "<p><b>Aim it at the price.</b> Never at a person, and never at Kalshi.</p><p><b>Don’t promise after it.</b> “The price is wrong” is fine. “So you’ll win” is not.</p>"
        "<p><b>Keep it for the brand.</b> For a call, give the number: “Up looks 5¢ cheap.”</p></div>"
        '<dl class="traits">' + "".join(f"<div><dt>{a}</dt><dd>{E(b)}</dd></div>" for a, b in traits)
        + '</dl><h3>Sample lines</h3><div class="g3">' + "".join(f"<blockquote><p>{E(t)}</p><cite>{w}</cite></blockquote>" for w, t in lines)
        + '</div><p class="note">All numbers are examples.</p><div class="g2 text"><div><h3>Words</h3>' + table(["Say", "Not"], [(f"<b>{a}</b>", b) for a, b in words])
        + "</div><div><h3>Never</h3><ul>" + "".join(f"<li>{E(n)}</li>" for n in never)
        + '</ul></div></div><h3>Small print</h3><p class="legal">18+ only. Trading can lose money, including all you put in. Past results don’t tell you what comes next. ktrader is not part of Kalshi and doesn’t give financial advice.</p>'
        '<p class="note">Put this on every ad, video description and results page. Have a lawyer read ads before they run. The full guide is in <code>voice.md</code>.</p>',
    )


def templates():
    slides = [("deck-title", "Title slide"), ("deck-number", "Big number"), ("deck-chart", "Chart and note"), ("deck-light", "Table, light version")]
    pages = [("doc-cover", "Word cover"), ("doc-text", "Word page with text and lists"), ("doc-page", "Word page with a table")]
    shots = lambda items: "".join(fig(img(f"templates/preview/{f}.png", t), t) for f, t in items)
    return section(
        "templates", "Templates", "PowerPoint comes in dark and light, each with 20 layouts: the 11 standard ones, plus 9 more. Word has a cover, contents, tables and callouts.",
        f'<div class="g2">{shots(slides)}</div><div class="g3 pages">{shots(pages)}</div>',
    )


def files():
    paths = [
        ("logo/", "The full name and the k, as SVG and PNG"), ("icons/", "17 interface icons, as SVG and PNG"), ("spinner/", "Animated SVGs and a GIF"),
        ("pwa/", "Favicons, app icons, start screens, web manifest, offline page and head tags"), ("tokens/", "Color tokens for shadcn/ui, for any other project, and as JSON"),
        ("wallpapers/", "Phone and desktop"), ("social/", "X, LinkedIn, TikTok, YouTube, link preview and posts"), ("templates/", "PowerPoint and Word"),
        ("voice.md", "The full voice guide"), ("source/", "The scripts that make all of this"),
    ]
    return section("files", "Files", "Everything is in <code>docs/brand</code> in the ktrader repository.", table(["Path", "Contents"], [(f"<code>{a}</code>", b) for a, b in paths]))


SCRIPT = """{
  const root = document.documentElement;
  const theme = document.getElementById("theme");
  const notice = document.getElementById("notice");
  const system = matchMedia("(prefers-color-scheme: light)");
  const now = () => root.dataset.ktTheme || root.dataset.theme || (system.matches ? "light" : "dark");
  const label = () => { theme.textContent = now() === "dark" ? "Light" : "Dark"; };
  theme.addEventListener("click", () => {
    const next = now() === "dark" ? "light" : "dark";
    root.dataset.ktTheme = next;
    try { localStorage.setItem("ktrader:theme", next); } catch {}
    label();
  });
  new MutationObserver(label).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  system.addEventListener("change", label);
  label();
  let timer;
  document.getElementById("print").addEventListener("click", () => {
    if (self === top) return print();
    notice.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { notice.hidden = true; }, 9000);
  });
}"""
SAVED = 'try{const t=localStorage.getItem("ktrader:theme");if(t==="light"||t==="dark")document.documentElement.dataset.ktTheme=t}catch{}'
SEARCH = (
    "Brand guide for ktrader, which makes signals and bots for Kalshi. It covers the logo, near-black and mint colors, type, icons, spinner, "
    "wallpapers, social images, brand voice and Office templates. A style guide or brand book with light and dark views."
)


def build():
    body = "".join(part() for part in (idea, logo, color, typeset, icons, calls, wallpapers, social, voice, templates, files))
    dark, light = role_colors(0), role_colors(1)
    theme = (
        f":root{{color-scheme:dark;{dark}}}"
        f"@media(prefers-color-scheme:light){{:root:not([data-theme],[data-kt-theme]){{color-scheme:light;{light}}}}}"
        f':root[data-theme="light"]:not([data-kt-theme]){{color-scheme:light;{light}}}'
        f':root[data-kt-theme="light"]{{color-scheme:light!important;{light}}}:root[data-kt-theme="dark"]{{color-scheme:dark!important}}'
        f"@media print{{:root:root:root{{color-scheme:light!important;{light}--background:#fff}}}}"
    )
    short = ("logo", "color", "type", "icons", "social", "voice", "templates", "files")
    link = lambda s, t: f'<a href="#{s}">{t}</a>'
    nav = "".join(link(s, "Icons" if s == "icons" else "Social" if s == "social" else t) for s, t in SECTIONS if s in short)
    art = (
        f'<svg viewBox="0 0 {K_W} {K_H}" aria-hidden="true"><path fill="{INK["900"]}" d="{poly(STEM)}"/>'
        f'<path fill="{INK["850"]}" d="{poly(LEG)}"/><path class="edge" fill="{MINT_MAIN}" d="{poly(ARM)}"/></svg>'
    )
    (ROOT / "guide.html").write_text(f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>ktrader brand guide</title>
<meta name="claude:search" content="{SEARCH}">
<!-- Written by source/guide.py. Change the script, not this file. -->
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="pwa/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500&family=Mona+Sans:wdth,wght@75..125,200..900&display=swap">
<style>{theme}
{CSS}</style><script>{SAVED}</script></head><body>
<div class="top"><div>{full_name("currentColor", "var(--up-mark)")}<nav aria-label="Sections">{nav}</nav><button type="button" id="theme">Light</button><button type="button" id="print">Print PDF</button></div></div>
<p id="notice" role="status" hidden>This viewer can’t print. Use <code>docs/brand/guide.pdf</code>, or open <code>guide.html</code> in your browser and print it there.</p>
<main><div class="hero">{art}<div><h1>{SLOGAN.replace(" is", "<br>is")}</h1><p>{PLAIN_LINE}</p></div></div>
<section id="contents"><header><h2>Contents</h2></header>{"".join(link(s, t) for s, t in SECTIONS)}</section>{body}</main>
<footer>ktrader brand guide, December 2026. ktrader is not part of Kalshi.</footer><script>{SCRIPT}</script></body></html>
""")


if __name__ == "__main__":
    build()
    print("guide written")
