import type { PathPoint } from "@ktrader/core"
import { odds, timeOfDay, timeWithSeconds } from "@ktrader/ui/lib/format"
import {
  BaselineSeries,
  type Coordinate,
  createChart,
  CrosshairMode,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  LineSeries,
  LineStyle,
  LineType,
  type Logical,
  type PrimitivePaneViewZOrder,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts"

import { readColors } from "@/lib/chart-colors"
import {
  bySecond,
  cone,
  type Landing,
  newPoints,
  type Shown,
} from "@/lib/price-path"

const FINAL_MINUTE_MS = 60_000
const MAIN_PANE = 0
const ODDS_PANE = 1
/** Height of a value label on the axis. Round figures closer than this would hide behind it. */
const LABEL_HEIGHT = 17

const COLORS = {
  text: "--muted-foreground",
  grid: "--border",
  line: "--foreground",
  target: "--soft",
  up: "--up-mark",
  down: "--down-mark",
  model: "--model-mark",
  market: "--market",
  faint: "--faint",
  page: "--background",
}

const seconds = (ts: number) => Math.floor(ts / 1000) as UTCTimestamp
const faded = (color: string, alpha: number) =>
  color.replace(/[\d.]+\)$/, `${alpha})`)
const wholeDollars = (value: number) =>
  Math.round(value).toLocaleString("en-US")

export interface PriceChart {
  /** Draws the path. Cheap to call many times a second: only new points are added. */
  show: (path: readonly PathPoint[], landing: Landing | null) => void
  remove: () => void
}

/**
 * Bitcoin against the strike on top, both sets of odds below, on one time axis
 * that always spans the whole window. The empty part is the time left.
 */
export function createPriceChart({
  container,
  openTs,
  closeTs,
  strike,
  onRead,
}: {
  container: HTMLElement
  openTs: number
  closeTs: number
  strike: number | null
  /** The moment under the pointer, or null when it leaves. */
  onRead: (ts: number | null) => void
}): PriceChart {
  const color = readColors(container, COLORS)
  const start = seconds(openTs)
  const length = seconds(closeTs) - start
  let last: PathPoint | null = null
  let landing: Landing | null = null

  const chart = createChart(container, {
    autoSize: true,
    // The chart never takes a gesture away from the page, and never leaves its window.
    handleScroll: false,
    handleScale: false,
    layout: {
      background: { color: "transparent" },
      textColor: color.text,
      fontFamily: getComputedStyle(container).fontFamily,
      fontSize: 11,
      panes: { enableResize: false, separatorColor: "transparent" },
      // The link the licence asks for stands below the chart, where it covers nothing.
      attributionLogo: false,
    },
    grid: {
      vertLines: { visible: false },
      horzLines: { color: color.grid },
    },
    rightPriceScale: { borderVisible: false, entireTextOnly: true },
    localization: {
      timeFormatter: (time: Time) => timeWithSeconds(Number(time) * 1000),
    },
    timeScale: {
      borderVisible: false,
      minBarSpacing: 0.01,
      lockVisibleTimeRangeOnResize: true,
      // Three even steps, whatever the length of the window.
      tickMarkFormatter: (time: Time) =>
        (Number(time) - start) % (length / 3) === 0
          ? timeOfDay(Number(time) * 1000).slice(0, -3)
          : "",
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

  const price: ISeriesApi<"Baseline"> = chart.addSeries(
    BaselineSeries,
    {
      baseValue: { type: "price", price: strike ?? 0 },
      topLineColor: color.line,
      bottomLineColor: color.line,
      topFillColor1: strike === null ? "transparent" : faded(color.up, 0.26),
      topFillColor2: strike === null ? "transparent" : faded(color.up, 0.06),
      bottomFillColor1:
        strike === null ? "transparent" : faded(color.down, 0.06),
      bottomFillColor2:
        strike === null ? "transparent" : faded(color.down, 0.26),
      lineWidth: 2,
      priceLineVisible: false,
      crosshairMarkerRadius: 4,
      priceFormat: {
        type: "custom",
        formatter: wholeDollars,
        minMove: 1,
        tickmarksFormatter: roundFigures(
          (value) => price.priceToCoordinate(value),
          () => [last?.index, strike],
          wholeDollars
        ),
      },
    },
    MAIN_PANE
  )
  const oddsLine = (lineColor: string, lineType: LineType) => {
    const line: ISeriesApi<"Line"> = chart.addSeries(
      LineSeries,
      {
        color: lineColor,
        lineWidth: 2,
        lineType,
        priceLineVisible: false,
        crosshairMarkerRadius: 3,
        priceFormat: {
          type: "custom",
          formatter: odds,
          minMove: 0.001,
          tickmarksFormatter: roundFigures(
            (value) => line.priceToCoordinate(value),
            () => [last?.model, last?.market],
            odds
          ),
        },
      },
      ODDS_PANE
    )
    return line
  }
  const market = oddsLine(color.market, LineType.WithSteps)
  const model = oddsLine(color.model, LineType.Simple)
  chart.panes()[MAIN_PANE]?.setStretchFactor(5)
  chart.panes()[ODDS_PANE]?.setStretchFactor(2)

  if (strike !== null)
    price.createPriceLine({
      price: strike,
      color: color.target,
      lineWidth: 1,
      lineStyle: LineStyle.LargeDashed,
      axisLabelVisible: true,
      title: "",
    })

  // An invisible point for every second of the window, so the axis reaches the close from the start.
  chart.addSeries(LineSeries, { visible: false }, MAIN_PANE).setData(
    Array.from({ length: length + 1 }, (_, i) => ({
      time: (start + i) as UTCTimestamp,
    }))
  )
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: length })

  /** The library only places whole seconds, so everything is measured from both ends. */
  const x = (ts: number): number => {
    const at = (second: number) =>
      chart.timeScale().logicalToCoordinate(second as Logical) ?? 0
    return at(0) + ((at(length) - at(0)) * (ts / 1000 - start)) / length
  }

  const timeline = layer("bottom", (context, height) => {
    context.fillStyle = faded(color.faint, 0.16)
    const from = x(closeTs - FINAL_MINUTE_MS)
    context.fillRect(from, 0, x(closeTs) - from, height)
    if (!last) return
    context.fillStyle = faded(color.faint, 0.7)
    context.fillRect(Math.round(x(last.ts)), 0, 1, height)
  })

  const range = layer("bottom", (context) => {
    if (!last || !landing) return
    const shape = cone(last, landing, closeTs).flatMap((step) => {
      const high = price.priceToCoordinate(step.high)
      const low = price.priceToCoordinate(step.low)
      return high === null || low === null
        ? []
        : [{ across: x(step.ts), high, low }]
    })
    context.beginPath()
    for (const step of shape) context.lineTo(step.across, step.high)
    for (const step of [...shape].reverse())
      context.lineTo(step.across, step.low)
    context.closePath()
    context.fillStyle = faded(color.faint, 0.12)
    context.fill()
    context.strokeStyle = faded(color.faint, 0.8)
    context.lineWidth = 1
    context.stroke()
  })

  /** A dot on the latest value, ringed in the colour of the page. */
  const dot = (
    fill: string,
    radius: number,
    placeOf: (point: PathPoint) => Coordinate | null
  ) =>
    layer("top", (context) => {
      const at = last && placeOf(last)
      if (!last || at === null) return
      context.beginPath()
      context.arc(x(last.ts), at, radius, 0, Math.PI * 2)
      context.fillStyle = fill
      context.fill()
      context.strokeStyle = color.page
      context.lineWidth = 2
      context.stroke()
    })
  const priceViews = [
    timeline,
    range,
    dot(color.line, 4.5, ({ index }) => price.priceToCoordinate(index)),
  ]
  const oddsViews = [
    timeline,
    dot(color.market, 3.5, (point) =>
      point.market === null ? null : market.priceToCoordinate(point.market)
    ),
    dot(color.model, 3.5, (point) =>
      point.model === null ? null : model.priceToCoordinate(point.model)
    ),
  ]
  price.attachPrimitive({
    paneViews: () => priceViews,
    // Room for the whole cone and the strike, even before the price gets there.
    autoscaleInfo: () => {
      const levels = [
        strike,
        landing && landing.expected - landing.sd,
        landing && landing.expected + landing.sd,
      ].filter((level) => level !== null)
      if (levels.length === 0) return null
      return {
        priceRange: {
          minValue: Math.min(...levels),
          maxValue: Math.max(...levels),
        },
      }
    },
  })
  model.attachPrimitive({ paneViews: () => oddsViews })

  chart.subscribeCrosshairMove(({ time }) =>
    onRead(time === undefined ? null : Number(time) * 1000)
  )

  const drawn = [
    [price, (point: PathPoint) => point.index],
    [market, (point: PathPoint) => point.market],
    [model, (point: PathPoint) => point.model],
  ] as const
  const toBar = (point: PathPoint, value: number | null) =>
    value === null
      ? { time: seconds(point.ts) }
      : { time: seconds(point.ts), value }

  let shown: Shown | null = null
  return {
    show(path, nextLanding) {
      // Readings from outside the window would stretch the axis.
      const points = bySecond(
        path.filter(({ ts }) => ts >= openTs && ts <= closeTs)
      )
      const added = newPoints(shown, points)
      const first = points[0]
      last = points.at(-1) ?? null
      landing = nextLanding
      for (const [series, valueOf] of drawn)
        if (added)
          for (const point of added) series.update(toBar(point, valueOf(point)))
        else series.setData(points.map((point) => toBar(point, valueOf(point))))
      shown = first && last ? { from: first.ts, to: last.ts } : null
    },
    remove: () => chart.remove(),
  }
}

/** Labels for the axis, leaving out the ones a value label would half cover. */
function roundFigures(
  placeOf: (value: number) => Coordinate | null,
  labelled: () => (number | null | undefined)[],
  format: (value: number) => string
): (values: number[]) => string[] {
  return (values) => {
    const taken = labelled().flatMap((value) => {
      const at = value === null || value === undefined ? null : placeOf(value)
      return at === null ? [] : [at]
    })
    return values.map((value) => {
      const at = placeOf(value)
      const hidden =
        at !== null &&
        taken.some((label) => Math.abs(label - at) < LABEL_HEIGHT)
      return hidden ? "" : format(value)
    })
  }
}

/** Something painted above or below the lines, in ordinary pixels. */
function layer(
  zOrder: PrimitivePaneViewZOrder,
  paint: (context: CanvasRenderingContext2D, height: number) => void
): IPrimitivePaneView {
  const renderer: IPrimitivePaneRenderer = {
    draw: (target) =>
      target.useMediaCoordinateSpace(({ context, mediaSize }) =>
        paint(context, mediaSize.height)
      ),
  }
  return { zOrder: () => zOrder, renderer: () => renderer }
}
