import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { Chart } from "@ktrader/capabilities/chart"
import { readTheme } from "@ktrader/ui/lib/contrast"
import { describe, expect, it } from "vitest"

import { layoutChart } from "./layout"
import { PALETTES } from "./palette"
import { nearestStop, readStop, spoken, stopsOf } from "./reading"
import { manyPoints, SAMPLES } from "./samples"
import { place, scaleOf, timeMarks } from "./scale"
import { type Mark, toSvg } from "./scene"
import { pointAt } from "./series"
import { clockWords } from "./words"
import { movedView, zoomedView } from "./zoom"

const NOON = Date.UTC(2026, 11, 28, 17)
const MINUTE = 60_000
const sample = (name: string): Chart => {
  const chart = SAMPLES[name]
  if (!chart) throw new Error(`No sample ${name}`)
  return chart
}
const flat = (marks: readonly Mark[]): Mark[] =>
  marks.flatMap((mark) => ("marks" in mark ? flat(mark.marks) : [mark]))
const wordsOf = (marks: readonly Mark[]): string[] =>
  flat(marks).flatMap((mark) => (mark.kind === "text" ? [mark.text] : []))

const CSS = readFileSync(
  join(import.meta.dirname, "../../ui/src/styles/globals.css"),
  "utf8"
)
/** A colour of the app's stylesheet as a chart writes it. */
const token = (mode: "light" | "dark") => {
  const theme = readTheme(CSS, mode)
  return (name: string): string => {
    const paint = theme[name]
    if (!paint) throw new Error(`No colour ${name}`)
    return `#${paint.rgb.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`
  }
}

describe("the colours", () => {
  it.each(["light", "dark"] as const)("are those of the brand, %s", (mode) => {
    const theme = token(mode)
    const { series, up, down, surface, text, strong } = PALETTES[mode]
    expect({ ...series, up, down, surface, text, strong }).toEqual({
      main: theme("foreground"),
      kalshi: theme("market"),
      "line-1": theme("line-1"),
      "line-2": theme("line-2"),
      "line-3": theme("line-3"),
      "line-4": theme("line-4"),
      up: theme("up-mark"),
      down: theme("down-mark"),
      surface: theme("card"),
      text: theme("muted-foreground"),
      strong: theme("foreground"),
    })
  })

  it("leave paper white, with greys and black alone", () => {
    for (const chart of Object.values(SAMPLES))
      for (const color of toSvg(
        layoutChart(chart, { width: 680, ink: "print" }).scene
      ).match(/#[0-9a-f]{6}/g) ?? [])
        expect(new Set(color.slice(1).match(/../g)).size).toBe(1)
  })
})

describe("every kind of chart", () => {
  it.each(Object.keys(SAMPLES))("draws %s within its width", (name) => {
    for (const width of [320, 680, 1_200])
      for (const ink of ["light", "print"] as const) {
        const { scene } = layoutChart(sample(name), { width, ink })
        expect(toSvg(scene)).not.toMatch(/NaN|Infinity|undefined/)
        for (const mark of flat(scene.marks))
          if (mark.kind === "text") {
            expect(mark.x).toBeGreaterThanOrEqual(0)
            expect(mark.x).toBeLessThanOrEqual(width)
          }
      }
  })

  it("names the unit of every axis", () => {
    for (const [name, chart] of Object.entries(SAMPLES)) {
      const words = wordsOf(
        layoutChart(chart, { width: 680, ink: "light" }).scene.marks
      )
      expect(words[0], name).toMatch(/dollars|cents|percent|trades|contracts/i)
    }
  })

  it("keeps ten thousand points to what a screen can show", () => {
    const { scene } = layoutChart(manyPoints(10_000), {
      width: 700,
      ink: "light",
    })
    expect(toSvg(scene).length).toBeLessThan(250_000)
  })
})

describe("gaps", () => {
  const line = (minutes: number[], style: "line" | "steps" = "line") => ({
    label: "Odds",
    hue: "main" as const,
    style,
    points: minutes.map((minute) => ({
      ts: NOON + minute * MINUTE,
      value: 50,
    })),
  })

  it("says nothing where nothing was recorded", () => {
    const odds = line([0, 1, 2, 3, 20, 21])
    expect(pointAt(odds, NOON + 3.5 * MINUTE)?.value).toBe(50)
    expect(pointAt(odds, NOON + 12 * MINUTE)).toBeNull()
    expect(pointAt(odds, NOON - 1)).toBeNull()
  })

  it("keeps what holds until it changes", () => {
    expect(
      pointAt(line([0, 1, 2, 3, 20], "steps"), NOON + 12 * MINUTE)?.value
    ).toBe(50)
  })

  it("breaks the line there", () => {
    const chart: Chart = {
      ...sample("odds"),
      panes: [
        { unit: "percent", levels: [], series: [line([0, 1, 2, 3, 20, 21])] },
      ],
    }
    const { scene } = layoutChart(chart, { width: 600, ink: "light" })
    const path = flat(scene.marks).find(
      (mark) => mark.kind === "path" && mark.width === 2
    )
    expect(path?.kind === "path" && path.d.match(/M/g)?.length).toBe(2)
  })
})

describe("the clock of an axis", () => {
  it("stays on round hours in New York when the clocks change", () => {
    // 1 November 2026: two o'clock comes twice.
    const from = Date.UTC(2026, 10, 1, 0)
    const marks = timeMarks(
      scaleOf([from, from + 30 * 60 * MINUTE], [0, 600]),
      6
    )
    expect(
      marks.map(({ at, isDay }) => clockWords(at, isDay === true))
    ).toEqual(["Nov 1", "6 AM", "12 PM", "6 PM", "Nov 2"])
  })
})

describe("reading", () => {
  const layout = layoutChart(sample("profit-by-day"), {
    width: 680,
    ink: "light",
  })

  it("says the exact value, its sign and on how few trades it rests", () => {
    const stops = stopsOf(layout)
    expect(stops).toHaveLength(21)
    const frame = layout.frames[0]
    if (!frame) throw new Error("No pane")
    const at = nearestStop(layout, stops, [place(frame.along, 1.5), 60])
    const reading = readStop(layout, stops[at] ?? { at: 0 })
    expect(
      spoken(
        reading ?? { title: "", rows: [], spot: [0, 0], dots: [], band: null }
      )
    ).toMatch(/^Nov 11: Profit \+\$[\d.]+ \(\d+ trades, which is few\)$/)
  })

  it("says that a day had no trades", () => {
    expect(readStop(layout, { at: 6 })?.rows[0]?.text).toBe("No data")
  })

  it("reaches every cell of a heatmap, on both of its sides", () => {
    for (const width of [340, 900]) {
      const map = layoutChart(sample("heatmap"), { width, ink: "light" })
      const stops = stopsOf(map)
      expect(stops).toHaveLength(7 * 24)
      const titles = new Set(stops.map((stop) => readStop(map, stop)?.title))
      expect(titles.has(width < 500 ? "3 PM, Tue" : "Tue, 3 PM")).toBe(true)
    }
  })

  it("leaves out a hidden series", () => {
    const bots = layoutChart(sample("bots"), {
      width: 680,
      ink: "light",
      hidden: new Set(["0.1"]),
    })
    const [stop] = stopsOf(bots).slice(-1)
    expect(
      stop && readStop(bots, stop)?.rows.map(({ label }) => label)
    ).toEqual(["Main bot, real money", "Trial bot, paper"])
  })
})

describe("zoom", () => {
  const layout = layoutChart(sample("bots"), { width: 680, ink: "light" })
  const { whole } = layout
  const all = whole.to - whole.from

  it("keeps the place under the pointer and goes back to everything", () => {
    const view = zoomedView(layout, null, 2, 0.25)
    expect(view?.from).toBeCloseTo(whole.from + all / 8)
    expect(view?.to).toBeCloseTo(whole.from + (all * 5) / 8)
    expect(zoomedView(layout, view, 0.5, 0.25)).toBeNull()
  })

  it("never leaves the data", () => {
    const view = zoomedView(layout, null, 4, 0)
    expect(movedView(layout, view, -3)?.from).toBe(whole.from)
    expect(movedView(layout, view, 30)?.to).toBeCloseTo(whole.to)
    const closest = zoomedView(layout, null, 1e9, 0.5)
    expect((closest?.to ?? 0) - (closest?.from ?? 0)).toBe(5 * 3 * 60 * MINUTE)
  })
})
