/**
 * The charts beside those over time: what trades made by a day, a strategy or an hour, how a
 * profit grew and fell, whether odds come true, and live results against the tests. The
 * agent names what it wants and the server fills in every number (`figures.ts` of the web
 * app). Only `numbers` takes numbers, and its chart says that they came from the agent.
 */
import { z } from "zod"

import { bot } from "./bot-input"

/** What trades are put together by. */
export const GROUPS = [
  "day",
  "week",
  "weekday",
  "hour",
  "strategy",
  "contract_type",
  "asset",
  "side",
  "entry_price",
  "bot",
] as const
export type GroupedBy = (typeof GROUPS)[number]

/** What is worked out of the trades of a group. */
export const MEASURES = [
  "profit",
  "average_profit",
  "return",
  "win_rate",
  "trades",
  "contracts",
  "paid",
  "fees",
] as const
export type Measure = (typeof MEASURES)[number]

const measure = z
  .enum(MEASURES)
  .default("profit")
  .describe(
    "profit, average_profit a trade, and return in percent of what was paid are after fees. win_rate is the percent of trades that won."
  )
const by = (what: string) =>
  z
    .enum(GROUPS)
    .describe(
      `${what} Days and hours are New York time, of the last fill of a trade. contract_type is the kind and its length, asset the coin or index.`
    )
const day = (what: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe(
      `${what} A day in New York, as 2026-11-30. Left out, no end there.`
    )
const ids = z.string().max(400).optional()

/** Which trades a chart is about. */
const which = {
  bots: z
    .array(bot)
    .min(1)
    .max(5)
    .describe(
      "Ids of bots_list. Several are compared and never added together, so paper and real money stay apart."
    ),
  from: day("The first day."),
  to: day("The last day."),
  class: ids.describe("Only these contracts: crypto, currencies."),
  asset: ids.describe("Only these: BTC, EURUSD, SPX."),
  kind: ids.describe("Only these: updown-15, above-60."),
}

/** What one trade has, for a histogram or a scatter. */
const ofTrade = z.enum([
  "profit",
  "return",
  "entry_price",
  "paid",
  "contracts",
  "hour",
])
export type OfTrade = z.infer<typeof ofTrade>

const value = z.number().finite().nullable()
const words = z.string().min(1).max(60)

export const figure = z.discriminatedUnion("show", [
  z.strictObject({
    show: z.literal("trades"),
    ...which,
    by: by("One bar for each."),
    split: by(
      "Divides each bar: stacked where the parts add up, side by side where they do not. Of one bot only."
    ).optional(),
    measure,
  }),
  z.strictObject({
    show: z.literal("cumulative_profit"),
    ...which,
    drawdown: z
      .boolean()
      .default(false)
      .describe("Also how far below its best point it was, in a second pane."),
  }),
  z.strictObject({ show: z.literal("drawdown"), ...which }),
  z.strictObject({
    show: z.literal("heatmap"),
    ...which,
    bots: which.bots.max(1),
    across: by("The columns.").default("hour"),
    down: by("The rows.").default("weekday"),
    measure,
  }),
  z.strictObject({
    show: z.literal("histogram"),
    ...which,
    bots: which.bots.max(1),
    of: ofTrade.default("profit").describe("What each trade is sorted by."),
  }),
  z.strictObject({
    show: z.literal("scatter"),
    ...which,
    bots: which.bots.max(1),
    x: ofTrade.default("entry_price"),
    y: ofTrade.default("profit"),
    split: by("One colour for each.").default("side"),
  }),
  z.strictObject({
    show: z.literal("calibration"),
    odds: z
      .enum(["ktrader", "kalshi", "blended", "prices_paid"])
      .default("blended")
      .describe(
        "Whether odds come true. The first three are those of the journal. prices_paid takes what a bot paid as the odds, and needs bot."
      ),
    bot: bot.optional(),
  }),
  z.strictObject({
    show: z.literal("against_tests"),
    bot,
    view: z
      .enum(["each_strategy", "over_time"])
      .default("each_strategy")
      .describe(
        "each_strategy: cents a contract made, live beside the test. over_time: the dollars made beside what the tests had promised for the same contracts, for real and paper only."
      ),
  }),
  z.strictObject({
    show: z.literal("numbers"),
    style: z.enum(["bars", "stacked_bars", "line", "scatter", "histogram"]),
    unit: z
      .enum(["profit", "dollars", "cents", "percent", "trades", "number"])
      .describe("Of the values."),
    title: words.describe('The axis of the values: "Profit a week".'),
    acrossTitle: words.describe("The other axis."),
    names: z
      .array(words)
      .max(60)
      .default([])
      .describe("Of bars and lines: one for each value."),
    series: z
      .array(
        z.strictObject({
          label: words,
          values: z.array(value).min(1).max(200),
          x: z
            .array(z.number().finite())
            .max(200)
            .optional()
            .describe("Of a scatter: where each value lies across."),
        })
      )
      .min(1)
      .max(5),
    source: z
      .string()
      .min(1)
      .max(200)
      .describe("How you worked the numbers out. It stands below the chart."),
  }),
])
export type FigureAsked = z.infer<typeof figure>
export type Shown<Show extends FigureAsked["show"]> = Extract<
  FigureAsked,
  { show: Show }
>
