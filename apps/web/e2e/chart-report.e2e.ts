/**
 * Charts inside an isolated report, as `packages/charts/README.md` says to embed them: a frame
 * of its own, without the app's styles, origin or network.
 */
import { expect } from "@playwright/test"

import { CHART_SCRIPT } from "@ktrader/charts/embed/script"
import { chartHtml } from "@ktrader/charts/html"
import { SAMPLES } from "@ktrader/charts/samples"
import { CHART_CSS } from "@ktrader/charts/style"

import { test } from "./support"

const NO_NETWORK =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:"
const HEATMAP = SAMPLES.heatmap?.title ?? "No heatmap among the samples"
const attribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;")

/** A page with nothing but the frame. `script`: with the one that makes charts usable. */
const pageOf = (script: string) => {
  const report = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${NO_NETWORK}"><title>Report</title><style>${CHART_CSS}</style></head><body>${Object.values(
    SAMPLES
  )
    .map((chart) => chartHtml(chart, { mode: "both" }))
    .join("")}<script>${script}</script></body></html>`
  return `<!doctype html><title>Around the report</title><iframe title="Report" sandbox="allow-scripts" style="width:100%;height:700px;border:0" srcdoc="${attribute(report)}"></iframe>`
}

test("a report without a network has every chart, to use and to print", async ({
  page,
}) => {
  const asked: string[] = []
  const errors: string[] = []
  page.on("request", (request) => asked.push(request.url()))
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  await page.setContent(pageOf(CHART_SCRIPT))
  const report = page.frameLocator("iframe")
  const heatmap = report.getByRole("figure", { name: HEATMAP })
  const plot = heatmap.getByRole("slider")
  await plot.focus()
  await page.keyboard.press("ArrowRight")
  await expect(heatmap.locator(".kc-tip")).toBeVisible()
  await expect(report.locator("figure")).toHaveCount(
    Object.keys(SAMPLES).length
  )

  await expect(heatmap.locator(".kc-paper")).toBeHidden()
  await page.emulateMedia({ media: "print" })
  await expect(heatmap.locator(".kc-paper")).toBeVisible()
  await expect(plot).toBeHidden()

  expect(errors).toEqual([])
  expect(asked.filter((url) => url.startsWith("http"))).toEqual([])
})

test("a report whose script does not run still shows its charts", async ({
  page,
}) => {
  await page.setContent(pageOf(""))
  const heatmap = page
    .frameLocator("iframe")
    .getByRole("figure", { name: HEATMAP })
  await expect(heatmap.locator(".kc-screen svg").last()).toBeVisible()
  await heatmap.getByText("Show as a table").click()
  await expect(heatmap.getByRole("table").first()).toBeVisible()
})
