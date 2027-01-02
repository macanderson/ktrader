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
  Money,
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
import { sideOf } from "../../app/bot/side"
import { BITCOIN, coinOf } from "@ktrader/kalshi/coins"
import { loadRecentJournal } from "@ktrader/live/jobs/readers"
import {
  isSealedSpec,
  isSealedTicker,
  needsSpec,
  SEALED_WORDS,
} from "@ktrader/live/jobs/seal"

import { type BotTools, readHistory } from "../../app/api/bot/service"
import type { Answer } from "../http"
import { NO_SIGNALS } from "../storage"

import { Missing } from "./chart-missing"
import { nameOfBot } from "./figure-trades"
import { drawFigure } from "./figures"
import { type Context, no, yes } from "./handler"
import { inCents, inContracts, inDollars, NO_SUCH_COIN } from "./plain"

const MINUTE = 60_000
/** How far back each source goes, in minutes. */
const COIN_BACK = 1_560
const ODDS_BACK = 480
/** Kalshi gives candles of a minute or of an hour. */
const MINUTE_CANDLES_BACK = 2_880
/** More points than a screen has pixels say nothing more. */
const MOST_POINTS = 600

const UNITS: Record<SeriesAsked["data"], Unit> = {
  coin_price: "dollars",
  coin_average: "dollars",
  coin_exponential_average: "dollars",
  coin_bands: "dollars",
  coin_rsi: "index",
  coin_volatility: "percent",
  contract_price: "cents",
  contract_volume: "contracts",
  ktrader_odds: "cents",
  kalshi_odds: "cents",
  blended_odds: "cents",
  bot_profit: "profit",
  bot_daily_profit: "profit",
}
const pricedIn = (one: SeriesAsked): string | null =>
  "coin" in one ? one.coin : null

/** The unit of a pane, or null when its series do not belong on one scale. */
export function unitOf(series: readonly SeriesAsked[]): Unit | null {
  const [first] = series
  if (!first) return null
  // Two coins are both in dollars, and no scale fits them both.
  return series.every(
    (one) =>
      UNITS[one.data] === UNITS[first.data] &&
      (UNITS[one.data] !== "dollars" || pricedIn(one) === pricedIn(first))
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

/** "Profit on paper", or "Profit of Bitcoin hourly, paper": whose money it is stands in every name. */
const ofBot = (bot: BotTools): string =>
  bot.name !== undefined
    ? `of ${nameOfBot(bot)}`
    : sideOf(bot.viewer) === "real"
      ? "with real money"
      : "on paper"
const ODDS = {
  ktrader_odds: { label: "ktrader's odds", of: "model" },
  kalshi_odds: { label: "Kalshi's odds", of: "market" },
  blended_odds: { label: "Blended odds", of: "blended" },
} as const

const nameOf = (coin: string): string => coinOf(coin)?.name ?? coin
/** "Ethereum: " in front of a line. Bitcoin is what a line is about when it does not say. */
const named = (coin: string): string =>
  coin === BITCOIN.id ? "" : `${nameOf(coin)}: `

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

/** Whether a chart has nothing at all to show. */
const isBlank = (one: ChartSeries): boolean => {
  switch (one.style) {
    case "candles":
      return one.bars.length === 0
    case "line":
    case "steps":
    case "area":
    case "columns":
      return one.points.length === 0
    case "dots":
      return one.dots.length === 0
    case "bins":
      return one.bins.length === 0
    case "bars":
    case "joined":
      return one.values.every((value) => value === null)
    case "cells":
      return one.values.every((row) => row.every((value) => value === null))
  }
}

/** A chart over time has panes, and every other kind a figure. */
export async function buildChart(
  asked: ChartAsked,
  context: Context
): Promise<Answer<Chart>> {
  const { figure, panes } = asked
  if ((figure === undefined) === (panes.length === 0))
    return no(
      400,
      "bad_input",
      "Send either panes, for a chart over time, or figure, for the other kinds."
    )
  try {
    const sources = new Set<string>()
    const drawn =
      figure === undefined
        ? await drawPanes(asked, context, sources)
        : await drawFigure(figure, context.tools, sources)
    if (drawn.panes.every(({ series }) => series.every(isBlank)))
      return no(
        404,
        "no_data",
        figure === undefined
          ? "There is nothing to draw for this time. Check the ticker, or go further back."
          : "There is nothing to draw for this yet."
      )
    return yes({
      title: asked.title,
      note: asked.note ?? null,
      ...drawn,
      sources: [...sources],
      ts: context.tools.now(),
    })
  } catch (error) {
    if (error instanceof Missing)
      return error.isAsked
        ? no(400, "bad_input", error.message)
        : no(409, "no_data", error.message)
    throw error
  }
}

async function drawPanes(
  asked: ChartAsked,
  { tools }: Context,
  sources: Set<string>
): Promise<Pick<Chart, "panes" | "money">> {
  const now = tools.now()
  const units = asked.panes.map(({ series }) => unitOf(series))
  const odd = units.indexOf(null)
  if (odd !== -1)
    throw new Missing(
      `Pane ${odd + 1} mixes data that has no common scale. Give each its own pane.`,
      true
    )
  const barMinutes = asked.barMinutes ?? barMinutesFor(asked.minutes)
  const from = now - asked.minutes * MINUTE
  const money = new Set<Money>()

  const coinBars = once(async (id: string) => {
    const coin = coinOf(id)
    if (!coin) throw new Missing(NO_SUCH_COIN)
    const { closes, statuses } = await tools.history(now, coin)
    sources.add(
      `${coin.name}: the official index that Kalshi publishes, by the minute.`
    )
    if (asked.minutes > COIN_BACK)
      sources.add("The price of a coin goes back 26 hours here.")
    for (const { error } of statuses) if (error) sources.add(error)
    // A close belongs to the minute that ended with it.
    return barsOf(
      closes.map(({ ts, close }) => ({ ts: ts - 1, value: close })),
      barMinutes
    )
  })
  const candles = once(async (ticker: string) => {
    // The name of a series does not always say that its markets are short.
    if (needsSpec(ticker)) {
      const [market] = await tools.rest.markets({ tickers: [ticker] })
      if (!market || isSealedSpec(market.spec, now, "agent"))
        throw new Missing(
          market ? SEALED_WORDS : `Kalshi has no contract called ${ticker}.`
        )
    }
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
    const from = await tools.signals()
    if (!from) throw new Missing(NO_SIGNALS)
    const { entries } = await loadRecentJournal(
      from.store,
      now,
      "agent",
      Math.min(asked.minutes, ODDS_BACK)
    )
    return entries.map(({ prediction }) => prediction).reverse()
  })
  const equity = once(async (key: string) => {
    const [bot, run] = JSON.parse(key) as [string, string | null]
    const found = await tools.listedBot(bot)
    if (!found.ok) throw new Missing(found.refusal.error)
    const answer = await readHistory(found.value, {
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
    const words = ofBot(found.value)
    money.add(sideOf(found.value.viewer))
    sources.add(`Profit: the bot's own books ${words}, after fees.`)
    return { books: orders.equity, words }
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
    if ("ticker" in one && isSealedTicker(one.ticker, now, "agent"))
      throw new Missing(SEALED_WORDS)
    switch (one.data) {
      case "coin_price": {
        const bars = await coinBars(one.coin)
        const label = one.label ?? nameOf(one.coin)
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
      case "coin_average":
      case "coin_exponential_average":
      case "coin_rsi":
      case "coin_volatility": {
        const bars = await coinBars(one.coin)
        const closes = bars.map(({ close }) => close)
        const [name, values] = {
          coin_average: () =>
            ["Average", movingAverage(closes, one.bars)] as const,
          coin_exponential_average: () =>
            [
              "Exponential average",
              exponentialAverage(closes, one.bars),
            ] as const,
          coin_rsi: () => ["RSI", relativeStrength(closes, one.bars)] as const,
          coin_volatility: () =>
            [
              "Volatility a year",
              volatility(closes, one.bars, barMinutes),
            ] as const,
        }[one.data]()
        return [
          {
            label: one.label ?? `${named(one.coin)}${name}, ${one.bars} bars`,
            style: one.style,
            points: onBars(bars, values),
          },
        ]
      }
      case "coin_bands": {
        const bars = await coinBars(one.coin)
        const { middle, upper, lower } = bands(
          bars.map(({ close }) => close),
          one.bars,
          one.widths
        )
        const label = one.label ?? `${named(one.coin)}Band, ${one.bars} bars`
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
        const { books, words } = await equity(
          JSON.stringify([one.bot, one.run ?? null])
        )
        const total = books.map(({ ts, pnl }) => ({
          ts,
          value: inDollars(pnl),
        }))
        return one.data === "bot_profit"
          ? [
              {
                label: one.label ?? `Profit ${words}`,
                style: "area",
                points: thinned(total),
              },
            ]
          : [
              {
                label: one.label ?? `Profit a day ${words}`,
                style: "columns",
                points: dailyChanges(total, newYorkDayStart),
              },
            ]
      }
    }
  }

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
        levels.length === 0 && series[0]?.data === "coin_rsi"
          ? [
              { value: 70, label: "High" },
              { value: 30, label: "Low" },
            ]
          : levels,
    }))
  )
  return { panes, ...(money.size > 0 && { money: [...money] }) }
}
