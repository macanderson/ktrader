/** Draws a chart that the agent was asked for. Loaded on demand: it brings the chart library along. */
import type { Chart, ChartSeries, Hue, Unit } from "@ktrader/capabilities/chart"
import { dayOfYear, decimal, timeOfDay } from "@ktrader/ui/lib/format"
import {
  AreaSeries,
  type AutoscaleInfo,
  CandlestickSeries,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  LineType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts"

import { readColors } from "@/lib/chart-colors"

import { inUnit, momentWords, secondOf, underPointer } from "./chart-words"

const COLORS = {
  text: "--muted-foreground",
  grid: "--border",
  faint: "--faint",
  up: "--up-mark",
  down: "--down-mark",
  main: "--foreground",
  kalshi: "--market",
  "line-1": "--line-1",
  "line-2": "--line-2",
  "line-3": "--line-3",
  "line-4": "--line-4",
}
const DAY = 86_400_000

const seconds = (ts: number) => secondOf(ts) as UTCTimestamp
const faded = (color: string, alpha: number) =>
  color.replace(/[\d.]+\)$/, `${alpha})`)

/** In order and with one entry for each second, as the library wants them. The last one counts. */
const inOrder = <T extends { ts: number }>(entries: readonly T[]): T[] =>
  [...new Map(entries.map((one) => [seconds(one.ts), one])).values()].sort(
    (a, b) => a.ts - b.ts
  )

/** `onRead` gets the moment under the pointer, or null when it leaves. Answers with what takes the chart away. */
export function drawChart(
  container: HTMLElement,
  { panes }: Chart,
  onRead: (ts: number | null) => void
): () => void {
  const color = readColors(container, COLORS)
  const hue = (name: Hue): string =>
    name === "sign" ? color.main : color[name]
  const times = panes.flatMap(({ series }) =>
    series.flatMap((one) =>
      one.style === "candles"
        ? one.bars.map(({ ts }) => ts)
        : one.points.map(({ ts }) => ts)
    )
  )
  times.sort((a, b) => a - b)
  const isLong = (times.at(-1) ?? 0) - (times[0] ?? 0) > DAY

  const chart = createChart(container, {
    autoSize: true,
    // Dragging sideways and pinching look closer. The page keeps the wheel and dragging down.
    handleScroll: { mouseWheel: false, vertTouchDrag: false },
    handleScale: { mouseWheel: false, axisPressedMouseMove: false },
    layout: {
      background: { color: "transparent" },
      textColor: color.text,
      fontFamily: getComputedStyle(container).fontFamily,
      fontSize: 11,
      panes: { enableResize: false, separatorColor: color.grid },
      // The link the licence asks for stands below the chart.
      attributionLogo: false,
    },
    grid: { vertLines: { visible: false }, horzLines: { color: color.grid } },
    rightPriceScale: { borderVisible: false, entireTextOnly: true },
    localization: {
      timeFormatter: (time: Time) => momentWords(Number(time) * 1_000),
    },
    timeScale: {
      borderVisible: false,
      minBarSpacing: 0.01,
      fixLeftEdge: true,
      fixRightEdge: true,
      tickMarkFormatter: (time: Time) => {
        const ts = Number(time) * 1_000
        return isLong ? dayOfYear(ts) : timeOfDay(ts)
      },
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      horzLine: { visible: false, labelVisible: false },
      vertLine: {
        color: color.faint,
        style: LineStyle.Solid,
        labelBackgroundColor: color.text,
      },
    },
  })

  const addSeries = (one: ChartSeries, unit: Unit, pane: number) => {
    const shared = {
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: {
        type: "custom" as const,
        minMove: 0.01,
        formatter: (value: number) => onAxis(value, unit),
      },
    }
    if (one.style === "candles") {
      const series = chart.addSeries(
        CandlestickSeries,
        {
          ...shared,
          // Up is hollow and down is full, so that no one needs the colours.
          upColor: "transparent",
          downColor: color.down,
          borderUpColor: color.up,
          borderDownColor: color.down,
          wickUpColor: color.up,
          wickDownColor: color.down,
        },
        pane
      )
      series.setData(
        inOrder(one.bars).map(({ ts, open, high, low, close }) => ({
          time: seconds(ts),
          open,
          high,
          low,
          close,
        }))
      )
      return series
    }
    const points = inOrder(one.points).map(({ ts, value }) =>
      value === null
        ? { time: seconds(ts) }
        : {
            time: seconds(ts),
            value,
            ...(one.style === "columns" &&
              one.hue === "sign" && {
                color: value < 0 ? color.down : color.up,
              }),
          }
    )
    const main = hue(one.hue)
    if (one.style === "columns") {
      const series = chart.addSeries(
        HistogramSeries,
        { ...shared, color: main },
        pane
      )
      series.setData(points)
      return series
    }
    if (one.style === "area") {
      const series = chart.addSeries(
        AreaSeries,
        {
          ...shared,
          lineColor: main,
          topColor: faded(main, 0.18),
          bottomColor: faded(main, 0.02),
          lineWidth: 2,
        },
        pane
      )
      series.setData(points)
      return series
    }
    const series = chart.addSeries(
      LineSeries,
      {
        ...shared,
        color: main,
        lineWidth: 2,
        lineType: one.style === "steps" ? LineType.WithSteps : LineType.Simple,
        crosshairMarkerRadius: 4,
      },
      pane
    )
    series.setData(points)
    return series
  }

  for (const [index, { unit, series, levels }] of panes.entries()) {
    const [first] = series.map((one) => addSeries(one, unit, index))
    if (!first || levels.length === 0) continue
    for (const { value, label } of levels)
      first.createPriceLine({
        price: value,
        color: color.faint,
        lineWidth: 1,
        lineStyle: LineStyle.LargeDashed,
        axisLabelVisible: true,
        axisLabelColor: color.text,
        title: label,
      })
    // A level that was asked for is always in the picture.
    const values = levels.map(({ value }) => value)
    first.applyOptions({
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const own = original()
        const range = own?.priceRange
        return {
          ...own,
          priceRange: {
            minValue: Math.min(...values, ...(range ? [range.minValue] : [])),
            maxValue: Math.max(...values, ...(range ? [range.maxValue] : [])),
          },
        }
      },
    })
  }
  chart.panes()[0]?.setStretchFactor(panes.length > 1 ? 2 : 1)
  chart.timeScale().fitContent()
  chart.subscribeCrosshairMove(({ time }) =>
    onRead(time === undefined ? null : underPointer(Number(time)))
  )
  return () => chart.remove()
}

/** Shorter than in the table: the axis has round figures. */
const onAxis = (value: number, unit: Unit): string =>
  unit === "dollars" && Math.abs(value) >= 1_000
    ? inUnit(Math.round(value), unit).replace(/\.00$/, "")
    : unit === "index"
      ? decimal(value, 0)
      : inUnit(value, unit)
