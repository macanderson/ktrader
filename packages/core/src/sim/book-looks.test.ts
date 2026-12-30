/**
 * What the orders of an account buy of a look at an order book (`AccountSettings.offers`):
 * which orders are held to one, who shares it, and what becomes of that in an account of
 * another size. `apps/bot/src/parity-book.test.ts` holds the same orders to those of the bot.
 *
 * YES costs 50¢ and NO 52¢ in nearly every market here, and each rule wants a fixed number of
 * contracts, so that only the book makes an order smaller.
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
import { dayBook, runSetAccount } from "./account"
import type { Sized } from "./account"
import { leftOf, sizeAt } from "./order-scaling"
import type { BookLook, Scaling } from "./order-scaling"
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
  const account = runSetAccount({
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
  return { orders, account }
}

describe("one look at a book", () => {
  it("is shared by all strategies that buy that side at that moment, and the first finds all of it", () => {
    const twice = turns({ maxEntries: 2 })
    const { orders, account } = play([twice, twice], wants(100, 150))
    expect(orders).toEqual([
      [0, 60, "yes", 100],
      [1, 60, "yes", 50],
      [0, 120, "yes", 100],
      [1, 120, "yes", 50],
    ])
    expect(account).toMatchObject({ orders: 4, cutToBook: 2, unstaked: 0 })
  })

  it("leaves nothing for a strategy whose turn comes after it is used up", () => {
    const { orders, account } = play([YES, YES], wants(100, 60))
    // The second one asks again a minute later, as it does in the bot. By then the book offers something again.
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
      Array.from({ length: 900 }, (): Row => [48, 50]),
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

describe("an order that is held to the book", () => {
  it("is so with all of it, also with the part that sets off what is held", () => {
    // The odds turn after three purchases. The bot buys 10 NO then, which set off 10 of the 30 YES.
    const turned = market({}, (minute) => (minute < 4 ? 60 : 35))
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
  /** Wants so many hundredths, and as many more as the account is larger. */
  const growing = (raw: number, behind?: Scaling["behind"]): Scaling => ({
    ...{ raw, least: 1, most: Infinity, cap: Infinity, cash: 1e6, floor: 1 },
    ...(behind && { behind }),
  })
  /** Three orders for so many hundredths each, at a look that offers three times as many. */
  const threeOf = (qty: number): { look: BookLook; all: Scaling[] } => {
    const look: BookLook = { ts: 0, offer: 3 * qty, takers: [] }
    const all = [0, 1, 2].map((place) => {
      const behind = place > 0 ? { look, ahead: place, share: 1 } : undefined
      const scaling = { ...growing(qty, behind), cap: 3 * qty }
      look.takers.push({ place, clientId: "1", qty, scaling })
      return scaling
    })
    return { look, all }
  }
  const { look, all } = threeOf(1_000)
  const sizes = (scale: number) => all.map((one) => sizeAt(one, scale))

  it("buy together no more than it offered", () => {
    expect(leftOf(look)).toBe(0)
    expect(sizes(0.5)).toEqual([500, 500, 500])
    expect(sizes(1)).toEqual([1_000, 1_000, 1_000])
    expect(sizes(1.25)).toEqual([1_250, 1_250, 500])
    expect(sizes(2)).toEqual([2_000, 1_000, 0])
    expect(sizes(10)).toEqual([3_000, 0, 0])
  })

  it.each([
    ["few contracts", 10],
    ["many", 1_000],
  ])("make of a day with %s what the look allows", (_, qty) => {
    const book = dayBook(1)
    // Each of the three made a dollar.
    for (const [part, scaling] of threeOf(qty).all.entries()) {
      const order: Sized = { stake: 5 * DOLLAR, scaling }
      book.add(0, DOLLAR, [order], { part, fees: 0 })
    }
    const [day] = book.outcomes(100 * DOLLAR)
    const made = (scale: number): number =>
      ((day?.(scale * 100 * DOLLAR) ?? 0) - scale * 100 * DOLLAR) / DOLLAR
    expect(made(0.1)).toBeCloseTo(0.3, 1)
    expect(made(0.5)).toBeCloseTo(1.5, 1)
    expect(made(1)).toBeCloseTo(3, 1)
    for (const scale of [2, 10, 1_000, 1e9])
      expect(made(scale)).toBeCloseTo(3, 1)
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
    // It asks in the first minute only, so that the second one cannot come back a minute later.
    const once = turns({
      maxEntries: 1,
      filters: { ...EVERY_TURN.filters, secondsLeft: { min: 840, max: 840 } },
    })
    /** A contract that wins makes 48.25¢ after its fee. */
    const most = 100 * DOLLAR + 90 * 500 * 482_500
    const { kScores } = play([once, once], account, winning).account
    // The account grows from orders of a hundred contracts until the look is all that it buys.
    expect(kScores?.middle).toBeGreaterThan(0.8 * most)
    expect(kScores?.high).toBeLessThanOrEqual(most)
  })
})
