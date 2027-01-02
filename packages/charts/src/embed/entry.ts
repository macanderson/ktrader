/** What runs in an isolated report: it finds every chart of the page and makes it one that can be used. */
import type { Chart } from "@ktrader/capabilities/chart"

import { mountChart } from "../mount"

function start(): void {
  for (const figure of document.querySelectorAll<HTMLElement>(
    "figure[data-ktrader-chart]"
  )) {
    const data = figure.querySelector("script[type='application/json']")
    if (!data?.textContent || figure.dataset.mode === "print") continue
    const place = document.createElement("div")
    try {
      const chart = JSON.parse(data.textContent) as Chart
      figure.before(place)
      mountChart(place, chart)
      figure.remove()
    } catch {
      // The drawing that the server wrote stays, with its table.
      place.remove()
    }
  }
}

if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", start)
else start()
