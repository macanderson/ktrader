/**
 * What the page would have said about finished markets at the time: our own odds,
 * and how far the coin was expected to move. Rules that trade on them can then be
 * tested on the past, and the learner can see how good they were.
 */
import type { MarketBars } from "../backtest"
import type { MarketSpec } from "../market"
import { isTradingMinute } from "../trading-hours"
import type { TradingHours } from "../trading-hours"
import { PRICE_ONE } from "../units"
import type { Price } from "../units"
import { fairValue } from "./fair-value"
import { addReading, createWindow, forecastAverage } from "./settlement"
import {
  addMinute,
  createVolatility,
  HISTORY_MINUTES,
  isOutdated,
  moveBefore,
  returnVariance,
} from "./volatility"
import { modelOn, nightAt } from "./nightly"
import type { ModelNight } from "./nightly"
import type { MinuteClose, Volatility } from "./volatility"
import { coinOf, modelOf } from "./volatility-coins"
import type { CoinModel } from "./volatility-coins"

export type PastMarket = Pick<
  MarketBars,
  "kind" | "openTs" | "closeTs" | "floorStrike" | "capStrike" | "stepMs"
> &
  Pick<MarketSpec, "decimals" | "coin"> & {
    /** The index at the end of each bar, 0 where unknown. */
    index: ArrayLike<number>
  }

export type PastForecasts = Pick<
  MarketBars,
  "odds" | "expectedMove" | "lastWindowSd"
>

/** The open (bar -1), or the end of a bar, in one of the markets. */
interface Moment {
  ts: number
  market: number
  bar: number
}

/**
 * `minutes` are oldest first and start at least a day before the first market.
 * What is later than a moment has no influence on what was said then.
 *
 * One call is about one coin: `minutes` are that coin's, and its numbers make the
 * forecast. The coin is the first market's. A market about another coin gets no
 * odds, and neither does a coin that has no numbers: `modelProblem` says that in
 * words for whoever asked.
 *
 * With `nights` (oldest first) every moment is judged with the numbers of its own
 * night instead of the coin's fixed ones. Before the first of them there are none.
 *
 * `tradingHours` are the coin's: `minutes` that are no trading time are not looked at, as
 * a live price never keeps them (`createCoinPrice`).
 */
export function pastForecasts(
  markets: readonly PastMarket[],
  minutes: readonly MinuteClose[],
  nights?: readonly ModelNight[],
  tradingHours: TradingHours = "always"
): PastForecasts[] {
  const forecasts = markets.map(({ index }): PastForecasts => ({
    odds: new Uint16Array(index.length),
    expectedMove: null,
    lastWindowSd: null,
  }))
  const windows = markets.map(({ closeTs }) => createWindow(closeTs))
  const coin = markets[0] && coinOf(markets[0])
  const model = coin === undefined ? null : modelOf(coin)
  if (!model) return forecasts
  const traded = minutes.filter(({ ts }) => isTradingMinute(tradingHours, ts))
  const volatilityAt = replayVolatility(traded, model, nights, tradingHours)
  const closes = new Map(traded.map(({ ts, close }) => [ts, close]))
  const closeAt = (ts: number): number | undefined => closes.get(ts)

  const moments = markets.flatMap(
    ({ index, openTs, closeTs, stepMs }, market) =>
      Array.from({ length: index.length + 1 }, (_, i): Moment => {
        return { ts: openTs + i * stepMs, market, bar: i - 1 }
      }).filter(({ ts }) => ts < closeTs)
  )
  for (const { ts, market, bar } of moments.sort((a, b) => a.ts - b.ts)) {
    const past = markets[market]
    const before = windows[market]
    const said = forecasts[market]
    if (!past || !before || !said || coinOf(past) !== coin) continue
    const volatility = volatilityAt(ts)
    if (bar < 0) {
      if (!volatility) continue
      said.expectedMove = Math.sqrt(
        returnVariance(volatility, ts, past.closeTs)
      )
      if (past.kind === "updown")
        said.lastWindowSd = moveBefore(volatility, ts, closeAt)
      continue
    }
    const value = past.index[bar] ?? 0
    const window = addReading(before, { ts, value, source: "official" })
    windows[market] = window
    const forecast =
      volatility && value > 0 ? forecastAverage(window, volatility) : null
    const fair =
      forecast &&
      fairValue(
        { ...past, ticker: "", floorInclusive: past.kind !== "above" },
        forecast
      )
    if (fair) said.odds[bar] = toPrice(fair.yes)
  }
  return forecasts
}

/** Even a sure thing stays a price, because 0 stands for no odds. */
const toPrice = (odds: number): Price =>
  Math.min(PRICE_ONE - 1, Math.max(1, Math.round(odds * PRICE_ONE)))

/** The forecast as it was at `ts`, null when it was out of date. Ask in order of time. */
function replayVolatility(
  minutes: readonly MinuteClose[],
  model: CoinModel,
  nights: readonly ModelNight[] | undefined,
  tradingHours: TradingHours
): (ts: number) => Volatility | null {
  let known = 0
  let volatility: Volatility | null = null
  let night: ModelNight | null = null
  let numbers: CoinModel | null = nights ? null : model
  return (ts) => {
    const before = known
    const holds = nights ? nightAt(nights, ts) : null
    const isNew = holds !== night
    if (isNew) {
      night = holds
      numbers = holds && modelOn(model, holds)
      // The moves in its memory were divided by the old rhythm.
      volatility = null
    }
    for (
      let next = minutes[known];
      next && next.ts <= ts;
      next = minutes[++known]
    )
      volatility = volatility && addMinute(volatility, next)
    // At the start, with new numbers, and after a hole in the history.
    if (numbers && (known > before || isNew))
      volatility ??= createVolatility(
        minutes.slice(Math.max(0, known - 2 * HISTORY_MINUTES), known),
        numbers,
        tradingHours
      )
    return volatility && !isOutdated(volatility, ts) ? volatility : null
  }
}
