"use client"

/**
 * The one component for a chart of ktrader. `mode="screen"` can be used: pointer, keys, zoom,
 * files. `mode="print"` is the version for paper, on a page that is made to be printed. A
 * chart for the screen turns into that version by itself when its page is printed.
 */
import type { Chart } from "@ktrader/capabilities/chart"
import * as React from "react"

import { chartHtml, tablesHtml } from "./html"
import { mountChart } from "./mount"
import { CHART_CSS } from "./style"

export function KtraderChart({
  chart,
  mode = "screen",
  className,
}: {
  chart: Chart
  mode?: "screen" | "print"
  className?: string
}) {
  const element = React.useRef<HTMLDivElement>(null)
  // The first picture of a server, which no colour of a theme is known to yet.
  const html = React.useMemo(() => {
    try {
      return { __html: chartHtml(chart, { mode, data: false }) }
    } catch {
      return { __html: brokenHtml(chart) }
    }
  }, [chart, mode])

  React.useEffect(() => {
    if (!element.current || mode === "print") return undefined
    try {
      return mountChart(element.current, chart)
    } catch {
      element.current.innerHTML = brokenHtml(chart)
      return undefined
    }
  }, [chart, mode])

  return (
    <>
      <style href="ktrader-charts" precedence="default">
        {CHART_CSS}
      </style>
      <div ref={element} className={className} dangerouslySetInnerHTML={html} />
    </>
  )
}

/** A conversation can hold a chart from long ago, or one that was cut off. */
function brokenHtml(chart: Chart): string {
  let table = ""
  try {
    table = tablesHtml(chart)
  } catch {
    // Its numbers cannot be read either.
  }
  return `<figure class="kc"><div class="kc-empty">This chart could not be drawn. Ask for it again.</div>${table}</figure>`
}
