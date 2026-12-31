"""Writes tokens/: ktrader.css (any project), shadcn.css (shadcn/ui) and tokens.json."""

import json
import sys

from brand import AMBER, CORAL, ICE, INK, MINT, ROOT, SKY, contrast, oklch

OUT = ROOT / "tokens"
OUT.mkdir(exist_ok=True)

# role: (dark, light, what it is for)
ROLES = {
    "background": (INK["950"], ICE, "The page"),
    "card": (INK["900"], "#FFFFFF", "Panels and cards"),
    "popover": (INK["850"], "#FFFFFF", "Menus and dialogs"),
    "muted": (INK["850"], INK["100"], "Quiet fills"),
    "raised": (INK["800"], INK["200"], "Pressed and selected fills"),
    "foreground": (ICE, BLACK := INK["950"], "Main text"),
    "soft": (INK["300"], INK["600"], "Second text"),
    "muted-foreground": (INK["400"], "#4E606B", "Labels and captions"),
    "faint": (INK["500"], "#7C8F9A", "Marks and disabled text only"),
    "input": (INK["500"], INK["500"], "Borders of fields"),
    "ring": (SKY["300"], SKY["600"], "The focus ring"),
    "up": (MINT["400"], MINT["800"], "Money made and prices up, as text"),
    "up-mark": (MINT["400"], MINT["700"], "Money made and prices up, in charts"),
    "up-solid": (MINT["400"], MINT["400"], "The buy button and the lit call card"),
    "up-ink": (MINT["950"], MINT["950"], "Text on up-solid"),
    "up-ink-soft": (MINT["900"], MINT["900"], "Second text on up-solid"),
    "down": (CORAL["400"], CORAL["700"], "Money lost and prices down, as text"),
    "down-mark": (CORAL["400"], CORAL["700"], "Money lost and prices down, in charts"),
    "down-solid": (CORAL["400"], CORAL["700"], "The lit call card for down"),
    "down-ink": (CORAL["950"], "#FFFFFF", "Text on down-solid"),
    "down-ink-soft": ("#4A0C18", CORAL["100"], "Second text on down-solid"),
    "up-art": (MINT["300"], MINT["300"], "The cropped k on up-solid"),
    "down-art": (CORAL["300"], "#A81A31", "The cropped k on down-solid"),
    "model-mark": (ICE, INK["950"], "ktrader's odds"),
    "market": (INK["400"], INK["500"], "The market's price"),
    "size-retail": (SKY["600"], SKY["300"], "Small orders"),
    "size-mid": (SKY["400"], "#3A8ACB", "Medium orders"),
    "size-whale": (SKY["300"], SKY["600"], "Large orders"),
    "size-mega": (SKY["200"], SKY["800"], "Very large orders"),
    # Told apart by every kind of colour blindness. None is near mint or coral, which mean money.
    "line-1": ("#338CED", "#257DE0", "The second line of a chart that was asked for"),
    "line-2": ("#E76624", "#E0641F", "The third"),
    "line-3": ("#9887EF", "#6A4CE2", "The fourth"),
    "line-4": ("#E24D8B", "#D6478A", "The fifth"),
    "warn": (AMBER["400"], AMBER["700"], "Warnings, as text"),
    "warn-solid": (AMBER["400"], AMBER["400"], "Warning fills"),
}
WASHES = {
    "border": ((ICE, 0.1), (BLACK, 0.12), "Hairlines"),
    "border-strong": ((ICE, 0.18), (BLACK, 0.2), "Stronger hairlines"),
    "up-wash": ((MINT["400"], 0.12), (MINT["500"], 0.18), "Tint behind mint text"),
    "down-wash": ((CORAL["400"], 0.14), (CORAL["500"], 0.1), "Tint behind coral text"),
    "warn-wash": ((AMBER["400"], 0.12), (AMBER["400"], 0.24), "Tint behind a warning"),
}
PAIRS = [  # text or mark, ground, least contrast
    *[(t, g, 4.5) for t in ("foreground", "soft", "muted-foreground", "up", "down", "warn") for g in ("background", "card", "muted")],
    *[(t, g, 3) for t in ("up-mark", "down-mark", "model-mark", "market", "input", "ring", "faint", "size-mid", "size-whale", "size-mega", "line-1", "line-2", "line-3", "line-4") for g in ("background", "card")],
    ("up-ink", "up-solid", 4.5),
    ("up-ink-soft", "up-solid", 4.5),
    ("down-ink", "down-solid", 4.5),
    ("down-ink-soft", "down-solid", 4.5),
    ("up-ink", "up-art", 4.5),
    ("up-ink-soft", "up-art", 4.5),
    ("down-ink", "down-art", 4.5),
    ("down-ink-soft", "down-art", 4.5),
    ("muted-foreground", "raised", 4.5),
]

SCALES = {"ink": INK, "mint": MINT, "coral": CORAL, "amber": AMBER, "sky": SKY}
RADIUS = {"sm": "6px", "md": "8px", "lg": "10px", "xl": "14px", "2xl": "20px"}
SPACE = {"1": "4px", "2": "8px", "3": "12px", "4": "16px", "6": "24px", "8": "32px", "12": "48px", "16": "64px"}
SANS = '"Mona Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Arial, sans-serif'
MONO = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace'


def check():
    bad = []
    for theme, i in (("dark", 0), ("light", 1)):
        for a, b, least in PAIRS:
            got = contrast(ROLES[a][i], ROLES[b][i])
            if got < least:
                bad.append(f"{theme}: {a} on {b} is {got:.2f}, needs {least}")
    if bad:
        sys.exit("\n".join(bad))
    print(f"contrast: {len(PAIRS) * 2} pairs pass")


def general():
    lines = [
        "/*",
        " * ktrader color, type and spacing tokens for any project.",
        " * Written by docs/brand/source/tokens.py. Change the script, not this file.",
        " *",
        " * Dark is the default. Add data-theme=\"light\" to <html> for light.",
        " * Mint means money. Do not use it for links, borders or decoration.",
        " */",
        ":root {",
    ]
    for scale, steps in SCALES.items():
        lines += [f"  --kt-{scale}-{k}: {v.lower()};" for k, v in steps.items()] + [""]
    lines += [f"  --kt-font-sans: {SANS};", f"  --kt-font-mono: {MONO};", ""]
    lines += [f"  --kt-radius-{k}: {v};" for k, v in RADIUS.items()] + [""]
    lines += [f"  --kt-space-{k}: {v};" for k, v in SPACE.items()] + [""]
    lines += ["  --kt-ease: cubic-bezier(0.2, 0.8, 0.2, 1);", "  --kt-fast: 120ms;", "  --kt-normal: 220ms;", "}", ""]

    def block(selector, i, scheme):
        out = [f"{selector} {{", f"  color-scheme: {scheme};"]
        out += [f"  --kt-{k}: {v[i].lower()};" for k, v in ROLES.items()]
        for k, v in WASHES.items():
            color, alpha = v[i]
            n = int(color[1:], 16)
            out.append(f"  --kt-{k}: rgb({n >> 16} {n >> 8 & 255} {n & 255} / {alpha:g});")
        return out + ["}", ""]

    lines += block(":root", 0, "dark") + block('[data-theme="light"]', 1, "light")
    lines += [
        "/* Screens that can show it get a stronger mint. */",
        "@media (color-gamut: p3) {",
        "  :root {",
        "    --kt-mint-400: color(display-p3 0.42 1 0.8);",
        "  }",
        "",
        '  :root:not([data-theme="light"]) {',
        "    --kt-up: var(--kt-mint-400);",
        "    --kt-up-mark: var(--kt-mint-400);",
        "    --kt-up-solid: var(--kt-mint-400);",
        "  }",
        "}",
    ]
    (OUT / "ktrader.css").write_text("\n".join(lines) + "\n")


def shadcn():
    def values(i):
        v = {k: oklch(c[i]) for k, c in ROLES.items()}
        v |= {k: oklch(*c[i]) for k, c in WASHES.items()}
        return v

    def block(selector, i, scheme):
        v = values(i)
        primary, on_primary = (ROLES["foreground"][i], ROLES["background"][i])
        rows = [
            ("background", v["background"]), ("foreground", v["foreground"]),
            ("soft", v["soft"]), ("muted-foreground", v["muted-foreground"]), ("faint", v["faint"]), None,
            ("card", v["card"]), ("card-foreground", "var(--foreground)"),
            ("popover", v["popover"]), ("popover-foreground", "var(--foreground)"),
            ("muted", v["muted"]), ("raised", v["raised"]),
            ("secondary", "var(--muted)"), ("secondary-foreground", "var(--foreground)"),
            ("accent", "var(--muted)"), ("accent-foreground", "var(--foreground)"),
            ("primary", oklch(primary)), ("primary-foreground", oklch(on_primary)), None,
            ("border", v["border"]), ("border-strong", v["border-strong"]),
            ("input", v["input"]), ("ring", v["ring"]), None,
            *[(k, v[k]) for k in ("up", "up-mark", "up-solid", "up-ink", "up-ink-soft", "up-art", "up-wash")],
            *[(k, v[k]) for k in ("down", "down-mark", "down-solid", "down-ink", "down-ink-soft", "down-art", "down-wash")],
            ("wait-solid", "var(--card)"), ("wait-ink", "var(--foreground)"), ("wait-ink-soft", "var(--muted-foreground)"),
            ("destructive", "var(--down)"), None,
            ("model-mark", v["model-mark"]), ("market", v["market"]), None,
            *[(k, v[k]) for k in ("size-retail", "size-mid", "size-whale", "size-mega")], None,
            *[(k, v[k]) for k in ("line-1", "line-2", "line-3", "line-4")], None,
            *[(k, v[k]) for k in ("warn", "warn-solid", "warn-wash")], None,
            ("chart-1", "var(--model-mark)"), ("chart-2", "var(--market)"), ("chart-3", "var(--up-mark)"),
            ("chart-4", "var(--down-mark)"), ("chart-5", "var(--size-mid)"), None,
            ("sidebar", "var(--background)"), ("sidebar-foreground", "var(--foreground)"),
            ("sidebar-primary", "var(--primary)"), ("sidebar-primary-foreground", "var(--primary-foreground)"),
            ("sidebar-accent", "var(--muted)"), ("sidebar-accent-foreground", "var(--foreground)"),
            ("sidebar-border", "var(--border)"), ("sidebar-ring", "var(--ring)"),
        ]
        out = [f"{selector} {{", f"  color-scheme: {scheme};", ""]
        out += ["" if r is None else f"  --{r[0]}: {r[1]};" for r in rows]
        if selector == ":root":
            out += ["", "  --radius: 0.625rem;"]
        return out + ["}", ""]

    extra = [k for k in (*ROLES, *WASHES) if k not in {"background", "foreground", "card", "popover", "muted", "muted-foreground", "border", "input", "ring"}]
    extra += ["wait-solid", "wait-ink", "wait-ink-soft"]
    base = [
        "background", "foreground", "card", "card-foreground", "popover", "popover-foreground", "primary",
        "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground", "accent",
        "accent-foreground", "destructive", "border", "input", "ring", "chart-1", "chart-2", "chart-3", "chart-4",
        "chart-5", "sidebar", "sidebar-foreground", "sidebar-primary", "sidebar-primary-foreground",
        "sidebar-accent", "sidebar-accent-foreground", "sidebar-border", "sidebar-ring",
    ]
    lines = [
        "/*",
        " * ktrader theme for shadcn/ui with Tailwind CSS 4.",
        " * Written by docs/brand/source/tokens.py. Change the script, not this file.",
        " *",
        ' * Import it after "tailwindcss". The names match packages/ui/src/styles/globals.css,',
        " * so the two color blocks can replace the ones there. Keep the --stella line of each:",
        " * it belongs to Stella's mark and not to this brand.",
        " *",
        " * Mint means money: up, up-mark and up-solid. The primary button is not mint.",
        " */",
        "@custom-variant dark (&:is(.dark *));",
        "",
        *block(":root", 1, "light"),
        *block(".dark", 0, "dark"),
        "@theme inline {",
        "  --font-sans:",
        '    var(--font-mona-sans), "Mona Sans", ui-sans-serif, system-ui, -apple-system,',
        '    "Segoe UI", sans-serif;',
        "  --font-mono:",
        '    var(--font-jetbrains-mono), "JetBrains Mono", ui-monospace, "SF Mono", Menlo,',
        "    monospace;",
        "",
        *[f"  --color-{k}: var(--{k});" for k in (*base, *extra)],
        "",
        "  --radius-sm: calc(var(--radius) * 0.6);",
        "  --radius-md: calc(var(--radius) * 0.8);",
        "  --radius-lg: var(--radius);",
        "  --radius-xl: calc(var(--radius) * 1.4);",
        "  --radius-2xl: calc(var(--radius) * 2);",
        "}",
    ]
    (OUT / "shadcn.css").write_text("\n".join(lines) + "\n")


def as_json():
    data = {
        "color": {
            **{s: {k: {"$type": "color", "$value": v.lower()} for k, v in steps.items()} for s, steps in SCALES.items()},
            **{
                theme: {k: {"$type": "color", "$value": v[i].lower(), "$description": v[2]} for k, v in ROLES.items()}
                for theme, i in (("dark", 0), ("light", 1))
            },
        },
        "font": {
            "sans": {"$type": "fontFamily", "$value": ["Mona Sans", "system-ui", "Arial", "sans-serif"]},
            "mono": {"$type": "fontFamily", "$value": ["JetBrains Mono", "ui-monospace", "Menlo", "monospace"]},
        },
        "radius": {k: {"$type": "dimension", "$value": v} for k, v in RADIUS.items()},
        "space": {k: {"$type": "dimension", "$value": v} for k, v in SPACE.items()},
    }
    (OUT / "tokens.json").write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    check()
    general()
    shadcn()
    as_json()
