/** A report as it looks on a screen: one page for a sandboxed frame (`frame.ts`), light or dark. */
import {
  type Artifact,
  type ArtifactBlock,
} from "@ktrader/capabilities/artifact"
import { ARTIFACT_KIND_WORDS } from "@ktrader/capabilities/artifact-kind"
import { CHART_SCRIPT } from "@ktrader/charts/embed/script"
import { chartHtml, inkStyle } from "@ktrader/charts/html"
import { escaped } from "@ktrader/charts/scene"
import { CHART_CSS } from "@ktrader/charts/style"

import { logomark, MARK_HEIGHT, MARK_WIDTH } from "./brand"
import { frameHtml } from "./frame"
import { partsOf, type Run } from "./text"
import { aboutWords, leftWords, originWords } from "./words"

const PAGES = { light: "#ffffff", dark: "#05080b" } as const
const MINT = { light: "#008f6e", dark: "#3dffc9" } as const

const CSS = `
body{background:var(--page);color:var(--kc-strong);font-size:15px;line-height:1.6}
*{box-sizing:border-box}
article{max-width:860px;margin:0 auto;padding:24px 20px 56px;display:grid;gap:18px;min-width:0}
article>*{min-width:0}
header{border-bottom:1px solid var(--kc-line);padding-bottom:16px;display:grid;gap:6px}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;color:var(--kc-strong)}
.brand span{margin-left:auto;font-weight:400;font-size:13px;color:var(--kc-text)}
h1{font-size:27px;line-height:1.25;margin:10px 0 0;text-wrap:balance}
h2{font-size:20px;line-height:1.3;margin:14px 0 -6px}
h3{font-size:16px;line-height:1.35;margin:4px 0 -8px}
h1,h2,h3,p,li,td,th{overflow-wrap:anywhere}
p,ul{margin:0}
.text{display:grid;gap:10px;max-width:72ch}
ul{padding-left:20px;display:grid;gap:4px}
.soft{color:var(--kc-text);font-size:13px}
.note{border-left:3px solid var(--kc-axis);padding:2px 0 2px 14px;display:grid;gap:8px;max-width:72ch}
.note[data-tone=caution]{border-color:var(--kc-strong)}
section{display:grid;gap:8px;min-width:0}
.title{font-weight:600}
dl{margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr));gap:10px}
dl div{border:1px solid var(--kc-line);border-radius:10px;padding:10px 12px;background:var(--kc-surface);display:flex;flex-direction:column;justify-content:space-between;gap:2px}
dt{font-size:13px;color:var(--kc-text)}
dd{margin:0;font-size:21px;font-weight:600;line-height:1.3;overflow-wrap:anywhere}
.scroll{overflow:auto;max-height:70vh;border:1px solid var(--kc-line);border-radius:10px;background:var(--kc-surface)}
.scroll:focus-visible{outline:2px solid var(--kc-ring);outline-offset:1px}
table{border-collapse:collapse;width:100%;font-size:13px;line-height:1.45}
.data th,.data td{padding:7px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--kc-line)}
.data tr:last-child td{border-bottom:0}
.data thead th{position:sticky;top:0;background:var(--kc-surface);color:var(--kc-text);font-weight:600;vertical-align:bottom;box-shadow:0 1px 0 var(--kc-line)}
.data td{min-width:64px}
.data .number{text-align:right;white-space:nowrap}
@media(max-width:520px){article{padding:16px 14px 40px}h1{font-size:23px}}
`

const runsHtml = (runs: readonly Run[]): string =>
  runs
    .map(({ text, strong }) =>
      strong ? `<strong>${escaped(text)}</strong>` : escaped(text)
    )
    .join("")

function textHtml(text: string): string {
  let html = ""
  let isList = false
  for (const { kind, runs } of partsOf(text)) {
    if ((kind === "entry") !== isList) {
      html += isList ? "</ul>" : "<ul>"
      isList = !isList
    }
    html += isList ? `<li>${runsHtml(runs)}</li>` : `<p>${runsHtml(runs)}</p>`
  }
  return isList ? `${html}</ul>` : html
}

const titleHtml = (title: string | null): string =>
  title === null ? "" : `<p class="title">${escaped(title)}</p>`
const softHtml = (text: string): string =>
  `<p class="soft">${escaped(text)}</p>`

function tableHtml({
  title,
  columns,
  rows,
  left,
  origin,
}: Extract<ArtifactBlock, { type: "table" }>): string {
  const look = (at: number) => (columns[at]?.isNumber ? ` class="number"` : "")
  return `<section>${titleHtml(title)}<div class="scroll" tabindex="0" role="region" aria-label="${escaped(title ?? "Table")}"><table class="data"><thead><tr>${columns
    .map(({ label }, at) => `<th scope="col"${look(at)}>${escaped(label)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .map(
      (row) =>
        `<tr>${columns.map((_, at) => `<td${look(at)}>${escaped(row[at] ?? "")}</td>`).join("")}</tr>`
    )
    .join(
      ""
    )}</tbody></table></div>${rows.length === 0 ? softHtml("There is nothing in this table.") : ""}${softHtml(
    `${left > 0 ? `${leftWords(left)} ` : ""}${originWords(origin)}`
  )}</section>`
}

function blockHtml(block: ArtifactBlock, ink: "light" | "dark"): string {
  switch (block.type) {
    case "heading":
      return block.level === 1
        ? `<h2>${escaped(block.text)}</h2>`
        : `<h3>${escaped(block.text)}</h3>`
    case "text":
      return `<div class="text">${textHtml(block.text)}</div>`
    case "note":
      return `<aside class="note" data-tone="${block.tone}">${textHtml(`**${block.tone === "caution" ? "Caution." : "Note."}** ${block.text}`)}</aside>`
    case "figures":
      return `<section>${titleHtml(block.title)}<dl>${block.items
        .map(
          ({ label, value }) =>
            `<div><dt>${escaped(label)}</dt><dd>${escaped(value)}</dd></div>`
        )
        .join("")}</dl>${softHtml(originWords(block.origin))}</section>`
    case "table":
      return tableHtml(block)
    case "chart":
      return chartHtml(block.chart, { mode: "screen", ink })
  }
}

const mark = (ink: "light" | "dark"): string =>
  `<svg viewBox="0 0 ${MARK_WIDTH} ${MARK_HEIGHT}" height="18" aria-hidden="true">${logomark(
    0,
    0,
    MARK_HEIGHT
  )
    .map(
      ({ d, isMint }) =>
        `<path d="${d}" fill="${isMint ? MINT[ink] : "currentColor"}"/>`
    )
    .join("")}</svg>`

export const screenHtml = (
  report: Artifact,
  ink: "light" | "dark" = "light"
): string =>
  frameHtml({
    title: report.title,
    css: `:root{color-scheme:${ink};--page:${PAGES[ink]};${inkStyle(ink)}}${CHART_CSS}${CSS}`,
    body: `<article><header><div class="brand">${mark(ink)}ktrader<span>${ARTIFACT_KIND_WORDS[report.kind]}</span></div><h1>${escaped(report.title)}</h1>${softHtml(aboutWords(report))}${report.mark === undefined ? "" : `<p class="title">${escaped(report.mark)}</p>`}</header>${report.blocks.map((block) => blockHtml(block, ink)).join("")}</article>`,
    script: report.blocks.some(({ type }) => type === "chart")
      ? CHART_SCRIPT
      : "",
  })
