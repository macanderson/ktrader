/**
 * A chart that the agent asks for. It names what to draw and never sends a number:
 * the server reads the numbers and `@ktrader/core/charts` works out the rest, so a
 * chart cannot show a price that a model made up.
 */
import { z } from "zod"

import { bot } from "./bot-input"
import { figure } from "./chart-figures"

/** The server knows which coins are followed, and names them when it is given another. */
export const coin = z
  .string()
  .regex(/^[A-Z0-9]{2,10}$/)
  .default("BTC")
  .describe("The symbol of a coin: BTC, ETH, SOL.")
const label = z
  .string()
  .max(60)
  .optional()
  .describe("Name in the legend. Left out, ktrader names it.")
const period = z.int().min(2).max(500)

const line = z.enum(["line", "area", "steps"]).default("line")

const series = z.discriminatedUnion("data", [
  z.strictObject({
    data: z.literal("coin_price"),
    label,
    coin,
    style: z.enum(["line", "area", "candles"]).default("line"),
  }),
  z.strictObject({
    data: z.enum(["coin_average", "coin_exponential_average"]),
    label,
    coin,
    style: line,
    bars: period.describe("Bars in the average, for example 20."),
  }),
  z.strictObject({
    data: z.literal("coin_bands"),
    label,
    coin,
    bars: period.default(20),
    widths: z
      .number()
      .min(0.5)
      .max(5)
      .default(2)
      .describe("Standard deviations from the average to each band."),
  }),
  z.strictObject({
    data: z.enum(["coin_rsi", "coin_volatility"]),
    label,
    coin,
    style: line,
    bars: period.default(14),
  }),
  z.strictObject({
    data: z.literal("contract_price"),
    label,
    ticker: z.string().max(60).describe("A market ticker, from markets_list."),
    style: z.enum(["line", "area", "steps", "candles"]).default("candles"),
  }),
  z.strictObject({
    data: z.literal("contract_volume"),
    label,
    ticker: z.string().max(60),
  }),
  z.strictObject({
    data: z.enum(["ktrader_odds", "kalshi_odds", "blended_odds"]),
    label,
    ticker: z.string().max(60),
    style: line,
  }),
  z.strictObject({
    data: z.literal("bot_profit"),
    label,
    bot,
    run: z
      .string()
      .max(120)
      .optional()
      .describe("A run of bot_history. Left out, the newest one."),
  }),
  z.strictObject({
    data: z.literal("bot_daily_profit"),
    label,
    bot,
    run: z.string().max(120).optional(),
  }),
])

export type SeriesAsked = z.infer<typeof series>

export const chartInput = z.strictObject({
  title: z.string().min(1).max(100),
  note: z
    .string()
    .max(300)
    .optional()
    .describe("One sentence below the title: what to look at."),
  minutes: z
    .int()
    .min(10)
    .max(43_200)
    .default(360)
    .describe(
      "How far back. A coin goes back 1,560 minutes, odds 480. A bot's profit always shows its whole run."
    ),
  barMinutes: z
    .int()
    .min(1)
    .max(240)
    .optional()
    .describe("Minutes in one bar. Left out, ktrader picks what reads well."),
  panes: z
    .array(
      z.strictObject({
        series: z.array(series).min(1).max(5),
        levels: z
          .array(
            z.strictObject({
              value: z
                .number()
                .describe(
                  "On the pane's own scale: dollars, cents or percent."
                ),
              label: z.string().max(40),
            })
          )
          .max(6)
          .default([])
          .describe("Horizontal lines, such as a strike."),
      })
    )
    .max(3)
    .default([])
    .describe(
      "For a chart over time. From top to bottom, on one time axis. Everything in one pane shares a unit, and the prices of two coins never share one."
    ),
  figure: figure
    .optional()
    .describe(
      "In place of panes: bars, stacked bars, a histogram, a scatter, a heatmap, profit that adds up, drawdown, odds against what happened, live against the tests."
    ),
})
export type ChartAsked = z.infer<typeof chartInput>

/*
 * A chart with its numbers, which `buildChart` of the web app answers, a conversation or a
 * report saves, and `@ktrader/charts` draws. Old conversations hold charts from before a field
 * was added: every later field is optional, and what is left out means what it meant then.
 */

/** What an axis is measured in. `profit` and `edge` are dollars and cents with their sign. */
export type Unit =
  | "dollars"
  | "cents"
  | "percent"
  | "contracts"
  | "index"
  | "profit"
  | "edge"
  | "trades"
  | "hour"
  | "number"

export type Money = "real" | "paper"

export interface ChartPoint {
  /** Epoch ms. */
  ts: number
  /** Null where nothing is known: the line has a gap. */
  value: number | null
  /** How many trades the value rests on. */
  trades?: number
}
export interface ChartBar {
  ts: number
  open: number
  high: number
  low: number
  close: number
}
export interface ChartDot {
  x: number
  y: number
  /** What it is, when it is more than its two numbers. */
  name?: string
  trades?: number
  /** Where the true value probably lies. */
  low?: number
  high?: number
}

/**
 * The colour of a series, by what it is and never by its rank. `main` and then `line-1` to
 * `line-4` in the order they were asked for. Kalshi always has its own steel, and `sign`
 * is up and down in the colours of money.
 */
export type Hue =
  "main" | "line-1" | "line-2" | "line-3" | "line-4" | "kalshi" | "sign"

/** One number or none for each name of the axis, in its order. */
type Values = (number | null)[]

export type ChartSeries = { label: string; hue: Hue } & (
  | { style: "line" | "steps"; points: ChartPoint[] }
  /** `stepped`: the value holds until the next point. */
  | { style: "area"; points: ChartPoint[]; stepped?: boolean }
  /** Columns that are up or down from zero. */
  | { style: "columns"; points: ChartPoint[] }
  | { style: "candles"; bars: ChartBar[] }
  /** On an axis of names. `margins`: how far each can be off, with 95% certainty. */
  | { style: "bars"; values: Values; trades?: Values; margins?: Values }
  /** On an axis of names, joined by a line. */
  | { style: "joined"; values: Values }
  /** On an axis of numbers: how many lie from `from` up to `to`. */
  | { style: "bins"; bins: { from: number; to: number; value: number }[] }
  | { style: "dots"; dots: ChartDot[] }
  /** On an axis of names, one line of values for each of `rows`, which `down` names. */
  | {
      style: "cells"
      down: string
      rows: string[]
      values: Values[]
      trades?: Values[]
    }
)

/** What a pane goes along. */
export type Across =
  /** `ordered`: days, hours and prices, whose names may be left out between two others. */
  | { kind: "names"; title: string; names: string[]; ordered?: boolean }
  | { kind: "numbers"; title: string; unit: Unit }

export interface ChartPane {
  unit: Unit
  /** What the axis of the values says: "Profit after fees". Left out, the unit alone. */
  title?: string
  /** Left out: New York time. */
  across?: Across
  /** The bars of one name stand on each other. Left out: side by side. */
  stacked?: boolean
  /** What `trades` counts, where it is not trades: "contracts". */
  counted?: string
  /** A line where both axes are the same: odds that are exactly right. */
  equal?: boolean
  series: ChartSeries[]
  levels: { value: number; label: string }[]
}

export interface Chart {
  title: string
  note: string | null
  panes: ChartPane[]
  /** Where the numbers come from, and what is missing. */
  sources: string[]
  /** When the numbers were read. */
  ts: number
  /** Whose money the results are. Both only where each series says which it is. */
  money?: Money[]
  /** The numbers came from the agent and not from ktrader's own records. */
  given?: boolean
}
