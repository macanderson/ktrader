/**
 * Fills in a chart that was asked for. The request names data, and every number comes from
 * Kalshi, the journal or the bot's own books, through the math in `@ktrader/core/charts`.
 */
import type {
  Chart,
  ChartAsked,
  ChartPoint,
  ChartSeries,
  Hue,
  SeriesAsked,
  Unit,
} from "@ktrader/capabilities/chart"
import { newYorkDayStart } from "@ktrader/core"
import {
  bands,
  type Bar,
  barMinutesFor,
  barsOf,
  dailyChanges,
  exponentialAverage,
  longerBars,
  movingAverage,
  relativeStrength,
  volatility,
} from "@ktrader/core/charts/series"
import { loadRecentJournal } from "@ktrader/live/jobs/readers"

import { readHistory } from "../../app/api/bot/service"
import type { Answer } from "../http"

import { type Context, no, yes } from "./handler"
import { inCents, inContracts, inDollars } from "./plain"

const MINUTE = 60_000
/** How far back each source goes, in minutes. */
const BITCOIN_BACK = 1_560
const ODDS_BACK = 480
/** Kalshi gives candles of a minute or of an hour. */
const MINUTE_CANDLES_BACK = 2_880
/** More points than a screen has pixels say nothing more. */
const MOST_POINTS = 600

const UNITS: Record<SeriesAsked["data"], Unit> = {
  bitcoin: "dollars",
  bitcoin_average: "dollars",
  bitcoin_exponential_average: "dollars",
  bitcoin_bands: "dollars",
  bitcoin_rsi: "index",
  bitcoin_volatility: "percent",
  contract_price: "cents",
  contract_volume: "contracts",
  ktrader_odds: "cents",
  kalshi_odds: "cents",
  blended_odds: "cents",
  bot_profit: "dollars",
  bot_daily_profit: "dollars",
}
const isMoney = (data: SeriesAsked["data"]): boolean => data.startsWith("bot_")

/** The unit of a pane, or null when its series do not belong on one scale. */
export function unitOf(series: readonly SeriesAsked[]): Unit | null {
  const [first] = series
  if (!first) return null
  // Bitcoin and a bot's profit are both in dollars, and no scale fits them both.
  return series.every(
    ({ data }) =>
      UNITS[data] === UNITS[first.data] && isMoney(data) === isMoney(first.data)
  )
    ? series.every(({ data }) => data in ODDS)
      ? "percent"
      : UNITS[first.data]
    : null
}

const LINES = ["main", "line-1", "line-2", "line-3", "line-4"] as const

/** The colour of each series of a pane. */
export function huesOf(
  series: readonly { data: SeriesAsked["data"]; style?: string }[]
): Hue[] {
  // ktrader's odds are the strongest line wherever they are, so nothing else may be.
  const free = series.some(({ data }) => data === "ktrader_odds")
    ? LINES.slice(1)
    : [...LINES]
  return series.map(({ data, style }) => {
    if (data === "ktrader_odds") return "main"
    if (data === "kalshi_odds" || data === "contract_volume") return "kalshi"
    if (data === "bot_daily_profit" || style === "candles") return "sign"
    return free.shift() ?? "line-4"
  })
}

const RUN_WORDS = { real: "with real money", paper: "on paper" } as const
const ODDS = {
  ktrader_odds: { label: "ktrader's odds", of: "model" },
  kalshi_odds: { label: "Kalshi's odds", of: "market" },
  blended_odds: { label: "Blended odds", of: "blended" },
} as const

/** Asks for the same thing once, however many series need it. */
function once<K, T>(read: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const found = new Map<K, Promise<T>>()
  return (key) => {
    const before = found.get(key)
    if (before) return before
    const next = read(key)
    found.set(key, next)
    return next
  }
}

function thinned(points: ChartPoint[]): ChartPoint[] {
  const every = Math.ceil(points.length / MOST_POINTS)
  return points.filter(
    (_, index) => index % every === 0 || index === points.length - 1
  )
}

/** A series before it has its colour. */
type Drawn = ChartSeries extends infer One
  ? One extends ChartSeries
    ? Omit<One, "hue">
    : never
  : never

/** Something about the data that the owner should know, said once. */
class Missing extends Error {}

export async function buildChart(
  asked: ChartAsked,
  { tools }: Context
): Promise<Answer<Chart>> {
  const now = tools.now()
  const units = asked.panes.map(({ series }) => unitOf(series))
  const odd = units.indexOf(null)
  if (odd !== -1)
    return no(
      400,
      "mixed_units",
      `Pane ${odd + 1} mixes data that has no common scale. Give each its own pane.`
    )
  const barMinutes = asked.barMinutes ?? barMinutesFor(asked.minutes)
  const from = now - asked.minutes * MINUTE
  const sources = new Set<string>()

  const bitcoin = once(async (_: "bars") => {
    const { closes, statuses } = await tools.history(now)
    sources.add(
      "Bitcoin: the official index that Kalshi publishes, by the minute."
    )
    if (asked.minutes > BITCOIN_BACK)
      sources.add("Bitcoin's price goes back 26 hours here.")
    for (const { error } of statuses) if (error) sources.add(error)
    // A close belongs to the minute that ended with it.
    return barsOf(
      closes.map(({ ts, close }) => ({ ts: ts - 1, value: close })),
      barMinutes
    )
  })
  const candles = once(async (ticker: string) => {
    sources.add("Contracts: trades on Kalshi.")
    const isLong = asked.minutes > MINUTE_CANDLES_BACK
    const found = await tools.rest.candles([ticker], {
      fromTs: from,
      toTs: now,
      minutes: isLong ? 60 : 1,
    })
    return (found.get(ticker) ?? []).map((candle) => ({
      ...candle,
      ts: candle.endTs - (isLong ? 60 : 1) * MINUTE,
    }))
  })
  const odds = once(async (_: "all") => {
    sources.add("Odds: ktrader's own journal, once a minute.")
    if (asked.minutes > ODDS_BACK)
      sources.add("Odds go back 8 hours here. Older ones are in the journal.")
    const { entries } = await loadRecentJournal(
      tools.store,
      now,
      Math.min(asked.minutes, ODDS_BACK)
    )
    return entries.map(({ prediction }) => prediction).reverse()
  })
  const equity = once(async (key: string) => {
    const [side, run] = JSON.parse(key) as ["real" | "paper", string | null]
    const answer = await readHistory(await tools.bot(side), {
      check: false,
      run,
      before: null,
    })
    if (!answer.ok) throw new Missing(answer.refusal.error)
    const { orders } = answer.value
    if (orders.state !== "ready")
      throw new Missing(
        orders.state === "no_database"
          ? "No database is connected, so there is no history of the bot."
          : "The database did not answer. Try again in a moment."
      )
    if (run !== null && orders.runId !== run)
      throw new Missing(`There is no run called ${run} among the newest runs.`)
    sources.add(`Profit: the bot's own books ${RUN_WORDS[side]}, after fees.`)
    return orders.equity
  })

  /** One value for each bar, without those before the chart begins. */
  const onBars = (
    bars: readonly Bar[],
    values: readonly (number | null)[]
  ): ChartPoint[] =>
    bars
      .map(({ ts }, index) => ({ ts, value: values[index] ?? null }))
      .filter(({ ts }) => ts >= from)

  async function draw(one: SeriesAsked): Promise<Drawn[]> {
    switch (one.data) {
      case "bitcoin": {
        const bars = await bitcoin("bars")
        const label = one.label ?? "Bitcoin"
        return one.style === "candles"
          ? [
              {
                label,
                style: "candles",
                bars: bars.filter(({ ts }) => ts >= from),
              },
            ]
          : [
              {
                label,
                style: one.style,
                points: onBars(
                  bars,
                  bars.map(({ close }) => close)
                ),
              },
            ]
      }
      case "bitcoin_average":
      case "bitcoin_exponential_average":
      case "bitcoin_rsi":
      case "bitcoin_volatility": {
        const bars = await bitcoin("bars")
        const closes = bars.map(({ close }) => close)
        const [name, values] = {
          bitcoin_average: () =>
            ["Average", movingAverage(closes, one.bars)] as const,
          bitcoin_exponential_average: () =>
            [
              "Exponential average",
              exponentialAverage(closes, one.bars),
            ] as const,
          bitcoin_rsi: () =>
            ["RSI", relativeStrength(closes, one.bars)] as const,
          bitcoin_volatility: () =>
            [
              "Volatility a year",
              volatility(closes, one.bars, barMinutes),
            ] as const,
        }[one.data]()
        return [
          {
            label: one.label ?? `${name}, ${one.bars} bars`,
            style: one.style,
            points: onBars(bars, values),
          },
        ]
      }
      case "bitcoin_bands": {
        const bars = await bitcoin("bars")
        const { middle, upper, lower } = bands(
          bars.map(({ close }) => close),
          one.bars,
          one.widths
        )
        const label = one.label ?? `Band, ${one.bars} bars`
        const lines = [
          [`${label}, top`, upper],
          [`${label}, middle`, middle],
          [`${label}, bottom`, lower],
        ] as const
        return lines.map(([name, values]) => ({
          label: name,
          style: "line",
          points: onBars(bars, values),
        }))
      }
      case "contract_price": {
        const traded = (await candles(one.ticker)).flatMap(({ ts, price }) =>
          price === null
            ? []
            : [
                {
                  ts,
                  open: inCents(price.open),
                  high: inCents(price.high),
                  low: inCents(price.low),
                  close: inCents(price.close),
                },
              ]
        )
        const bars = longerBars(traded, barMinutes)
        const label = one.label ?? `${one.ticker}, YES price`
        return [
          one.style === "candles"
            ? { label, style: "candles", bars }
            : {
                label,
                style: one.style,
                points: bars.map(({ ts, close }) => ({ ts, value: close })),
              },
        ]
      }
      case "contract_volume": {
        const volumes = new Map<number, number>()
        for (const { ts, qty } of await candles(one.ticker)) {
          const start =
            Math.floor(ts / (barMinutes * MINUTE)) * barMinutes * MINUTE
          volumes.set(start, (volumes.get(start) ?? 0) + inContracts(qty))
        }
        return [
          {
            label: one.label ?? `${one.ticker}, contracts traded`,
            style: "columns",
            points: [...volumes].map(([ts, value]) => ({ ts, value })),
          },
        ]
      }
      case "ktrader_odds":
      case "kalshi_odds":
      case "blended_odds": {
        const { label, of } = ODDS[one.data]
        const points = (await odds("all"))
          .filter(({ ticker }) => ticker === one.ticker)
          .map((prediction) => {
            const value = prediction[of]
            return {
              ts: prediction.ts,
              value: value === null ? null : value * 100,
            }
          })
        return [
          {
            label: one.label ?? `${label} of YES`,
            style: one.style,
            points: thinned(points),
          },
        ]
      }
      case "bot_profit":
      case "bot_daily_profit": {
        const books = await equity(JSON.stringify([one.side, one.run ?? null]))
        const total = books.map(({ ts, pnl }) => ({
          ts,
          value: inDollars(pnl),
        }))
        return one.data === "bot_profit"
          ? [
              {
                label: one.label ?? `Profit ${RUN_WORDS[one.side]}`,
                style: "area",
                points: thinned(total),
              },
            ]
          : [
              {
                label: one.label ?? `Profit a day ${RUN_WORDS[one.side]}`,
                style: "columns",
                points: dailyChanges(total, newYorkDayStart),
              },
            ]
      }
    }
  }

  try {
    const panes = await Promise.all(
      asked.panes.map(async ({ series, levels }, index) => ({
        unit: units[index] ?? "index",
        series: (await Promise.all(series.map(draw))).flatMap((lines, place) =>
          // The three lines of a band are one thing and share a colour.
          lines.map((line): ChartSeries => ({
            ...line,
            hue: huesOf(series)[place] ?? "main",
          }))
        ),
        // Where a reading counts as high or low by custom.
        levels:
          levels.length === 0 && series[0]?.data === "bitcoin_rsi"
            ? [
                { value: 70, label: "High" },
                { value: 30, label: "Low" },
              ]
            : levels,
      }))
    )
    const isEmpty = panes.every(({ series }) =>
      series.every((one) =>
        one.style === "candles"
          ? one.bars.length === 0
          : one.points.length === 0
      )
    )
    if (isEmpty)
      return no(
        404,
        "no_data",
        "There is nothing to draw for this time. Check the ticker, or go further back."
      )
    return yes({
      title: asked.title,
      note: asked.note ?? null,
      panes,
      sources: [...sources],
      ts: now,
    })
  } catch (error) {
    if (error instanceof Missing) return no(409, "no_data", error.message)
    throw error
  }
}
