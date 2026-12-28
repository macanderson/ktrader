# ktrader artifacts

Use this folder for any Claude artifact about ktrader. Pages about Oxagen or
Stella keep Oxagen branding.

| File                 | Contents                                               |
| -------------------- | ------------------------------------------------------ |
| `template.html`      | A page to start from, with the bar, sections and table |
| `ktrader.css`        | The styles for that page, dark and light               |
| `reskin.py`          | Gives an older page the ktrader look                   |
| `skin-work-plan.css` | Styles that `reskin.py` adds to work plans and reports |
| `skin-plain.css`     | Styles that `reskin.py` adds to plain pages            |

## New page

1. Copy `template.html` and `ktrader.css` to a new folder.
2. Change the title, the search line and the sections.
3. Upload both files as one artifact. `template.html` becomes `index.html`.

Keep the bar as it is. It holds the logo, the light and dark button, and Print
PDF.

## Older page

```bash
python3 reskin.py old.html new.html
```

The script changes only the look: colors, fonts, logo, bar and footer. The words,
prompts and saved answers stay the same. It stops if it doesn't know the page.

Read any mention of Oxagen that is left. Keep it if it's a fact, such as the name
of an account.

## Rules

1. Mint means money: a gain, the edge or a buy button. The logo and one large
   k are the only exceptions. Show the whole k, clear of the bar above it.
2. The main button is ice on black in dark mode, and black on ice in light mode.
3. Show up and down with a sign, an arrow or a word, never with color alone.
4. Show losses at the same size as wins, and never promise a profit.
5. Never suggest that ktrader is part of Kalshi.
6. Don't put live Kalshi data on a page that other people can open.
