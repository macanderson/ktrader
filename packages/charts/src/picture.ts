/** A chart as a picture to keep: its title, legend, drawing and sources on one canvas. */
import type { Chart } from "@ktrader/capabilities/chart"

import { type Layout, layoutChart, type LayoutOptions } from "./layout"
import { hintsOf, legendOf, swatch } from "./legend"
import { PALETTES } from "./palette"
import { type Mark, type Scene, widthOf } from "./scene"
import { GIVEN_WORDS, momentWords, MONEY_WORDS } from "./words"

const text = (
  words: string,
  x: number,
  y: number,
  size: number,
  color: string,
  strong = false
): Mark => ({
  kind: "text",
  text: words,
  x,
  y,
  size,
  color,
  anchor: "start",
  strong,
})

/** Words on as many lines as they need. */
export function lines(words: string, size: number, width: number): string[] {
  const all: string[] = []
  for (const word of words.split(" ")) {
    const longer = all.length > 0 ? `${all.at(-1) ?? ""} ${word}` : word
    if (all.length > 0 && widthOf(longer, size) <= width)
      all[all.length - 1] = longer
    else all.push(word)
  }
  return all
}

const moved = (marks: readonly Mark[], x: number, y: number): Mark => ({
  kind: "group",
  by: [x, y],
  marks: [...marks],
})

const PAD = 20

/** The whole picture as marks, so that a test can read it without a canvas. */
export function pictureOf(chart: Chart, options: LayoutOptions): Scene {
  const { ink, hidden } = options
  const width = Math.max(560, options.width)
  const palette = PALETTES[ink]
  const layout: Layout = layoutChart(chart, { ...options, width })
  const marks: Mark[] = []
  let y = PAD
  const words = (
    all: string,
    size: number,
    color: string,
    strong = false
  ): void => {
    for (const line of lines(all, size, width)) {
      y += size * 1.35
      marks.push(text(line, PAD, y, size, color, strong))
    }
  }
  words(chart.title, 16, palette.strong, true)
  if (chart.note !== null) words(chart.note, 13, palette.text)
  const money = chart.money?.map((one) => MONEY_WORDS[one]) ?? []
  if (money.length > 0) words(money.join(" and "), 12, palette.strong, true)
  const items = legendOf(chart, ink).filter(({ key }) => !hidden?.has(key))
  if (items.length > 0) {
    y += 20
    let x = PAD
    for (const item of items) {
      const wide = 26 + widthOf(item.label, 12) + 14
      if (x > PAD && x + wide > PAD + width) {
        x = PAD
        y += 20
      }
      marks.push(
        moved(swatch(item, ink).marks, x, y - 10),
        text(item.label, x + 26, y, 12, palette.strong)
      )
      x += wide
    }
  }
  y += 10
  marks.push(moved(layout.scene.marks, PAD, y))
  y += layout.scene.height + 2
  words(
    [
      ...hintsOf(chart, ink),
      ...(chart.given ? [GIVEN_WORDS] : []),
      ...chart.sources,
      `Read ${momentWords(chart.ts)}, New York time. ktrader`,
    ].join(" "),
    11,
    palette.text
  )
  return { width: width + PAD * 2, height: y + PAD, marks }
}

function paint(
  context: CanvasRenderingContext2D,
  mark: Mark,
  family: string
): void {
  switch (mark.kind) {
    case "clip":
    case "group": {
      context.save()
      if (mark.kind === "group") context.translate(...mark.by)
      else {
        context.beginPath()
        context.rect(mark.x, mark.y, mark.width, mark.height)
        context.clip()
      }
      for (const inner of mark.marks) paint(context, inner, family)
      context.restore()
      return
    }
    case "path": {
      const path = new Path2D(mark.d)
      if (mark.fill) {
        context.fillStyle = mark.fill
        context.fill(path)
      }
      if (!mark.stroke) return
      context.strokeStyle = mark.stroke
      context.lineWidth = mark.width ?? 1
      context.lineCap = mark.round ? "round" : "butt"
      context.lineJoin = mark.round ? "round" : "miter"
      context.setLineDash([...(mark.dash ?? [])])
      context.stroke(path)
      return
    }
    case "text": {
      context.font = `${mark.strong ? 600 : 400} ${mark.size}px ${family}`
      context.textAlign = mark.anchor === "middle" ? "center" : mark.anchor
      if (mark.halo) {
        context.setLineDash([])
        context.lineJoin = "round"
        context.lineWidth = 3
        context.strokeStyle = mark.halo
        context.strokeText(mark.text, mark.x, mark.y)
      }
      context.fillStyle = mark.color
      context.fillText(mark.text, mark.x, mark.y)
    }
  }
}

/** Twice as many pixels as it is wide, so that it is sharp when somebody makes it larger. */
export async function pngOf(
  chart: Chart,
  options: LayoutOptions,
  family: string
): Promise<Blob> {
  const scene = pictureOf(chart, options)
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(scene.width * 2)
  canvas.height = Math.round(scene.height * 2)
  const context = canvas.getContext("2d")
  if (!context) throw new Error("This browser draws no picture.")
  await document.fonts.ready
  context.scale(2, 2)
  context.fillStyle = PALETTES[options.ink].surface
  context.fillRect(0, 0, scene.width, scene.height)
  for (const mark of scene.marks) paint(context, mark, family)
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error("The picture is empty."))
    }, "image/png")
  )
}
