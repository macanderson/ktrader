/**
 * A chart that the agent asks for. It names what to draw and never sends a number:
 * the server reads the numbers and `@ktrader/core/charts` works out the rest, so a
 * chart cannot show a price that a model made up.
 */
import { z } from "zod"

/** Any bot of `bots_list`. The first two have names, `isBotId` of `@ktrader/core/bots/list` knows the others. */
export const bot = z
  .string()
  .regex(/^(?:real|paper|b[0-9a-z]{5})$/)
  .describe(
    'A bot by its id in bots_list. "real" and "paper" are the first bot with real money and the first on paper.'
  )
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
    .min(1)
    .max(3)
    .describe(
      "From top to bottom, on one time axis. Everything in one pane shares a unit, and the prices of two coins never share one."
    ),
})
export type ChartAsked = z.infer<typeof chartInput>

/** What a pane is measured in. */
export type Unit = "dollars" | "cents" | "percent" | "contracts" | "index"

export interface ChartPoint {
  /** Epoch ms. */
  ts: number
  /** Null where nothing is known: the line has a gap. */
  value: number | null
}
export interface ChartBar {
  ts: number
  open: number
  high: number
  low: number
  close: number
}

/**
 * The colour of a series, by what it is and never by its rank. `main` and then `line-1` to
 * `line-4` in the order they were asked for. Kalshi always has its own steel, and `sign`
 * is up and down in the colours of money.
 */
export type Hue =
  "main" | "line-1" | "line-2" | "line-3" | "line-4" | "kalshi" | "sign"

export type ChartSeries = { label: string; hue: Hue } & (
  | { style: "line" | "area" | "steps"; points: ChartPoint[] }
  /** Columns that are up or down from zero. */
  | { style: "columns"; points: ChartPoint[] }
  | { style: "candles"; bars: ChartBar[] }
)

/** A chart with its numbers: what the page draws. */
export interface Chart {
  title: string
  note: string | null
  panes: {
    unit: Unit
    series: ChartSeries[]
    levels: { value: number; label: string }[]
  }[]
  /** Where the numbers come from, and what is missing. */
  sources: string[]
  /** When the numbers were read. */
  ts: number
}

const round = (value: number): number => Number(value.toPrecision(8))

/** What the model is told about a chart it asked for: enough to talk about it, without every point. */
export const chartSummary = ({ title, panes, sources }: Chart): object => ({
  drawn: title,
  panes: panes.map(({ unit, series }) => ({
    unit,
    series: series.map((one) => {
      const values =
        one.style === "candles"
          ? one.bars.flatMap(({ ts, high, low, close }) => [
              { ts, value: high },
              { ts, value: low },
              { ts, value: close },
            ])
          : one.points.filter(
              (point): point is { ts: number; value: number } =>
                point.value !== null
            )
      const first = values[0]
      const last = values.at(-1)
      if (!first || !last) return { label: one.label, points: 0 }
      const least = values.reduce((a, b) => (b.value < a.value ? b : a))
      const most = values.reduce((a, b) => (b.value > a.value ? b : a))
      const at = ({ ts, value }: { ts: number; value: number }) => ({
        at: new Date(ts).toISOString(),
        value: round(value),
      })
      return {
        label: one.label,
        points: one.style === "candles" ? one.bars.length : one.points.length,
        first: at(
          one.style === "candles" && one.bars[0]
            ? { ts: one.bars[0].ts, value: one.bars[0].open }
            : first
        ),
        last: at(last),
        lowest: at(least),
        highest: at(most),
      }
    }),
  })),
  sources,
})
