/**
 * The hour of a ladder rule, replayed as one market. How an order fills is tested in
 * `replay.test.ts`: here a test holds the hour to it.
 */
import { describe, expect, it } from "vitest"

import type { BacktestTrade, LadderHour, MarketBars } from "../backtest"
import { feePerContract } from "../fees"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import { WHOLE_CENTS } from "../ticks"
import { bitcoinDays } from "../testing/bitcoin-days"
import { CENT, CONTRACT, PRICE_ONE } from "../units"
import { ladderHours, withWindowStrikes } from "./ladder-hour"
import { replayMarket, startMarket } from "./replay"
import type { ReplaySettings } from "./replay"
import { barsFrom, CLOSE, OPEN } from "./testing"

const MINUTE = 60_000
const HOUR = `BTC ${CLOSE}`

/** What is on offer at the end of a minute: YES at `ask` cents, and NO at 100 less `bid`. `odds` are those of YES, in cents. */
interface Offer {
  bid?: number
  ask?: number
  odds: number
}
/** Nobody asks for a price that the rule buys at. */
const NOTHING: Offer = { ask: 60, odds: 60 }
/** YES and NO at 99¢, as sure as said. */
const yes = (odds: number): Offer => ({ ask: 99, odds })
const no = (odds: number): Offer => ({ bid: 1, ask: 2, odds: 100 - odds })

/** A strike with these offers at the end of minutes 1 to 15 of the last quarter, by minute. */
function strike(
  n: number,
  offers: Readonly<Record<number, Offer>>,
  result: MarketBars["result"] = "yes"
): MarketBars {
  const all = Array.from({ length: 15 }, (_, bar) => offers[bar + 1] ?? NOTHING)
  return barsFrom(
    all.map(({ ask = 0, bid = Math.max(0, ask - 1) }) => [bid, ask]),
    {
      ticker: `STRIKE-${n}`,
      kind: "above",
      floorStrike: 50_000 + 100 * n,
      odds: Uint16Array.from(all, ({ odds }) => Math.round(odds * CENT)),
      result,
    }
  )
}
const hourOf = (...strikes: MarketBars[]): LadderHour => ({
  ...{ kind: "ladder", ticker: HOUR, openTs: OPEN, closeTs: CLOSE },
  stepMs: MINUTE,
  strikes,
})

const settings = (
  rule: Rule,
  changes: Partial<ReplaySettings> = {}
): ReplaySettings => ({
  rule,
  delayMs: BOT_REACTION.delayMs,
  fees: STANDARD_FEES,
  bands: WHOLE_CENTS,
  trust: [],
  isQuiet: () => false,
  ...changes,
})
const replay = (
  hour: LadderHour,
  rule = LADDER_ABOVE_98,
  changes: Partial<ReplaySettings> = {}
) => replayMarket(hour, settings(rule, changes))

/** The minute at whose end a trade was decided. */
const minuteOf = ({ entryTs }: BacktestTrade, openTs = OPEN): number =>
  (entryTs - BOT_REACTION.delayMs - openTs) / MINUTE

/** Made-up hours, as a test makes them out of saved days. */
const HOURS = bitcoinDays({ seed: 7, days: 20, levels: 20 }).flatMap(
  ({ windows, hourly }) =>
    ladderHours(withWindowStrikes(hourly, windows), "nightly")
)

describe("an hour as one market", () => {
  it("is bought once: the first minute in which a strike passes, and there the one with the most left", () => {
    const { trades, missed, unfilled } = replay(
      hourOf(
        strike(0, { 3: yes(99.5), 4: yes(99.9) }),
        strike(1, { 3: yes(99.8), 5: yes(99.9) }, "no"),
        strike(2, { 3: no(99.6) }, "no")
      )
    )
    expect(trades).toHaveLength(1)
    expect(trades[0]).toMatchObject({
      ticker: "STRIKE-1",
      market: HOUR,
      side: "yes",
      entryTs: OPEN + 3 * MINUTE + BOT_REACTION.delayMs,
      entryPrice: 9_900,
      // The result of its own strike, and not of its neighbors.
      exitPrice: 0,
      exit: "result",
      exitTs: CLOSE,
      qty: CONTRACT,
    })
    expect([missed, unfilled]).toEqual([0, 0])
  })

  it("is looked at when minutes 1 to 13 end, and at no other time", () => {
    const bought = Array.from({ length: 15 }, (_, i) => i + 1).filter(
      (minute) =>
        replay(hourOf(strike(0, { [minute]: yes(99.8) }), strike(1, {}))).trades
          .length === 1
    )
    expect(bought).toEqual(Array.from({ length: 13 }, (_, i) => i + 1))
  })

  it("is over with an order that found its price gone, whatever comes later", () => {
    const hour = hourOf(
      // Nobody sells any more a minute later.
      strike(0, { 2: yes(99.8), 3: { bid: 99, odds: 99.9 } }),
      strike(1, { 6: yes(99.8) })
    )
    expect(replay(hour)).toMatchObject({ trades: [{ ticker: "STRIKE-0" }] })
    expect(
      replay(hour, LADDER_ABOVE_98, { gone: "by the next bar" })
    ).toMatchObject({ trades: [], missed: 1 })
  })

  it("goes on after a look that the money did not pay for", () => {
    const hour = hourOf(
      strike(0, { 2: yes(99.8) }),
      strike(1, { 3: yes(99.7) })
    )
    const asked: string[] = []
    const { trades } = replay(hour, LADDER_ABOVE_98, {
      fit: ({ ticker, qty }, ts) => {
        asked.push(ticker)
        return ts <= OPEN + 2 * MINUTE ? 0 : qty
      },
    })
    expect(asked).toEqual(["STRIKE-0", "STRIKE-1"])
    expect(trades).toMatchObject([{ ticker: "STRIKE-1" }])
  })

  it("counts the orders on all strikes together, and pays each by its own result", () => {
    const rule: Rule = { ...LADDER_ABOVE_98, maxEntries: 3 }
    const { trades } = replay(
      hourOf(
        strike(0, { 2: yes(99.8), 6: yes(99.8) }),
        strike(1, { 4: no(99.7) }, "no"),
        strike(2, { 8: yes(99.9) }, "no")
      ),
      rule
    )
    // Two orders on the first strike are one trade there. The fourth order, on the last strike, never goes out.
    expect(
      trades.map(({ ticker, side, qty, exitPrice }) => [
        ...[ticker, side, qty / CONTRACT, exitPrice],
      ])
    ).toEqual([
      ["STRIKE-0", "yes", 2, PRICE_ONE],
      ["STRIKE-1", "no", 1, PRICE_ONE],
    ])
    expect(new Set(trades.map(({ market }) => market))).toEqual(new Set([HOUR]))
  })

  it("shows what is held on every strike, and which order is out on which", () => {
    const steps = startMarket(
      hourOf(strike(0, {}), strike(1, { 2: yes(99.8) })),
      settings(LADDER_ABOVE_98)
    )
    const held = (): number[] => steps.positions().map(({ qty }) => qty)
    expect(held()).toEqual([0, 0])
    steps.step()
    expect(steps.nextTs()).toBe(OPEN + 2 * MINUTE)
    steps.step()
    expect(steps.entries()).toMatchObject([{ ticker: "STRIKE-1" }])
    expect(steps.nextTs()).toBe(OPEN + 2 * MINUTE + BOT_REACTION.delayMs)
    steps.step()
    expect(held()).toEqual([0, CONTRACT])
    expect(steps.entries()).toEqual([])
    expect(steps.fills()).toMatchObject([
      { ticker: "STRIKE-1", book: "bid", price: 9_900, qty: CONTRACT },
    ])
    while (steps.nextTs() !== null) steps.step()
    expect(held()).toEqual([0, 0])
  })
})

describe("on made-up hours", () => {
  /**
   * The rule in plain words, in the way of the study that it comes from: of all sides
   * offered above 98¢ and up to 99.8¢ at the end of a minute the one with the most left,
   * a quarter of a cent at least, and the first minute that has one.
   */
  function byHand({ strikes }: LadderHour) {
    for (let minute = 1; minute <= 13; minute++) {
      const sides = (["yes", "no"] as const).flatMap((side) =>
        strikes.flatMap(({ ticker, bid, ask, odds }) => {
          const [b = 0, a = 0, o = 0] = [bid, ask, odds].map(
            (column) => column[minute - 1]
          )
          const price = side === "yes" ? a : b > 0 ? PRICE_ONE - b : 0
          const worth = side === "yes" ? o : PRICE_ONE - o
          const left =
            worth - price - feePerContract(price, STANDARD_FEES, "taker")
          const isBought =
            o > 0 && price >= 9_810 && price <= 9_980 && left >= 25
          return isBought ? [{ minute, ticker, side, price, left }] : []
        })
      )
      const [best] = sides.sort((a, b) => b.left - a.left)
      if (best) return best
    }
    return null
  }

  it("buys the strike, the side, and the minute that the rule names in plain words", () => {
    const found = HOURS.map((hour) => {
      const [trade, ...more] = replay(hour).trades
      expect(more).toEqual([])
      return trade
        ? {
            ...{ minute: minuteOf(trade, hour.openTs), ticker: trade.ticker },
            ...{ side: trade.side, price: trade.entryPrice },
          }
        : null
    })
    const wanted = HOURS.map((hour) => {
      const best = byHand(hour)
      if (!best) return null
      const { left: _, ...bought } = best
      return bought
    })
    expect(found).toEqual(wanted)
    const bought = wanted.filter((one) => one !== null)
    expect(bought.length).toBeGreaterThan(100)
    expect(bought.length).toBeLessThan(HOURS.length)
    expect(new Set(bought.map(({ side }) => side)).size).toBe(2)
    expect(new Set(bought.map(({ minute }) => minute)).size).toBeGreaterThan(8)
  })

  it.each<ReplaySettings["gone"]>([undefined, "by the next bar"])(
    "fills an order as the replay of the contract itself does (gone: %s)",
    (gone) => {
      const alone: Rule = { ...LADDER_ABOVE_98, market: "above" }
      const seen = { trades: 0, missed: 0 }
      for (const hour of HOURS)
        for (const bars of hour.strikes) {
          const one = replay({ ...hour, strikes: [bars] }, undefined, { gone })
          const { trades, ...rest } = replayMarket(
            bars,
            settings(alone, { gone })
          )
          expect(one).toEqual({
            ...rest,
            trades: trades.map((trade) => ({ ...trade, market: hour.ticker })),
          })
          seen.trades += trades.length
          seen.missed += rest.missed
        }
      // An order that found its price gone makes no trade.
      expect(seen.trades + seen.missed).toBeGreaterThan(100)
      expect(seen.missed > 0).toBe(gone !== undefined)
    }
  )
})
