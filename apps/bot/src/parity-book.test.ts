/**
 * The real trader against the backtest where the order book offers less than the strategies
 * want. Same orders to the hundredth of a contract, same money to the last unit of the books.
 * In the backtest every look at a book showed `DEPTH` (`AccountSettings.offers`), and so many
 * are at every price of the bot's exchange. On both sides what an order took is gone for as
 * long as the book shows its price: nobody fills it up again. Made-up markets only.
 *
 * `packages/core/src/sim/book-looks.test.ts` has the cases of the backtest one by one.
 */
import type { AccountSettings, MarketBars, Rule } from "@ktrader/core"
import { CENT, CONTRACT } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import type { BuyOrder, SetPart } from "./testing/replay-backtest"
import {
  accountWith,
  filled,
  fillsOf,
  linesOf,
  runBoth,
  runSetBoth,
} from "./testing/replay-compare"
import { madeUpDays, MINUTE } from "./testing/replay-markets"
import type { Days } from "./testing/replay-markets"

const LONG = 240_000
const DEPTH = 25

const ruleOf = (id: string) => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`No version ${id}.`)
  return version.rule
}
/**
 * Both buy in turns. They go by different odds, so on one market they often want different sides.
 * No rule here pays more than the price it saw. One that does goes on to the prices behind the
 * best one at the exchange, and no backtest knows how much is there.
 */
const EVERY_PRICE = ruleOf("learned-odds@2")
const FAVORITES: Rule = {
  ...ruleOf("learned-odds@10"),
  order: EVERY_PRICE.order,
}
/** The same as the first, and every turn waits at the best bid for five seconds first. */
const BIDS: Rule = {
  ...EVERY_PRICE,
  order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
}

const days = madeUpDays({ seed: 1, windows: 24 })
/** As a real one, a book shows the prices behind its best one, too. */
const book = { depth: DEPTH, levels: 99 } as const
const feed = { between: "line", ...book } as const
/** The first minutes of a market in which its price stays. */
const STILL = 5
/** The same markets with a price that stays for the first minutes, but for so many cents that it is off after `OFF_AT` of them. */
const OFF_AT = 3
const stillBut = (cents: number): Days => {
  const stand = (column: Uint16Array): Uint16Array =>
    column.map((price, bar) =>
      bar < STILL
        ? (column[0] ?? 0) + (bar === OFF_AT - 1 ? cents * CENT : 0)
        : price
    )
  const hold = (one: MarketBars): MarketBars => ({
    ...one,
    bid: stand(one.bid),
    ask: stand(one.ask),
  })
  return { all: days.all.map(hold), traded: days.traded.map(hold) }
}
const still = stillBut(0)
const held = (settings: AccountSettings): AccountSettings => ({
  ...settings,
  offers: { TEST: [DEPTH * CONTRACT] },
})

const expectSame = (
  bot: { orders: readonly BuyOrder[]; end: number },
  backtest: { orders: readonly BuyOrder[]; account: { end: number } }
): void => {
  expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
  expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
  expect(bot.end).toBe(backtest.account.end)
}

/** How much each order got while the price stood still, by market and side. */
function boughtWhileStill(
  { traded }: Days,
  orders: readonly BuyOrder[]
): number[][] {
  const bought = new Map<string, number[]>()
  const opens = new Map(traded.map(({ ticker, openTs }) => [ticker, openTs]))
  for (const { ticker, ts, book, filledQty } of orders) {
    const minute = (ts - (opens.get(ticker) ?? 0)) / MINUTE
    if (minute >= STILL + 1) continue
    const look = `${ticker} ${book}`
    bought.set(look, [...(bought.get(look) ?? []), filledQty / CONTRACT])
  }
  return [...bought.values()]
}

/** What each side of a market was asked for at each moment, in contracts. */
const askedOf = (orders: readonly BuyOrder[]): number[] => {
  const asked = new Map<string, number>()
  for (const { ticker, ts, book, qty } of orders) {
    const look = `${ticker} ${ts} ${book}`
    asked.set(look, (asked.get(look) ?? 0) + qty / CONTRACT)
  }
  return [...asked.values()]
}

it(
  "sends the same orders of one strategy whose stakes are larger than a look",
  async () => {
    const { backtest, bot } = await runBoth(
      days,
      EVERY_PRICE,
      held(accountWith({ kind: "kelly", fraction: 0.5 }, 300)),
      feed
    )
    expectSame(bot, backtest)
    expect(backtest.account.cutToBook).toBeGreaterThan(10)
  },
  LONG
)

it(
  "buys what the best price offers once and no more while that price stays, as the backtest does",
  async () => {
    const { backtest, bot } = await runBoth(
      still,
      EVERY_PRICE,
      held(accountWith({ kind: "contracts", contracts: 10 }, 300)),
      feed
    )
    expectSame(bot, backtest)
    const bought = boughtWhileStill(still, bot.orders)
    // Turns of 10, 10 and the 5 that are left, and then none.
    expect(bought).toContainEqual([10, 10, 5])
    const sums = bought.map((all) => all.reduce((sum, qty) => sum + qty, 0))
    expect(Math.max(...sums)).toBe(DEPTH)
  },
  LONG
)

it.each([
  // YES is a cent cheaper for a minute. The book goes on showing its old price behind that, without what was taken there.
  ["better", -1, [10, 10, 10, 5]],
  // YES is a cent dearer. The book no longer shows the old price, and when it is back it is a new one.
  ["worse", 1, [10, 10, 10, 10, 10]],
])(
  "knows as the backtest does what it took at a price that was left for a %s one and came back",
  async (_, cents, turns) => {
    const days = stillBut(cents)
    const { backtest, bot } = await runBoth(
      days,
      EVERY_PRICE,
      held(accountWith({ kind: "contracts", contracts: 10 }, 300)),
      book
    )
    expectSame(bot, backtest)
    expect(boughtWhileStill(days, bot.orders)).toContainEqual(turns)
  },
  LONG
)

it(
  "sends the same orders of a set, which buys no more of a look than one strategy alone",
  async () => {
    const parts: SetPart[] = [
      { id: "all", rule: EVERY_PRICE, days, share: 0.5 },
      { id: "fav", rule: FAVORITES, days, share: 1 },
      { id: "again", rule: EVERY_PRICE, days, share: 0.5 },
    ]
    const { backtest, bot } = await runSetBoth(
      parts,
      held(accountWith({ kind: "contracts", contracts: 40 }, 1_000)),
      feed
    )
    expectSame(bot, backtest)
    expect(backtest.result.account).toEqual(backtest.account)
    expect(backtest.account.cutToBook).toBeGreaterThan(10)
    const asked = askedOf(bot.orders)
    expect(Math.max(...asked)).toBe(DEPTH)
    // The last one wants 20, and finds what the first one with its 20 leaves.
    const again = bot.orders.filter(({ leg }) => leg === "again")
    expect(again.map(({ qty }) => qty / CONTRACT)).toContain(DEPTH - 20)
    // The second one wants 40. Where the account holds more than a look on the other side, all of its order is held to the look too.
    const holds = new Map<string, number>()
    const against: number[] = []
    for (const { leg, ticker, book, qty, filledQty } of bot.orders) {
      const before = holds.get(ticker) ?? 0
      const sign = book === "bid" ? 1 : -1
      if (leg === "fav" && before * sign < -DEPTH * CONTRACT)
        against.push(qty / CONTRACT)
      holds.set(ticker, before + sign * filledQty)
    }
    expect(against).toContain(DEPTH)
  },
  LONG
)

it(
  "buys together no more than a look when two strategies bid first, and the second gets what the first leaves",
  async () => {
    const part = { rule: BIDS, days, share: 0.5 }
    const { backtest, bot } = await runSetBoth(
      [
        { id: "one", ...part },
        { id: "two", ...part },
      ],
      held(accountWith({ kind: "contracts", contracts: 40 }, 1_000)),
      book
    )
    /** What each order got. The bot asks for all that its turn wanted and the exchange gives it the rest of the book, so the sizes that they ask for differ. */
    const got = (orders: readonly BuyOrder[]) =>
      filled(orders).map(({ leg, ticker, ts, book, filledQty, filledAt }) => ({
        ...{ leg, ticker, book, filledAt, minute: Math.floor(ts / MINUTE) },
        contracts: filledQty / CONTRACT,
      }))
    expect(got(bot.orders)).toEqual(got(backtest.orders))
    expect(bot.end).toBe(backtest.account.end)
    const taken = got(bot.orders).filter(({ leg }) => leg === "two")
    // Each wants 20 of the 25, and at the moment of the bids each can have them.
    expect(taken.map(({ contracts }) => contracts)).toContain(DEPTH - 20)
    expect(Math.max(...taken.map(({ contracts }) => contracts))).toBe(
      DEPTH - 20
    )
  },
  LONG
)
