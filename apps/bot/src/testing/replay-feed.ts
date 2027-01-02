/**
 * Turns finished markets into the events that the bot hears from the hub: the list
 * of contracts, prices with their depth, trades, the Bitcoin index and results. Each
 * event carries the moment it arrives, so a test can make some of them late.
 */
import type {
  BookLevel,
  LiveEvent,
  MarketBars,
  MarketSpec,
  Price,
  Quote,
} from "@ktrader/core"
import { CENT, CONTRACT, PRICE_ONE } from "@ktrader/core"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { FINE_TAILS, snapDown, snapUp, WHOLE_CENTS } from "@ktrader/core/ticks"

import { MINUTE, SECOND } from "./replay-markets"

/** One event and when the bot hears it. */
export interface Arrival {
  at: number
  event: LiveEvent
}

export interface FeedOptions {
  /**
   * What the price does between two bars. `hold`: it stays until the next bar ends, so
   * the bot sees exactly what the backtest sees. `line`: it goes there in a straight
   * line. `jump`: a second later it is where the next bar ends, which is the hard case
   * of a backtest (`ReplaySettings.gone`) for a bot that is a second late.
   */
  between?: "hold" | "line" | "jump"
  /** Contracts on offer at the best price. The paper exchange and the backtest count what an order took of them as gone for as long as the book shows that price. */
  depth?: number
  /** How many prices each side of an order book shows, a cent apart and each with `depth`. One, unless it says more. */
  levels?: number
  /** From a market's close to its result. The backtest has it at once. */
  resultAfterMs?: number | ((market: MarketBars) => number)
}

/** The levels of an hour share an event: their name without the strike. Every other contract here is an event of its own. */
const eventOf = ({ ticker }: Pick<MarketBars, "ticker">): string =>
  ticker.replace(/-T[\d.]+$/, "")

/** Settled contracts stay on the list this long. */
const LINGER = 2 * MINUTE
/** Events come every second this long before and after a full minute, and every five seconds in between. That keeps a day short. */
const BUSY_BEFORE = 12 * SECOND
const BUSY_AFTER = 8 * SECOND
const QUIET_STEP = 5

export const specOf = (
  market: MarketBars,
  status: MarketSpec["status"]
): MarketSpec => ({
  ticker: market.ticker,
  eventTicker: eventOf(market),
  seriesTicker: seriesOf(market),
  kind: market.kind,
  title: market.ticker,
  label: market.ticker,
  openTs: market.openTs,
  closeTs: market.closeTs,
  floorStrike: market.floorStrike,
  capStrike: market.capStrike,
  floorInclusive: market.kind !== "above",
  bands: market.kind === "updown" ? FINE_TAILS : WHOLE_CENTS,
  fees: STANDARD_FEES,
  shard: 0,
  status,
  result: null,
  settledAt: null,
  ...(market.decimals !== undefined && { decimals: market.decimals }),
  ...(market.coin !== undefined && { coin: market.coin }),
  ...(status === "settled" &&
    (typeof market.result === "number"
      ? { payout: market.result }
      : { result: market.result })),
})

export const seriesOf = ({ ticker }: Pick<MarketBars, "ticker">): string =>
  ticker.split("-")[0] ?? ticker

/** The price of one side at `ts`. Null when nobody is there, or before the first bar has ended. */
export function priceAt(
  market: MarketBars,
  side: "bid" | "ask",
  ts: number,
  between: NonNullable<FeedOptions["between"]>
): Price | null {
  const { openTs, stepMs } = market
  const column = market[side]
  const bar = Math.floor((ts - openTs) / stepMs) - 1
  if (bar < 0) return null
  const from = column[bar] ?? 0
  // From the end of the bar, as the backtest counts it, so that both round a half the same way.
  const passed = (ts - openTs - (bar + 1) * stepMs) / stepMs
  if (between === "hold" || passed === 0 || bar + 1 >= column.length)
    return from === 0 ? null : from
  if (between === "jump") return column[bar + 1] || null
  const worst = side === "bid" ? 0 : PRICE_ONE
  const start = from || worst
  const price = start + ((column[bar + 1] || worst) - start) * passed
  const { bands } = specOf(market, "open")
  const [down, up] = [snapDown(price, bands), snapUp(price, bands)]
  if (down === null || up === null) return null
  if (price - down === up - price) return side === "ask" ? up : down
  return price - down < up - price ? down : up
}

/** What the hub sends about these markets, in the order it arrives. */
export function feedOf(
  markets: readonly MarketBars[],
  {
    between = "hold",
    depth = 100_000,
    levels = 1,
    resultAfterMs = 0,
  }: FeedOptions = {}
): Arrival[] {
  const arrivals: Arrival[] = []
  const say = (at: number, event: LiveEvent): void => {
    arrivals.push({ at, event })
  }
  const [first] = markets
  if (!first) return []
  const qty = depth * CONTRACT
  /** The levels of one side, from the best one on: `step` leads to the next. */
  const levelsFrom = (best: Price | null, step: number): BookLevel[] =>
    best === null
      ? []
      : Array.from({ length: levels }, (_, n) => best + n * step)
          .filter((price) => price > 0 && price < PRICE_ONE)
          .map((price) => ({ price, qty }))
  const settledAt = (market: MarketBars): number =>
    market.closeTs +
    (typeof resultAfterMs === "number" ? resultAfterMs : resultAfterMs(market))
  const start = markets.reduce((ts, one) => Math.min(ts, one.openTs), Infinity)
  const end = markets.reduce((ts, one) => Math.max(ts, settledAt(one)), start)

  say(start, { type: "hello", mode: "socket", now: start, lifetimeMs: 1e12 })
  const changes = new Set(
    markets.flatMap((one) => [
      one.openTs,
      one.closeTs,
      settledAt(one),
      settledAt(one) + LINGER,
    ])
  )
  for (const ts of changes)
    say(ts, {
      type: "markets",
      markets: markets.flatMap((one) =>
        ts < one.openTs || ts >= settledAt(one) + LINGER
          ? []
          : [
              specOf(
                one,
                ts < one.closeTs
                  ? "open"
                  : ts < settledAt(one)
                    ? "closed"
                    : "settled"
              ),
            ]
      ),
    })

  for (let ts = start; ts <= end + SECOND; ts += SECOND) {
    const into = ts % MINUTE
    const isBusy = into <= BUSY_AFTER || into >= MINUTE - BUSY_BEFORE
    if (!isBusy && (ts / SECOND) % QUIET_STEP !== 0) continue
    const open = markets.filter(
      ({ openTs, closeTs }) => openTs < ts && ts < closeTs
    )
    // Any reading will do: the odds come from the bars (`replay-odds.ts`).
    const [one = first] = open
    const bar = Math.floor((ts - one.openTs) / one.stepMs) - 1
    const value = one.index[Math.max(0, bar)] ?? one.floorStrike
    say(ts, {
      type: "index",
      tick: { ts, value, source: "official" },
      // An engine takes the readings of its own coin only, and one that names no coin is Bitcoin's.
      ...(one.coin !== undefined && { coin: one.coin }),
    })
    const quotes = open.flatMap((market): Quote[] => {
      if (ts < market.openTs + market.stepMs) return []
      const bid = priceAt(market, "bid", ts, between)
      const ask = priceAt(market, "ask", ts, between)
      return [
        {
          ticker: market.ticker,
          ts,
          bid,
          bidQty: bid === null ? 0 : qty,
          ask,
          askQty: ask === null ? 0 : qty,
          last: null,
        },
      ]
    })
    if (quotes.length === 0) continue
    say(ts, { type: "quotes", quotes })
    for (const { ticker, bid, ask } of quotes) {
      // The hub tells the prices of an hour's levels and not their order books.
      if (eventOf({ ticker }) !== ticker) continue
      say(ts, {
        type: "book",
        book: {
          ticker,
          ts,
          bids: levelsFrom(bid, -CENT),
          asks: levelsFrom(ask, CENT),
        },
      })
    }
  }

  // Somebody traded at the lowest and at the highest price of every bar, halfway through it.
  let prints = 0
  for (const { ticker, openTs, stepMs, low, high } of markets)
    low.forEach((lowest, bar) => {
      const ts = openTs + (bar + 0.5) * stepMs
      const trades = [
        { price: lowest, taker: "no" as const },
        { price: high[bar] ?? 0, taker: "yes" as const },
      ].filter(({ price }) => price > 0)
      if (trades.length === 0) return
      say(ts, {
        type: "prints",
        prints: trades.map((trade) => ({
          ...trade,
          id: `print-${++prints}`,
          ticker,
          ts,
          qty,
          block: false,
        })),
      })
    })
  return inOrder(arrivals)
}

/** First to arrive first. Events of the same moment keep their order. */
export const inOrder = (arrivals: readonly Arrival[]): Arrival[] =>
  arrivals.toSorted((a, b) => a.at - b.at)
