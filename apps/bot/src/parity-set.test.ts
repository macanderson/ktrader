/**
 * Several strategies in one account: the real trader against `runSetBacktest`. The same
 * strategy sends the same orders to the hundredth of a contract, and the account ends
 * with the same money to the last unit of the books. So the scores of a set are those of
 * what the bot does with it. Made-up markets only.
 *
 * `parity.test.ts` holds one strategy to its backtest. It also says what no test here proves.
 */
import type { AccountSettings } from "@ktrader/core"
import { DEFAULT_EDGE } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import type { SetPart } from "./testing/replay-backtest"
import {
  accountWith,
  fillsOf,
  linesOf,
  runSetBoth,
} from "./testing/replay-compare"
import type { SetBoth } from "./testing/replay-compare"
import { madeUpDays } from "./testing/replay-markets"
import type { Days } from "./testing/replay-markets"

const LONG = 240_000

const ruleOf = (id: string) => {
  const version = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!version) throw new Error(`No version ${id}.`)
  return version.rule
}
/** Both buy in turns. They go by different odds, so on one market they often want different sides. */
const EVERY_PRICE = ruleOf("learned-odds@2")
const FAVORITES = ruleOf("learned-odds@10")

const first = madeUpDays({ seed: 1, windows: 24 })
/** The same hours of another series. Our odds were good there until this day, and now they are wrong. */
const second = ((): Days => {
  const [good, bad] = [0.65, 0.2].map((right) =>
    madeUpDays({ seed: 2, windows: 24, right }).all.map((market) => ({
      ...market,
      ticker: market.ticker.replace("TEST", "OTHER"),
    }))
  )
  if (!good || !bad) throw new Error("There are no days.")
  const traded = bad.slice(-first.traded.length)
  return { all: [...good.slice(0, -traded.length), ...traded], traded }
})()

/** One series on which the nightly odds were good until this day and are wrong now. The other odds stay good. */
const halfWrong = ((): Days => {
  const [good, bad] = [0.65, 0.1].map((right) =>
    madeUpDays({ seed: 4, windows: 32, right })
  )
  if (!good || !bad) throw new Error("There are no days.")
  const traded = good.traded.map((market, i) => ({
    ...market,
    nightly: bad.traded[i]?.nightly,
  }))
  return { all: [...good.all.slice(0, -traded.length), ...traded], traded }
})()

/** Half of the Kelly stake. The tests count as five orders, so a few trades move a stake by a lot. */
const halfKelly = (start: number): AccountSettings => {
  const settings = accountWith({ kind: "kelly", fraction: 0.5 }, start)
  const edge = { ...DEFAULT_EDGE, follows: true, priorOrders: 5 }
  return { ...settings, money: { ...settings.money, edge } }
}

const run = (parts: readonly SetPart[], settings: AccountSettings) =>
  runSetBoth(parts, settings, { between: "line" })

function expectSame({ backtest, bot }: SetBoth): void {
  expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
  expect(fillsOf(bot.orders)).toEqual(fillsOf(backtest.orders))
  expect(bot.end).toBe(backtest.account.end)
  // And this is the account that `runSetBacktest` shows.
  expect(backtest.result.account).toEqual(backtest.account)
}

/** How many orders each strategy sent. */
const sentBy = ({ bot }: SetBoth): Record<string, number> => {
  const sent: Record<string, number> = {}
  for (const { leg = "" } of bot.orders) sent[leg] = (sent[leg] ?? 0) + 1
  return sent
}

it(
  "sends the same orders for two strategies on one market, also when they take both sides of it",
  async () => {
    const both = await run(
      [
        { id: "all", rule: EVERY_PRICE, days: first, share: 1 },
        { id: "fav", rule: FAVORITES, days: first, share: 0.5, grows: true },
      ],
      halfKelly(100)
    )
    expectSame(both)
    // One stake is for both, so the second buys little where the first one is already.
    expect(sentBy(both)).toEqual({ all: 54, fav: 7 })
    const sidesOf = new Map<string, Set<string>>()
    for (const { leg, ticker, book } of both.bot.orders)
      sidesOf.set(
        ticker,
        new Set([...(sidesOf.get(ticker) ?? []), `${leg} ${book}`])
      )
    const against = [...sidesOf.values()].filter(
      (sides) =>
        (sides.has("all bid") && sides.has("fav ask")) ||
        (sides.has("all ask") && sides.has("fav bid"))
    )
    expect(against).toHaveLength(5)
  },
  LONG
)

it(
  "sends the same orders for one rule on two series, each with its own share and its own measured edge",
  async () => {
    const both = await run(
      [
        { id: "one", rule: FAVORITES, days: first, share: 0.25, grows: true },
        { id: "two", rule: FAVORITES, days: second, share: 1 },
      ],
      halfKelly(100)
    )
    expectSame(both)
    expect(sentBy(both)).toEqual({ one: 21, two: 9 })
    // The first one earns and grows from a quarter to a whole stake. The second one loses its edge, and its stake.
    expect(both.backtest.account.parts).toMatchObject([
      { lastShare: 1, edge: { lowest: 0.25 } },
      { lastShare: 0, edge: { lowest: 0 } },
    ])
  },
  LONG
)

it(
  "sends the same hundredths for a strategy that fell to nothing, also where another one holds the same side",
  async () => {
    const both = await run(
      [
        { id: "all", rule: EVERY_PRICE, days: halfWrong, share: 1 },
        { id: "fav", rule: FAVORITES, days: halfWrong, share: 1 },
      ],
      halfKelly(100)
    )
    expectSame(both)
    expect(both.backtest.account.parts).toMatchObject([
      { lastShare: 1 },
      { lastShare: 0, edge: { lowest: 0 } },
    ])
    const holds = new Set<string>()
    let besides = 0
    for (const { leg, ticker, book, qty, filledQty } of both.bot.orders) {
      const side = `${ticker} ${book}`
      if (leg === "fav" && qty === 1 && holds.has(side)) besides++
      if (leg === "all" && filledQty > 0) holds.add(side)
    }
    expect(besides).toBe(2)
  },
  LONG
)

it(
  "cuts and leaves out the same orders where the strategies want more than the cash pays for",
  async () => {
    const both = await run(
      [
        { id: "all", rule: EVERY_PRICE, days: first, share: 1 },
        { id: "fav", rule: FAVORITES, days: first, share: 0.5 },
        { id: "two", rule: EVERY_PRICE, days: second, share: 1 },
      ],
      accountWith({ kind: "contracts", contracts: 40 }, 100)
    )
    expectSame(both)
    expect(sentBy(both)).toEqual({ all: 52, fav: 3, two: 62 })
    expect(both.backtest.account).toMatchObject({ trimmed: 33, skipped: 285 })
  },
  LONG
)
