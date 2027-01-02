# packages/charts

Draws every chart that the agent asks for: in the chat, in a report that reaches no network, and
on paper. It asks the network for nothing.

**It uses no chart library, on purpose.** Lightweight Charts, which still draws the live price
(`apps/web/lib/price-chart.ts`), has lines, candles and columns over time alone, paints on a canvas that
neither prints sharply nor can be read by a screen reader, and has no dashes and hatching for paper. ECharts, Plotly and
Chart.js have the other kinds. Each report would have to carry one of them whole,
with the table, the paper version and the words of a reading still to be written. What is here is about 23 KB compressed.

`Chart` in `packages/capabilities/src/chart.ts` is what is drawn: the numbers, and no look. The server fills
it in (`apps/web/server/capabilities/charts.ts` over time, `figures.ts` for the rest), and a conversation or
a report saves it. It gets new fields only as optional ones, because old conversations hold older charts.

## Use it

| Where                                  | How                                                                                                                                                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A page of the app                      | `<KtraderChart chart={chart} />` from `@ktrader/charts/react`. `mode="print"` draws the version for paper                                                                                                                     |
| An isolated HTML report                | Put `<style>${CHART_CSS}</style>` (`style.ts`) in the head, `chartHtml(chart, { mode: "both" })` (`html.ts`) where each chart belongs, and `<script>${CHART_SCRIPT}</script>` (`embed/script.ts`) once at the end of the body |
| A page that is only printed, or a mail | `chartHtml(chart, { mode: "print" })` with `CHART_CSS`, and no script                                                                                                                                                         |

- **Without the script a chart is still there**, with its words and its table. The script makes it one that can be used.
- **A chart for the screen prints as the version for paper** by itself: white, thin dark lines, dashes, marks and hatching.
- **Colours follow `color-scheme`** of the element around it. A white bubble or page says `color-scheme: light`.
- **A sandboxed frame** needs `allow-scripts` for the script and `allow-downloads` for the PNG and CSV buttons. `apps/web/e2e/chart-report.e2e.ts` shows a whole report.
- **Words of a chart are escaped.** `chartHtml` takes names from anywhere.

## Change it

- **`SAMPLES` in `samples.ts` has one of each kind**, with made-up numbers. A new kind gets one: the tests, the
  gallery at `/kit/charts` and the pictures go through them.
- **After any change run `pnpm --filter @ktrader/charts embed`.** It writes `embed/script.ts` again, and a test fails without it.
- **Look at it:** `pnpm --filter @ktrader/charts shoot <folder> [sample]` takes a picture of each sample on a desktop, light and
  dark, on a phone and on paper. `docs/charts/` shows them.
- A drawing is a list of marks (`scene.ts`) that `layoutChart` (`layout.ts`) makes from a chart and a width, without a
  page. `mount.ts` joins it to the pointer, the keys and the buttons. What is read under the pointer, in the table, in the CSV
  file and by a screen reader comes from the same words (`reading.ts`, `table.ts`, `words.ts`).
- Lines with more points than pixels are thinned for the drawing alone (`marks-time.ts`), and every high and low stays.
- The colours are those of `packages/ui/src/styles/globals.css`, written out in `palette.ts` because a report has no style of
  the app. A test compares the two.
