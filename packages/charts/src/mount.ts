/**
 * Makes a chart that can be used inside an element: reading with the pointer, a finger or the
 * arrow keys, zoom and pan, hiding series, full screen, and its picture and numbers as files.
 * The app's component and the script in a report both call it, so a chart is the same in both.
 */
import type { Chart } from "@ktrader/capabilities/chart"

import { type Controls, watchGestures } from "./gestures"
import {
  footHtml,
  inkStyle,
  legendHtml,
  paperHtml,
  tablesHtml,
  wordsHtml,
} from "./html"
import { type Layout, layoutChart, type View } from "./layout"
import { overlayHtml, tipHtml } from "./overlay"
import type { Ink } from "./palette"
import { pngOf } from "./picture"
import {
  nearestStop,
  type Reading,
  readStop,
  spoken,
  type Stop,
  stopsOf,
} from "./reading"
import { escaped, toSvg } from "./scene"
import { isEmptyChart } from "./series"
import { CHART_CSS } from "./style"
import { csvOf } from "./table"
import { toolsHtml } from "./tools"
import { EMPTY_WORDS } from "./words"
import { movedView, zoomedView } from "./zoom"

/** The colours of the page around it: what `color-scheme` says there, and else the system. */
function inkOf(element: Element): Exclude<Ink, "print"> {
  const scheme = getComputedStyle(element).colorScheme
  const [isLight, isDark] = ["light", "dark"].map((one) => scheme.includes(one))
  if (isDark && !isLight) return "dark"
  if (isLight && !isDark) return "light"
  // A page that says nothing is white, whatever the system is.
  return isDark && matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light"
}

function addStyle(): void {
  // The app's component brings the same words through React, which marks them so.
  if (
    document.querySelector(
      "style[data-ktrader-charts],style[data-href~=ktrader-charts]"
    )
  )
    return
  const style = document.createElement("style")
  style.dataset.ktraderCharts = ""
  style.textContent = CHART_CSS
  document.head.append(style)
}

const fileName = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "chart"

function save(blob: Blob, name: string): void {
  const link = document.createElement("a")
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
}

/** Draws `chart` into `element` and answers how to take it away again. */
export function mountChart(element: HTMLElement, chart: Chart): () => void {
  addStyle()
  const isEmpty = isEmptyChart(chart)
  const ended = new AbortController()
  const { signal } = ended
  const hidden = new Set<string>()
  let ink = inkOf(element)
  let view: View | null = null
  let layout: Layout | null = null
  let stops: Stop[] = []
  let at = -1
  let width = 0
  let frame = 0
  let dialog: HTMLDialogElement | null = null

  const figure = document.createElement("figure")
  figure.className = "kc"
  figure.dataset.mode = "screen"
  figure.setAttribute("aria-label", chart.title)
  figure.innerHTML = `<div class="kc-screen"><div class="kc-head">${wordsHtml(chart)}${toolsHtml(isEmpty)}</div><div data-legend></div>${
    isEmpty
      ? `<div class="kc-empty">${EMPTY_WORDS}</div>`
      : `<div class="kc-plot" tabindex="0" role="slider" aria-label="${escaped(chart.title)}. Arrow keys read it, plus and minus zoom." aria-valuemin="1"></div>`
  }<div data-foot></div>${isEmpty ? "" : tablesHtml(chart)}<p class="kc-said" role="status"></p></div><div class="kc-paper" style="${inkStyle("print")}"></div>`
  const find = <Found extends HTMLElement>(selector: string): Found | null =>
    figure.querySelector<Found>(selector)
  const screen = find("[class=kc-screen]") ?? figure
  const plot = find(".kc-plot")
  const said = find(".kc-said")
  const tool = (name: string) =>
    find<HTMLButtonElement>(`[data-tool="${name}"]`)

  const dress = () => {
    figure.setAttribute("style", inkStyle(ink))
    const legend = find("[data-legend]")
    if (legend) legend.innerHTML = isEmpty ? "" : legendHtml(chart, ink, true)
    for (const button of figure.querySelectorAll<HTMLElement>("[data-key]"))
      button.setAttribute(
        "aria-pressed",
        String(!hidden.has(button.dataset.key ?? ""))
      )
    const foot = find("[data-foot]")
    if (foot) foot.innerHTML = footHtml(chart, ink)
  }

  /** What is being read, over the drawing. It alone changes while a pointer moves. */
  const point = () => {
    if (!plot || !layout) return
    const stop = stops[at]
    const reading: Reading | null = stop ? readStop(layout, stop) : null
    plot.querySelector(".kc-over")?.remove()
    plot.querySelector(".kc-tip")?.remove()
    plot.setAttribute("aria-valuenow", String(Math.max(1, at + 1)))
    plot.setAttribute(
      "aria-valuetext",
      reading ? spoken(reading) : "Nothing is being read"
    )
    if (!reading) return
    plot.insertAdjacentHTML("beforeend", overlayHtml(layout, reading, ink))
    plot.insertAdjacentHTML("beforeend", tipHtml(reading, ink))
    const tip = plot.querySelector<HTMLElement>(".kc-tip")
    if (!tip) return
    const [x, y] = reading.spot
    const wide = tip.offsetWidth
    const { band } = reading
    if (reading.isBelow && band) {
      const under = band.y + band.height + 6
      const isLow = under + tip.offsetHeight > layout.scene.height + 40
      const top = isLow ? band.y - tip.offsetHeight - 6 : under
      const centre = Math.min(x, width * 0.75) - wide / 2
      tip.style.transform = `translate(${Math.round(Math.min(Math.max(0, centre), Math.max(0, width - wide)))}px,${Math.round(top)}px)`
      return
    }
    // Beside the line and never under the finger: on the side with more room.
    const isLeft = x > width / 2
    const left = isLeft ? x - wide - 14 : x + 14
    const most = Math.max(0, layout.scene.height - tip.offsetHeight)
    tip.style.transform = `translate(${Math.round(Math.min(Math.max(0, left), Math.max(0, width - wide)))}px,${Math.round(Math.min(most, Math.max(0, y)))}px)`
  }

  const draw = () => {
    frame = 0
    if (!plot || width === 0) return
    // Full screen has its own height: what the words around the plot leave of it.
    const isFull = dialog !== null || document.fullscreenElement === screen
    const around = screen.scrollHeight - plot.offsetHeight
    layout = layoutChart(chart, {
      width,
      ink,
      hidden,
      view,
      ...(isFull && {
        height: Math.max(240, screen.clientHeight - around - 4),
      }),
    })
    stops = stopsOf(layout)
    at = Math.min(at, stops.length - 1)
    plot.innerHTML = toSvg(layout.scene)
    plot.toggleAttribute("data-zoomed", view !== null)
    plot.setAttribute("aria-valuemax", String(Math.max(1, stops.length)))
    for (const name of ["in", "out", "reset"]) {
      const button = tool(name)
      if (!button) continue
      button.hidden = !layout.canZoom
      button.disabled = name !== "in" && view === null
    }
    point()
  }
  /** At most once for each picture of the display, however fast a finger moves. */
  const later = () => {
    frame ||= requestAnimationFrame(draw)
  }
  const say = (words: string) => {
    if (said) said.textContent = words
  }

  const controls: Controls = {
    layout: () => layout,
    view: () => view,
    read: (spot) => {
      if (!layout) return
      const next = spot === null ? -1 : nearestStop(layout, stops, spot)
      if (next === at) return
      at = next
      point()
    },
    step: (by) => {
      const last = stops.length - 1
      if (last < 0) return
      const next = at < 0 ? (by < 0 ? last : 0) : at + by
      at = Math.min(last, Math.max(0, next))
      point()
    },
    look: (next) => {
      if (!layout?.canZoom) return
      view = next
      later()
    },
    zoom: (factor, share = 0.5) => {
      if (layout?.canZoom)
        controls.look(zoomedView(layout, view, factor, share))
    },
    pan: (from, by) => {
      if (layout?.canZoom) controls.look(movedView(layout, from, by))
    },
  }
  if (plot) watchGestures(plot, controls, signal)

  const leaveFull = () => {
    if (document.fullscreenElement === screen) void document.exitFullscreen()
    dialog?.close()
  }
  const openDialog = () => {
    // Above everything on the page, whatever moves or cuts the chat around it.
    dialog = document.createElement("dialog")
    dialog.className = "kc-full"
    dialog.setAttribute("aria-label", chart.title)
    element.append(dialog)
    dialog.append(figure)
    dialog.addEventListener("close", () => {
      dialog?.remove()
      dialog = null
      // Closed because the chart is being taken away.
      if (signal.aborted) return
      element.append(figure)
      tool("full")?.focus()
      resized()
    })
    dialog.showModal()
    resized()
  }
  const toggleFull = async () => {
    if (dialog !== null || document.fullscreenElement === screen)
      return leaveFull()
    // A dialog in a frame is only as large as the frame. The browser can go beyond it, where the page lets it.
    if (window.parent !== window && document.fullscreenEnabled)
      try {
        await screen.requestFullscreen()
        return
      } catch {
        // Not allowed here.
      }
    openDialog()
  }

  const keep = async (kind: "png" | "csv") => {
    try {
      const blob =
        kind === "csv"
          ? // The mark in front makes a spreadsheet read it as Unicode.
            new Blob([`\uFEFF${csvOf(chart)}`], { type: "text/csv" })
          : await pngOf(
              chart,
              { width: Math.max(760, width), ink, hidden, view },
              getComputedStyle(figure).fontFamily
            )
      save(blob, `${fileName(chart.title)}.${kind}`)
      say(kind === "csv" ? "The numbers are saved." : "The picture is saved.")
    } catch {
      say("The file could not be made. Try again.")
    }
  }

  figure.addEventListener(
    "click",
    (event) => {
      const button =
        event.target instanceof Element ? event.target.closest("button") : null
      if (!button) return
      const { key, tool: name } = button.dataset
      if (key !== undefined) {
        if (!hidden.delete(key)) hidden.add(key)
        button.setAttribute("aria-pressed", String(!hidden.has(key)))
        later()
      } else if (name === "in") controls.zoom(2)
      else if (name === "out") controls.zoom(0.5)
      else if (name === "reset") controls.look(null)
      else if (name === "full") void toggleFull()
      else if (name === "png" || name === "csv") void keep(name)
    },
    { signal }
  )

  const resized = () => {
    const next = plot?.clientWidth ?? 0
    if (next === 0) return
    width = next
    later()
  }
  const redress = () => {
    const next = inkOf(element)
    if (next === ink) return
    ink = next
    dress()
    later()
  }
  const toPaper = () => {
    const paper = find(".kc-paper")
    if (paper && paper.childElementCount === 0)
      paper.innerHTML = paperHtml(chart)
  }

  dress()
  element.replaceChildren(figure)
  width = plot?.clientWidth ?? 0
  draw()
  const sizes = new ResizeObserver(resized)
  if (plot) sizes.observe(plot)
  sizes.observe(screen)
  const themes = new MutationObserver(redress)
  themes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"],
  })
  matchMedia("(prefers-color-scheme: dark)").addEventListener(
    "change",
    redress,
    { signal }
  )
  document.addEventListener("fullscreenchange", resized, { signal })
  // Two drawings of each chart would be a waste while nobody prints.
  window.addEventListener("beforeprint", toPaper, { signal })
  matchMedia("print").addEventListener("change", toPaper, { signal })
  if (matchMedia("print").matches) toPaper()

  return () => {
    ended.abort()
    sizes.disconnect()
    themes.disconnect()
    cancelAnimationFrame(frame)
    dialog?.close()
    element.replaceChildren()
  }
}
