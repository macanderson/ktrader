# @ktrader/reports

ktrader's one template for a report. Whatever shows, prints or saves one uses it: the library, the statement of the
account (`apps/web/app/reports/report.ts`), and what comes next. Do not add a second layout or a second writer of PDFs.

In goes an `Artifact` (`@ktrader/capabilities/artifact`): blocks with every value as words, so nothing is read or
counted here. Charts are the whole `Chart` of `@ktrader/charts`.

| You want                          | Call                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| The report on a screen            | `screenHtml(report, "light" \| "dark")` of `screen.ts`                                                     |
| Its pages on paper                | `paperOf(report, { paper, turn, cover })` of `paper/document.ts`. `ownPages` is without cover and contents |
| The PDF of these pages            | `await pdfOf(paper)` of `paper/pdf.ts`                                                                     |
| A picture of them before printing | `previewHtml(paper)` of `paper/preview.ts`                                                                 |
| The frame around either HTML      | `<iframe srcDoc={html} sandbox={SANDBOX}>` with `sandbox.ts`, never `src` and never `allow-same-origin`    |

## Rules

- **One layout.** `paperOf` places every mark, and the PDF and the preview draw those marks. So they cannot differ, and
  no browser decides where a page ends.
- **Isolation.** `frame.ts`: an origin of its own, a policy that loads nothing, and one script that only its hash lets run.
  There is no block for HTML. All text is escaped.
- **Paper.** White, dark text, thin rules, no filled box. `PAPER` of `brand.ts` has the colours.
- **Pages.** The head of a table comes again on each page. A row, a chart and a note never split. A heading stays with
  what follows (`paginate.ts`). A cover has no footer, every other page has one.
- **The cover.** `cover: null` leaves it to what the report says, and then to its length: from `COVER_FROM_PAGES` pages on.
- **The fonts** are in `src/fonts/`, as bytes in a module, so that a server and a frame without a network have them.

## Look at it

`pnpm --filter @ktrader/reports samples <folder>` writes the PDFs and the HTML of three made-up reports: one page, five
pages, and a wide table. Look at every page after a change, for example with `pdftoppm -r 60 -png`.
