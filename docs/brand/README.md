# ktrader brand

**The price is wrong.** Signals and bots for Kalshi.

Start with [guide.pdf](guide.pdf), or open [guide.html](guide.html) in a
browser. The voice guide is in [voice.md](voice.md).

## Files

| Path          | Contents                                                                           |
| ------------- | ---------------------------------------------------------------------------------- |
| `logo/`       | The full name and the k, as SVG and PNG, for dark and light backgrounds            |
| `icons/`      | 17 interface icons, as SVG and PNG                                                 |
| `spinner/`    | Animated SVGs for dark and light, a small one for buttons, and a GIF               |
| `pwa/`        | Favicons, app icons, start screens, web manifest, offline page and head tags       |
| `tokens/`     | `shadcn.css` for shadcn/ui, `ktrader.css` for any other project, and `tokens.json` |
| `wallpapers/` | Three designs for phones and desktops                                              |
| `social/`     | X, LinkedIn, TikTok and YouTube images, a link preview, posts and profile photos   |
| `templates/`  | PowerPoint and Word                                                                |
| `artifact/`   | Styles, a starting page and a reskin script for Claude artifacts                   |
| `readme/`     | The banner, system map and example in the repository's README, dark and light      |
| `source/`     | The scripts that make these files                                                  |

## Four rules

1. Mint means money. Use it for gains, the edge and the buy button. Don't use it
   for links, borders or decoration.
2. Never show up or down with color alone. Add a sign, an arrow or a word.
3. Never promise a profit. Show losses the same way as wins.
4. Never suggest that ktrader is part of Kalshi.

## Color tokens

The app already uses these colors. They live in
`packages/ui/src/styles/globals.css`, with the same names as in
`tokens/shadcn.css`. If you change a color here, change it there too.

In any other project, import `tokens/ktrader.css`. It's dark by default. Add
`data-theme="light"` to `<html>` for light.

## App files

The app already uses the files in `pwa/`. The copies are in `apps/web/public` and
`apps/web/app`, so replace those too when you change an icon. For another site,
copy `pwa/` to its public folder and add the tags in `pwa/head.html` to the page
head. The manifest has no screenshots, because real
ones would show Kalshi's data.

The app for iPhone and Mac in `apps/widget` has its icon, logo and start screen from
`source/apple.py`.

## Templates

- `ktrader-dark.potx` and `ktrader-light.potx` have 20 layouts each. Open one to
  start a new deck. The `.pptx` copies hold the same slides.
- `ktrader-document.dotx` starts a new Word document. Type the title once, and
  the page headers follow.

Both use Arial, because almost every computer has it.

## Changes

Colors, the logo shape and the slogan live in `source/brand.py`. Change them
there, then run:

```bash
cd docs/brand/source
python3 tokens.py && python3 icons.py && python3 images.py
python3 powerpoint.py && python3 word.py && python3 guide.py
python3 readme.py && python3 apple.py
cd ../../.. && pnpm format
```

You need Python 3.12 or later, `rsvg-convert`, `ffmpeg` and Google Chrome. The
scripts don't update `templates/preview/` or `guide.pdf`. For the PDF, open
`guide.html` and choose Print PDF.

## Fonts

Mona Sans and JetBrains Mono are free under the SIL Open Font License. Load them
from Google Fonts. The word "trader" in the logo is drawn as shapes, so the logo
needs no font.
