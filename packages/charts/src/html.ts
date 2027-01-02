/**
 * A chart as HTML. `chartHtml` is the whole of it for a report that the server writes: the
 * screen's drawing, that of paper, or both, of which the browser shows the one it needs. It
 * asks the network for nothing. With `chartScript` from `embed/` on the page it can be used
 * like in the app, and without it, it is still a drawing with its table.
 */
import type { Chart } from "@ktrader/capabilities/chart"

import { layoutChart } from "./layout"
import { hintsOf, legendOf, swatch } from "./legend"
import { type Ink, PALETTES } from "./palette"
import { escaped, toSvg } from "./scene"
import { isEmptyChart } from "./series"
import { MOST_ROWS, readable, type Table, tablesOf } from "./table"
import { EMPTY_WORDS, GIVEN_WORDS, momentWords, MONEY_WORDS } from "./words"

/** Of a page that is not measured: about the width of a report. */
export const PAGE_WIDTH = 680

export const inkStyle = (ink: Ink): string => {
  const { strong, text, grid, axis, surface } = PALETTES[ink]
  const ring = ink === "dark" ? "#8ccbff" : "#1c74bd"
  return `--kc-strong:${strong};--kc-text:${text};--kc-line:${grid};--kc-axis:${axis};--kc-surface:${surface};--kc-ring:${ring}`
}

const chips = ({ money = [], given }: Chart): string => {
  const words = [
    ...money.map((one) => MONEY_WORDS[one]),
    ...(given ? ["Worked out by the agent"] : []),
  ]
  return words.length === 0
    ? ""
    : `<span class="kc-chips">${words.map((one) => `<span class="kc-chip">${one}</span>`).join("")}</span>`
}

/** Title, note and whose money it is. */
export const wordsHtml = (chart: Chart): string =>
  `<div class="kc-words"><span class="kc-title">${escaped(chart.title)}</span>${chart.note === null ? "" : `<span class="kc-note">${escaped(chart.note)}</span>`}${chips(chart)}</div>`

/** `isPressable`: with a button for each series that hides and shows it. */
export function legendHtml(
  chart: Chart,
  ink: Ink,
  isPressable: boolean
): string {
  const items = legendOf(chart, ink).map((item) => {
    const inner = `${toSvg(swatch(item, ink))}<span>${escaped(item.label)}</span>`
    return `<li>${
      isPressable
        ? `<button type="button" aria-pressed="true" data-key="${item.key}" title="Hide or show">${inner}</button>`
        : `<span class="kc-item">${inner}</span>`
    }</li>`
  })
  return items.length === 0
    ? ""
    : `<ul class="kc-legend" aria-label="Series">${items.join("")}</ul>`
}

/** Where the numbers come from, what the marks mean and when they were read. */
export const footHtml = (chart: Chart, ink: Ink): string =>
  `<p class="kc-foot">${escaped(
    [
      ...hintsOf(chart, ink),
      ...(chart.given ? [GIVEN_WORDS] : []),
      ...chart.sources,
      `Read ${momentWords(chart.ts)}, New York time.`,
    ].join(" ")
  )}</p>`

const tableHtml = (table: Table): string => {
  const { head, rows, left } = readable(table)
  const more =
    left > 0 ? `, every ${Math.ceil(table.rows.length / MOST_ROWS)}th row` : ""
  return `<table><caption>${escaped(table.caption)}${more}</caption><thead><tr>${head.map((word) => `<th scope="col">${escaped(word)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((word, at) => (at === 0 ? `<th scope="row">${escaped(word)}</th>` : `<td>${escaped(word)}</td>`)).join("")}</tr>`).join("")}</tbody></table>`
}
export const tablesHtml = (chart: Chart): string =>
  `<details class="kc-table"><summary>Show as a table</summary><div class="kc-scroll" tabindex="0" role="region" aria-label="${escaped(chart.title)}, as a table">${tablesOf(chart).map(tableHtml).join("")}</div></details>`

const emptyHtml = `<div class="kc-empty">${EMPTY_WORDS}</div>`

export const drawing = (chart: Chart, ink: Ink, width: number): string =>
  isEmptyChart(chart)
    ? emptyHtml
    : toSvg(layoutChart(chart, { width, ink }).scene, chart.title)

/** What goes on paper: no buttons and no table, white, with thin dark lines. */
export const paperHtml = (chart: Chart): string =>
  `${wordsHtml(chart)}${legendHtml(chart, "print", false)}${drawing(chart, "print", PAGE_WIDTH)}${footHtml(chart, "print")}`

const screenHtml = (chart: Chart, ink: Ink, width: number): string =>
  `<div class="kc-screen">${wordsHtml(chart)}${legendHtml(chart, ink, false)}<div class="kc-plot" data-still>${drawing(chart, ink, width)}</div>${footHtml(chart, ink)}${tablesHtml(chart)}</div>`

export interface ChartHtmlOptions {
  /**
   * `screen`: for reading on a display. `print`: only the version for paper, also on a
   * display. `both`: the one for a display, and that for paper when the page is printed.
   */
  mode?: "screen" | "print" | "both"
  ink?: "light" | "dark"
  width?: number
  /** With its numbers, from which `chartScript` makes it one that can be used. */
  data?: boolean
}

/** JSON inside a script element: nothing in a name can end it. */
const json = (chart: Chart): string =>
  JSON.stringify(chart).replaceAll("<", "\\u003c")

export function chartHtml(
  chart: Chart,
  {
    mode = "both",
    ink = "light",
    width = PAGE_WIDTH,
    data = true,
  }: ChartHtmlOptions = {}
): string {
  const isPrint = mode === "print"
  return `<figure class="kc" aria-label="${escaped(chart.title)}" data-ktrader-chart data-mode="${isPrint ? "print" : "screen"}" style="${inkStyle(isPrint ? "print" : ink)}">${isPrint ? "" : screenHtml(chart, ink, width)}${mode === "screen" ? "" : `<div class="kc-paper" style="${inkStyle("print")}">${paperHtml(chart)}</div>`}${data && !isPrint ? `<script type="application/json">${json(chart)}</script>` : ""}</figure>`
}
