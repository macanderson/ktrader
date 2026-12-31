/**
 * What the orders of an account buy of a look at an order book (`AccountSettings.offers`):
 * which orders are held to one, who shares it, and what becomes of that in an account of
 * another size. `apps/bot/src/parity-book.test.ts` holds the same orders to those of the bot.
 *
 * YES costs 50¢ and NO 52¢ in nearly every market here, and in `moving` ones a cent more in
 * every second minute. Each rule wants a fixed number of contracts, so that only the book makes
 * an order smaller.
 */
import { describe, expect, it } from "vitest"

import type { AccountSettings } from "../account"
import type { MarketBars } from "../backtest"
import { trustOn } from "../learning/trust"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION, HAND_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { FINE_TAILS } from "../ticks"
import { CONTRACT, DOLLAR } from "../units"
import { playSetAccount } from "./account"
import { startMarket } from "./replay"
import { barsFrom, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const SECOND = 1_000
const DAY = 86_400_000

const ODDS = { kind: "edge", minEdge: 1, odds: "model" } as const
/** Buys the side that our own odds put at least a cent above its price, in every minute from the first to the thirteenth. */
const EVERY_TURN: Rule = { ...EVERY_MINUTE, entry: ODDS }
const turns = (changes: Partial<Rule>): Rule => ({ ...EVERY_TURN, ...changes })
/** Buy once, one minute after the open or as soon as so many seconds are left. */
const YES = ruleWith()
const no = (secondsLeft = 900): Rule =>
  ruleWith({
    entry: { kind: "always", side: "no" },
    filters: { secondsLeft: { min: 0, max: secondsLeft } },
  })

/** Fifteen minutes with our odds at 60% for YES, or what `odds` says for each minute. */
const market = (
  changes: Partial<MarketBars> = {},
  odds: (minute: number) => number = () => 60
): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, (): Row => [48, 50]),
    {
      odds: Uint16Array.from({ length: 15 }, (_, bar) => 100 * odds(bar + 1)),
      ...changes,
    }
  )

const priced = (cents: (bar: number) => number): Uint16Array =>
  Uint16Array.from({ length: 15 }, (_, bar) => 100 * cents(bar))
/** YES at these prices, and the bids for it two cents below. */
const at = (ask: (bar: number) => number): Partial<MarketBars> => ({
  ask: priced(ask),
  bid: priced((bar) => ask(bar) - 2),
})
/** The price is another one every minute, so nothing that was taken is missing at the next look. */
const moving = (odds?: (minute: number) => number): MarketBars =>
  market(
    at((bar) => 50 + (bar % 2)),
    odds
  )

/** An account that wants so many contracts each time, with looks at the book that all offered `offers`. */
const wants = (
  contracts: number,
  offers: number,
  changes: Partial<AccountSettings["money"]> = {}
): AccountSettings => ({
  start: 5_000 * DOLLAR,
  money: {
    sizing: { kind: "contracts", contracts },
    minTrade: 0,
    maxTrade: null,
    ...changes,
  },
  mostContracts: null,
  offers: { TEST: [offers * CONTRACT] },
})

/** Trades these rules in one account on the same markets, and writes down every order that goes out. */
function play(
  rules: readonly Rule[],
  settings: AccountSettings,
  markets: readonly MarketBars[] = [market()],
  delayMs = BOT_REACTION.delayMs
) {
  const orders: [part: number, second: number, side: string, qty: number][] = []
  const last = markets.at(-1)
  const { result: account, days } = playSetAccount({
    parts: rules.map((rule, part) => ({
      rule,
      share: 1,
      markets,
      fees: STANDARD_FEES,
      start: (one, { sizeOf, fit }) =>
        startMarket(one, {
          rule,
          delayMs,
          fees: STANDARD_FEES,
          bands: FINE_TAILS,
          trust: trustOn([], OPEN),
          isQuiet: () => false,
          sizeOf,
          fit(order, ts, ...more) {
            const qty = fit(order, ts, ...more)
            const side = order.book === "bid" ? "yes" : "no"
            if (qty > 0)
              orders.push([
                part,
                (ts - one.openTs) / SECOND,
                side,
                qty / CONTRACT,
              ])
            return qty
          },
        }),
    })),
    from: OPEN,
    to: last?.closeTs ?? OPEN,
    settings,
    seed: 1,
    basis: {
      ...{ from: OPEN, to: last?.closeTs ?? OPEN },
      ...{ trades: 1, tradingDays: 1, net: 1, margin: 1 },
      ...{ tradesADay: 1, lately: 1, isLocked: false },
    },
  })
  return { orders, account, days }
}

describe("one look at a book", () => {
  it("is shared by all strategies that buy that side at that moment, and the first finds all of it", () => {
    const twice = turns({ maxEntries: 2 })
    const { orders, account } = play([twice, twice], wants(100, 150), [
      moving(),
    ])
    expect(orders).toEqual([
      [0, 60, "yes", 100],
      [1, 60, "yes", 50],
      [0, 120, "yes", 100],
      [1, 120, "yes", 50],
    ])
    expect(account).toMatchObject({ orders: 4, cutToBook: 2, unstaked: 0 })
  })

  it("leaves nothing for a strategy whose turn comes after it is used up", () => {
    const { orders, account } = play([YES, YES], wants(100, 60), [moving()])
    // The second one asks again a minute later, as it does in the bot. By then there is another price.
    expect(orders).toEqual([
      [0, 60, "yes", 60],
      [1, 120, "yes", 60],
    ])
    expect(account).toMatchObject({ skipped: 0, unstaked: 0, trimmed: 0 })
  })

  it("is another one for the other side of the contract", () => {
    const { orders } = play([YES, no()], wants(100, 10))
    expect(orders).toEqual([
      [0, 60, "yes", 10],
      [1, 60, "no", 10],
    ])
  })

  it("is used by what a strategy sells, too", () => {
    // Three minutes after the open the first one sells its 10 YES to the bids that a buyer of NO takes.
    const sells = ruleWith({ exit: { after: 120 } })
    const { orders } = play([sells, no(720)], wants(10, 15))
    expect(orders).toEqual([
      [0, 60, "yes", 10],
      [0, 180, "no", 10],
      [1, 180, "no", 5],
    ])
  })

  it("is without what an earlier order takes that is still on its way", () => {
    const seconds = barsFrom(
      Array.from({ length: 900 }, (_, bar): Row => {
        const ask = bar < 108 ? 50 : 51
        return [ask - 2, ask]
      }),
      { stepMs: SECOND }
    )
    const from = (secondsLeft: number): Rule =>
      ruleWith({ filters: { secondsLeft: { min: 0, max: secondsLeft } } })
    // An order by hand takes six seconds. One second after the first the book still shows what it will take.
    const { orders } = play(
      [from(800), from(799), from(790)],
      wants(10, 12),
      [seconds],
      HAND_REACTION.delayMs
    )
    expect(orders).toEqual([
      [0, 100, "yes", 10],
      [1, 101, "yes", 2],
      [2, 110, "yes", 10],
    ])
  })
})

describe("what an order took from a book", () => {
  const five = turns({ maxEntries: 5 })
  const boughtAt = (ask: (bar: number) => number, offers = 25) =>
    play([five], wants(10, offers), [market(at(ask))]).orders.map(
      ([, second, , qty]) => [second, qty]
    )

  it("is gone for as long as the price stays", () => {
    // Later turns ask again every minute, and find nothing.
    expect(boughtAt(() => 50)).toEqual([
      [60, 10],
      [120, 10],
      [180, 5],
    ])
  })

  it.each([
    // An order for 50¢ gets it at 50¢, and one that may pay 51¢ pays that at 50.5¢.
    [50.25, 0],
    [50.5, 1],
  ])(
    "is gone for as long as the book shows %s¢, which no order can pay to the letter",
    (cents, maxSlippage) => {
      const rule = { ...five, order: { kind: "take", maxSlippage } } as const
      const { orders } = play([rule], wants(10, 25), [market(at(() => cents))])
      expect(orders.map(([, second, , qty]) => [second, qty])).toEqual([
        [60, 10],
        [120, 10],
        [180, 5],
      ])
    }
  )

  /** Another price for one minute, from the fourth on, and 50¢ in all others. */
  const left = (other: number) => (bar: number) => (bar === 3 ? other : 50)

  it("no longer counts once the best price was a worse one", () => {
    expect(boughtAt(left(51))).toEqual([
      [60, 10],
      [120, 10],
      [180, 5],
      [240, 10],
      [300, 10],
    ])
  })

  it("stays gone behind a better price, which has contracts of its own", () => {
    expect(boughtAt(left(49))).toEqual([
      [60, 10],
      [120, 10],
      [180, 5],
      [240, 10],
    ])
  })

  it("is gone at the worse of two prices that take turns, and never at the better one", () => {
    // 50¢ and 49¢, minute by minute. The book shows 50¢ all the time, and 49¢ is a new price each time.
    const prices = market(at((bar) => (bar % 2 === 0 ? 50 : 49)))
    const { orders } = play([turns({ maxEntries: 7 })], wants(10, 25), [prices])
    expect(orders.map(([, second, , qty]) => [second, qty])).toEqual([
      [60, 10],
      [120, 10],
      [180, 10],
      [240, 10],
      [300, 5],
      [360, 10],
      [480, 10],
    ])
  })

  it("is missing from what the next look shows, however much that is", () => {
    const settings = wants(100, 0)
    const offers = { TEST: [40, 60, 90].map((size) => size * CONTRACT) }
    const { orders } = play([turns({})], { ...settings, offers })
    // The largest look is all that a price that stays ever gives.
    expect(orders.length).toBeGreaterThan(1)
    expect(orders.reduce((sum, [, , , qty]) => sum + qty, 0)).toBe(90)
  })

  it("is nothing when the order found its price gone", () => {
    // The first order arrives six seconds late, when YES costs 53¢ already. The second one is sent at that price.
    const seconds = barsFrom(
      Array.from({ length: 900 }, (_, bar): Row => {
        const ask = bar < 102 ? 50 : 53
        return [ask - 2, ask]
      }),
      { stepMs: SECOND }
    )
    const from = (secondsLeft: number): Rule =>
      ruleWith({
        filters: { secondsLeft: { min: secondsLeft, max: secondsLeft } },
      })
    const { orders, account } = play(
      [from(800), from(790)],
      wants(10, 10),
      [seconds],
      HAND_REACTION.delayMs
    )
    expect(orders).toEqual([
      [0, 100, "yes", 10],
      [1, 110, "yes", 10],
    ])
    expect(account.trades).toBe(1)
  })

  it("is gone in an account of another size, too", () => {
    const start = 100 * DOLLAR
    const { days } = play([five], {
      ...wants(1, 25, { sizing: { kind: "percent", percent: 5 } }),
      start,
    })
    // Every contract makes 48.25¢ after its fee of 1.75¢.
    for (const scale of [10, 1_000, 1e6])
      expect(days.again(0, scale * start) / DOLLAR).toBeCloseTo(25 * 0.4825, 2)
  })
})

describe("an order that is held to the book", () => {
  it("is so with all of it, also with the part that sets off what is held", () => {
    // The odds turn after three purchases. The bot buys 10 NO then, which set off 10 of the 30 YES.
    const turned = moving((minute) => (minute < 4 ? 60 : 35))
    const { orders, account } = play(
      [turns({ maxEntries: 4 })],
      wants(100, 10),
      [turned]
    )
    expect(orders).toEqual([
      [0, 60, "yes", 10],
      [0, 120, "yes", 10],
      [0, 180, "yes", 10],
      [0, 240, "no", 10],
    ])
    expect(account.trades).toBe(1)
  })

  describe("in a turn that bids first", () => {
    const bids = turns({
      every: 120,
      maxEntries: 1,
      order: { kind: "take", maxSlippage: 0, bidFirst: 60 },
    })
    /** Somebody sells at 47¢ in the minute after the bid at 48¢ went out, or nobody does. */
    const dips = (isHit: boolean): MarketBars =>
      market({
        low: Uint16Array.from({ length: 15 }, () => (isHit ? 4_700 : 0)),
        high: Uint16Array.from({ length: 15 }, () => (isHit ? 5_000 : 0)),
      })

    it("is so once for the whole turn, so nothing is left to buy after a bid that filled", () => {
      const { orders, account } = play([bids], wants(100, 10), [dips(true)])
      expect(orders).toEqual([[0, 60, "yes", 10]])
      expect(account).toMatchObject({ orders: 1, cutToBook: 1 })
    })

    it("buys at once what the turn wanted when the bid did not fill, and no more", () => {
      const { orders } = play([bids], wants(100, 10), [dips(false)])
      expect(orders.map(([, , side, qty]) => [side, qty])).toEqual([
        ["yes", 10],
        ["yes", 10],
      ])
    })

    it("buys what the others left of the look by then", () => {
      // Bids take nothing, so each turn can still have its 20 of the 25. The third one finds none.
      const settings = wants(20, 25)
      const { orders, account, days } = play([bids, bids, bids], settings, [
        dips(false),
      ])
      expect(orders).toEqual([
        [0, 60, "yes", 20],
        [1, 60, "yes", 20],
        [2, 60, "yes", 20],
        [0, 120.25, "yes", 20],
        [1, 120.25, "yes", 5],
      ])
      // The third one had the money. No order of it bought anything, so it is in no count.
      expect(account).toMatchObject({ orders: 2, cutToBook: 1 })
      expect(account).toMatchObject({ skipped: 0, unstaked: 0, trimmed: 0 })
      const { start } = settings
      expect(days.again(0, start)).toBe(account.end - start)
    })

    it("buys together no more than the look in an account of another size", () => {
      const start = 100 * DOLLAR
      const sizing = { kind: "percent", percent: 5 } as const
      const settings = { ...wants(1, 25, { sizing }), start }
      const { orders, days } = play([bids, bids], settings, [dips(false)])
      expect(orders).toHaveLength(4)
      // Every contract makes 48.25¢ after its fee of 1.75¢. The second one finds what the first one leaves.
      for (const scale of [2, 10, 1_000, 1e6])
        expect(days.again(0, scale * start) / DOLLAR).toBeCloseTo(
          25 * 0.4825,
          2
        )
    })
  })

  it("goes out with what the book offers, also below the smallest trade", () => {
    const tenDollars = { minTrade: 10 * DOLLAR }
    expect(play([YES], wants(100, 5, tenDollars)).orders).toEqual([
      [0, 60, "yes", 5],
    ])
    // What the largest order leaves is held to the smallest trade, as before.
    const settings = { ...wants(100, 50, tenDollars), mostContracts: 5 }
    expect(play([YES], settings).orders).toEqual([])
  })
})

describe("an order that waits for somebody", () => {
  const WAITS = ruleWith({
    order: { kind: "wait", offset: 0, cancelAfter: 120, cancelOnMove: null },
  })
  const dips = Array.from({ length: 30 }, (_, day) =>
    market({
      ticker: `TEST-${day}`,
      openTs: OPEN + day * DAY,
      low: new Uint16Array(15).fill(4_700),
      high: new Uint16Array(15).fill(5_000),
    })
  )

  it("takes nothing from a book, so it keeps its size", () => {
    const { orders, account } = play([WAITS], wants(100, 10), dips.slice(0, 1))
    expect(orders).toEqual([[0, 60, "yes", 100]])
    expect(account.orders).toBe(1)
    expect(account).not.toHaveProperty("cutToBook")
  })

  it("leaves the book to the strategies after it", () => {
    const { orders } = play([WAITS, YES], wants(100, 10), dips.slice(0, 1))
    expect(orders).toEqual([
      [0, 60, "yes", 100],
      [1, 60, "yes", 10],
    ])
  })

  it("lets no projection say that every order was held to a look", () => {
    const looksOf = (...rules: Rule[]) =>
      play(rules, wants(100, 10), dips).account.kScores?.basis?.looks
    expect(looksOf(YES)).toBe(1)
    expect(looksOf(WAITS)).toBeNull()
    expect(looksOf(YES, WAITS)).toBeNull()
  })
})

describe("orders that share a look, in an account of another size", () => {
  /** Asks in the first minute only, so that it cannot come back a minute later. */
  const FIRST = turns({
    maxEntries: 1,
    filters: { ...EVERY_TURN.filters, secondsLeft: { min: 840, max: 840 } },
  })
  /** A contract that wins makes 48.25¢ after its fee of 1.75¢. */
  const WIN = 482_500
  const START = 1_000 * DOLLAR

  it.each([
    ["few contracts", 0.1],
    ["many", 100],
  ])("buy together no more than it offered, with %s", (_, qty) => {
    // Three strategies each put the money for `qty` contracts into a trade, at a look that offers three times as many.
    const percent = (100 * qty * 517_500) / START
    const { orders, days } = play([FIRST, FIRST, FIRST], {
      ...wants(1, 3 * qty, { sizing: { kind: "percent", percent } }),
      start: START,
    })
    expect(orders.map(([part, second]) => [part, second])).toEqual([
      [0, 60],
      [1, 60],
      [2, 60],
    ])
    for (const [, , side, size] of orders) {
      expect(side).toBe("yes")
      expect(size).toBeCloseTo(qty, 1)
    }
    const [day] = days.outcomes(START)
    for (const [scale, contracts] of [
      [0.1, 0.3],
      [0.5, 1.5],
      [1, 3],
      // The third one finds what the other two leave, then the second one what the first leaves.
      [1.25, 3],
      [2, 3],
      [10, 3],
      [1e6, 3],
    ] as const) {
      const worth = scale * START
      const made = contracts * qty * WIN
      // Rounding takes up to a hundredth of a contract from each of the three.
      const off = 3 * 0.01 * WIN + 300
      expect(Math.abs(days.again(0, worth) - made)).toBeLessThanOrEqual(off)
      const read = (day?.(worth) ?? 0) - worth
      expect(Math.abs(read - made)).toBeLessThanOrEqual(off + 0.01 * made)
    }
  })

  it("make no more of the days that are drawn again than one of them alone", () => {
    const winning = Array.from({ length: 30 }, (_, day) =>
      market({ ticker: `TEST-${day}`, openTs: OPEN + day * DAY })
    )
    const account: AccountSettings = {
      ...wants(1, 500),
      money: {
        sizing: { kind: "percent", percent: 50 },
        minTrade: 0,
        maxTrade: null,
      },
      start: 100 * DOLLAR,
    }
    const most = 100 * DOLLAR + 90 * 500 * WIN
    const { kScores } = play([FIRST, FIRST], account, winning).account
    // The account grows from orders of a hundred contracts until the look is all that it buys.
    expect(kScores?.middle).toBeGreaterThan(0.8 * most)
    expect(kScores?.high).toBeLessThanOrEqual(most)
  })
})
