/**
 * Made-up days of Bitcoin for tests, as the history job saves them: the 15-minute windows
 * and the price levels of every hour, on one path of the price. So the window that closes
 * with an hour has the same index, minute by minute, as the levels of that hour.
 *
 * None of it is market data. Whoever quotes the contracts and whoever makes the odds each
 * have their own idea of how far Bitcoin moves in an hour, and both are a little wrong. So
 * the strategies of the catalog find trades here, and win some and lose some.
 */
import type { MarketBars } from "../backtest"
import type { MarketKind } from "../market"
import { normCdf } from "../math/normal"
import { fairValue } from "../pricing/fair-value"
import {
  FINE_TAILS,
  snapDown,
  snapUp,
  tickDown,
  tickUp,
  WHOLE_CENTS,
} from "../ticks"
import { CENT, PRICE_ONE } from "../units"
import { createRandom } from "./random"

const MINUTE = 60_000
const MINUTES_A_DAY = 1_440
/** One standard deviation of a minute on an ordinary day, as a share of the price. */
const ORDINARY = 0.45 / Math.sqrt(365 * MINUTES_A_DAY)
/** Minutes before its open that a contract knows. */
const BEFORE = 30
/** Steps inside a minute, so that prices touch more than where the minutes end. */
const STEPS = 3

/** One UTC day, each list in the order of the closes. */
export interface BitcoinDay {
  /** The day of `btc-15m`. */
  windows: MarketBars[]
  /** The day of `btc-hourly`: for each hour its levels, the lowest one first. */
  hourly: MarketBars[]
}

export interface BitcoinDaysOptions {
  seed: number
  days: number
  /** Midnight UTC of the first day. */
  firstDay?: number
  /** Levels of each hour, `gap` dollars apart, around the price at its open. */
  levels?: number
  gap?: number
}

/** How far the price moves in a minute of one hour, and what others take it for. Shares of the price. */
interface Hour {
  moves: number
  /** Whoever quotes the contracts. */
  quoted: number
  /** The fixed numbers behind our odds, and the nightly ones. */
  fixed: number
  nightly: number
}

export function bitcoinDays({
  seed,
  days,
  firstDay = Date.UTC(2026, 9, 5),
  levels = 10,
  gap = 100,
}: BitcoinDaysOptions): BitcoinDay[] {
  const random = createRandom(seed)
  const minutes = days * MINUTES_A_DAY
  const hours = Array.from({ length: days * 24 }, (): Hour => {
    const moves = ORDINARY * Math.exp(0.35 * random.normal())
    return {
      moves,
      quoted: moves * (0.85 + 0.5 * random.uniform()),
      fixed: moves * (0.8 + 0.4 * random.uniform()),
      nightly: moves * (0.9 + 0.2 * random.uniform()),
    }
  })
  /** The price at the end of each minute, and the lowest and the highest in it. The first `BEFORE + 15` lie before the first day. */
  const first = BEFORE + 15
  const [close, low, high] = [0, 1, 2].map(
    () => new Float64Array(first + minutes)
  ) as [Float64Array, Float64Array, Float64Array]
  let price = 50_000
  for (let i = 0; i < close.length; i++) {
    const sd = hours[Math.max(0, Math.floor((i - first) / 60))]?.moves ?? 0
    const steps = Array.from({ length: STEPS }, () => {
      price *= Math.exp((sd / Math.sqrt(STEPS)) * random.normal())
      return price
    })
    close[i] = price
    low[i] = Math.min(...steps)
    high[i] = Math.max(...steps)
  }
  /** The price at the end of the minute before this one of the days. */
  const priceAt = (minute: number): number => close[first + minute - 1] ?? 0

  /** The contract that opens with this minute of the days. */
  function contract(
    kind: Extract<MarketKind, "updown" | "above">,
    ticker: string,
    minute: number,
    length: number,
    floorStrike: number
  ): MarketBars {
    const hour = hours[Math.floor(minute / 60)]
    if (!hour) throw new Error("This minute is not on the made-up days.")
    const openTs = firstDay + minute * MINUTE
    const closeTs = openTs + length * MINUTE
    const index = close.slice(first + minute, first + minute + length)
    const bands = kind === "updown" ? FINE_TAILS : WHOLE_CENTS
    const prices = (): Uint16Array => new Uint16Array(length)
    const [bid, ask, lowest, highest] = [prices(), prices(), prices(), prices()]
    const chance = (at: number, left: number): number =>
      PRICE_ONE *
      (left > 0
        ? normCdf(Math.log(at / floorStrike) / (hour.quoted * Math.sqrt(left)))
        : Number(at >= floorStrike))
    for (let bar = 0; bar < length; bar++) {
      const left = length - bar - 1
      const at = first + minute + bar
      const middle = chance(close[at] ?? 0, left)
      const under = snapDown(middle, bands) ?? 0
      const over = tickUp(under, bands)
      // Two steps lie between bid and ask where a step is a tenth of a cent.
      const isTenth = over !== null && over - under < CENT
      bid[bar] = under
      ask[bar] = (isTenth ? tickUp(over, bands) : over) ?? 0
      const [least, most] = [low, high].map((column) =>
        chance(column[at] ?? 0, left + 0.5)
      ) as [number, number]
      lowest[bar] = snapDown(least, bands) ?? tickUp(0, bands) ?? 0
      highest[bar] = snapUp(most, bands) ?? tickDown(PRICE_ONE, bands) ?? 0
    }
    /** Our odds at the end of each minute but the last, as `pastForecasts` keeps them. */
    const odds = (sd: number): Uint16Array =>
      Uint16Array.from(index, (mean, bar) => {
        const left = length - bar - 1
        const fair = fairValue(
          {
            ...{ ticker, kind, closeTs, floorStrike, capStrike: null },
            floorInclusive: kind === "updown",
          },
          { ts: closeTs, closeTs, mean, sd: mean * sd * Math.sqrt(left) }
        )
        return left === 0 || !fair
          ? 0
          : Math.min(
              PRICE_ONE - 1,
              Math.max(1, Math.round(fair.yes * PRICE_ONE))
            )
      })
    const lastMove = Math.log(priceAt(minute) / priceAt(minute - 15))
    const forecast = (sd: number) => ({
      odds: odds(sd),
      expectedMove: sd * Math.sqrt(length),
      lastWindowSd: kind === "updown" ? lastMove / (sd * Math.sqrt(15)) : null,
    })
    return {
      ticker,
      kind,
      openTs,
      closeTs,
      floorStrike,
      capStrike: null,
      result: (index.at(-1) ?? 0) >= floorStrike ? "yes" : "no",
      stepMs: MINUTE,
      bid,
      ask,
      low: lowest,
      high: highest,
      bigNet: Float32Array.from(index, () => 1_500 * random.normal()),
      index,
      history: close.slice(first + minute - BEFORE - 1, first + minute),
      ...forecast(hour.fixed),
      nightly: forecast(hour.nightly),
    }
  }

  return Array.from({ length: days }, (_, day) => ({
    windows: Array.from({ length: MINUTES_A_DAY / 15 }, (_, slot) => {
      const minute = day * MINUTES_A_DAY + slot * 15
      const strike = Math.round(priceAt(minute) * 100) / 100
      return contract("updown", `WINDOW-${minute}`, minute, 15, strike)
    }),
    hourly: Array.from({ length: 24 }, (_, hour) => {
      const minute = day * MINUTES_A_DAY + hour * 60
      const middle = Math.round(priceAt(minute) / gap) * gap
      return Array.from({ length: levels }, (_, level) => {
        // Kalshi writes "50,000 or above" as a level of 49,999.99.
        const strike = middle + (level - (levels - 1) / 2) * gap - 0.01
        const name = `LEVEL-${minute}-T${strike.toFixed(2)}`
        return contract("above", name, minute, 60, strike)
      })
    }).flat(),
  }))
}
