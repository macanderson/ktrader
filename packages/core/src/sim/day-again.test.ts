/**
 * Holds a day of a test that is traded again in an account of another size (`tradeDay`) to
 * the same day traded there by the account itself (`playSetAccount`), and the range and the
 * K scores to really trading the days that they draw.
 *
 * The tally of the edge is off here: a day keeps the share of the stake that it had in its
 * test, and a run that starts on that day has none yet. Each case has one size of look, because
 * another run draws other looks.
 */
import { describe, expect, it } from "vitest"

import type { AccountSettings } from "../account"
import type { MarketBars, TestMarket } from "../backtest"
import { trustOn } from "../learning/trust"
import { createRandom } from "../math/random"
import type { MoneySizing } from "../money"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { FINE_TAILS } from "../ticks"
import { CONTRACT, DOLLAR } from "../units"
import { drawDays, playSetAccount, rangeOf } from "./account"
import type { SetAccountInput } from "./account"
import { KSCORE_DAYS, kScoresOf } from "./k-scores"
import { startMarket } from "./replay"
import { barsFrom, ladderHour, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const QUARTER = 900_000
const DAY = 86_400_000

const ODDS = { kind: "edge", minEdge: 1, odds: "model" } as const
const EVERY_TURN: Rule = { ...EVERY_MINUTE, entry: ODDS }
const turns = (changes: Partial<Rule>): Rule => ({ ...EVERY_TURN, ...changes })
const ONCE = ruleWith({ entry: ODDS })
/** Bids for so short a time that no bar ends before it is over: no bid ever trades here. */
const BIDS = turns({ order: { kind: "take", maxSlippage: 10, bidFirst: 5 } })
const PERCENT = { sizing: { kind: "percent", percent: 2 } } as const

/** Markets of one day whose price walks at random, with odds that know a little of the result. */
function walk(day: number, count = 24): MarketBars[] {
  const random = createRandom(100 + day)
  return Array.from({ length: count }, (_, n) => {
    let middle = 30 + Math.floor(40 * random.uniform())
    const isUp = random.uniform() < middle / 100 + 0.05
    const odds: number[] = []
    const rows = Array.from({ length: 15 }, (): Row => {
      const moved = middle + Math.round(6 * (random.uniform() - 0.5))
      middle = Math.min(90, Math.max(10, moved))
      const off = Math.round(1_500 * (random.uniform() - 0.35))
      odds.push(100 * middle + (isUp ? off : -off))
      return [middle - 1, middle + 1, middle - 4, middle + 4]
    })
    return barsFrom(rows, {
      ticker: `TEST-${day}-${n}`,
      openTs: OPEN + day * DAY + n * QUARTER,
      odds: Uint16Array.from(odds),
      result: isUp ? "yes" : "no",
    })
  })
}

/** Hours of one day with four levels each, at prices like those of `walk`. */
const hours = (day: number): TestMarket[] =>
  Array.from({ length: 6 }, (_, at) => {
    const openTs = OPEN + day * DAY + (4 * at + 3) * QUARTER
    return ladderHour(
      ...walk(10 * day + at, 4).map((bars, n): MarketBars => ({
        ...{ ...bars, openTs, closeTs: openTs + QUARTER },
        ...{ kind: "above", floorStrike: 50_000 + 100 * n },
        ticker: `TEST-${day}-${at}-${n}`,
      }))
    )
  })

interface Case {
  rules: readonly Rule[]
  money?: Partial<AccountSettings["money"]>
  settings?: Partial<AccountSettings>
  /** What every look at a book offers, in contracts. */
  offer?: number
}

const HALF_KELLY: MoneySizing = { kind: "kelly", fraction: 0.5 }

/** Every rule trades all of the markets. */
function trade(
  { rules, money, settings, offer }: Case,
  markets: readonly TestMarket[],
  start: number
): ReturnType<typeof playSetAccount> {
  const parts = rules.map((rule): SetAccountInput["parts"][number] => ({
    rule,
    share: 1,
    markets,
    fees: STANDARD_FEES,
    start: (one, hooks) =>
      startMarket(one, {
        rule,
        delayMs: BOT_REACTION.delayMs,
        fees: STANDARD_FEES,
        bands: FINE_TAILS,
        trust: trustOn([], OPEN),
        isQuiet: () => false,
        ...hooks,
      }),
  }))
  return playSetAccount({
    parts,
    from: OPEN,
    to: Math.max(...markets.map(({ closeTs }) => closeTs)),
    settings: {
      start,
      money: {
        sizing: HALF_KELLY,
        minTrade: 0,
        maxTrade: null,
        edge: { follows: false, priorOrders: 10, halfLifeDays: 0 },
        ...money,
      },
      mostContracts: null,
      ...(offer !== undefined && { offers: { TEST: [offer * CONTRACT] } }),
      ...settings,
    },
    seed: 1,
  })
}

/** Buys in turns from 40 cents up and is out of a market once the bid for what it holds there is at 35 cents or less. */
const STOP_LINE: Case = {
  rules: [
    turns({
      filters: { ...EVERY_TURN.filters, price: { min: 40, max: 98 } },
      exit: { ...EVERY_TURN.exit, stopLine: 35 },
    }),
  ],
  offer: 60,
}

describe("a day that is traded again in an account of another size", () => {
  const START = 1_000 * DOLLAR
  const DAYS = [0, 1, 2]
  const ACCOUNTS = [0.004, 0.3, 4, 37, 250, 1_000, 9_000, 4e5, 3e7]

  /** What each day makes in each account: in dollars, traded again and traded by the account itself. */
  function both(
    one: Case,
    accounts = ACCOUNTS,
    marketsOf: (day: number) => TestMarket[] = (day) => walk(day)
  ) {
    const { days, result } = trade(one, DAYS.flatMap(marketsOf), START)
    let end = START
    for (const day of DAYS) end += days.again(day, end)
    // In the account of the test itself the days make what they made there.
    expect(end).toBe(result.end)
    expect(result.orders).toBeGreaterThan(20)
    return DAYS.flatMap((day) =>
      accounts.map((dollars) => {
        const start = dollars * DOLLAR
        const really = trade(one, marketsOf(day), start).result.end - start
        const again = days.again(day, start)
        return { day, dollars, again, really }
      })
    )
  }

  it.each<[string, Case]>([
    ["buys the whole Kelly stake", { rules: [EVERY_TURN] }],
    ["is held to its looks at the book", { rules: [EVERY_TURN], offer: 40 }],
    [
      "puts a part of the account in every trade",
      { rules: [EVERY_TURN], offer: 200, money: PERCENT },
    ],
    [
      "puts more in every trade than the cash pays for",
      {
        rules: [EVERY_TURN],
        money: { sizing: { kind: "percent", percent: 30 } },
      },
    ],
    [
      "buys the same number of contracts",
      {
        rules: [EVERY_TURN],
        money: { sizing: { kind: "contracts", contracts: 7 } },
      },
    ],
    [
      "spends the same sum",
      {
        rules: [EVERY_TURN],
        offer: 30,
        money: { sizing: { kind: "dollars", dollars: 20 * DOLLAR } },
      },
    ],
    [
      "has a largest order",
      { rules: [EVERY_TURN], settings: { mostContracts: 25 } },
    ],
    [
      "has a smallest and a largest trade",
      {
        rules: [EVERY_TURN],
        offer: 300,
        money: { minTrade: 5 * DOLLAR, maxTrade: 90 * DOLLAR },
      },
    ],
    [
      "has two strategies that share every look",
      {
        rules: [EVERY_TURN, turns({ entry: { ...ODDS, minEdge: 4 } })],
        offer: 60,
      },
    ],
    ["sells at a stop line what its turns bought", STOP_LINE],
    [
      "has two strategies on opposite sides",
      {
        rules: [
          EVERY_TURN,
          ruleWith({ entry: { kind: "always", side: "no" } }),
        ],
        offer: 60,
      },
    ],
  ])(
    "makes what the account makes of it that %s, to the millionth of a dollar",
    (_, one) => {
      for (const { again, really, ...where } of both(one))
        expect({ ...where, made: again }).toEqual({ ...where, made: really })
    }
  )

  it("has days on which the stop line sells, so that the case above is about sales", () => {
    const [rule] = STOP_LINE.rules
    const held: Case = {
      ...STOP_LINE,
      rules: [{ ...rule!, exit: EVERY_TURN.exit }],
    }
    const end = (one: Case): number =>
      trade(
        one,
        DAYS.flatMap((day) => walk(day)),
        START
      ).result.end
    expect(end(STOP_LINE)).not.toBe(end(held))
  })

  it("makes what the account makes of the levels of an hour, which share one stake", () => {
    const one = { rules: [turns({ market: "ladder" })], offer: 60 }
    for (const { again, really, ...where } of both(one, ACCOUNTS, hours))
      expect({ ...where, made: again }).toEqual({ ...where, made: really })
  })

  // What the head of `day-again.ts` says is missing: all of it in accounts that buy what the test did not.
  it.each<[string, Case]>([
    ["buys once in each market", { rules: [ONCE], offer: 40 }],
    [
      "pauses after a buy",
      { rules: [turns({ maxEntries: 3, cooldown: 180 })], offer: 30 },
    ],
    [
      "bids before it buys",
      {
        rules: [
          turns({
            every: 120,
            order: { kind: "take", maxSlippage: 1, bidFirst: 60 },
          }),
        ],
        offer: 60,
      },
    ],
    [
      "has two strategies that bid before they buy, and the second finds what the first leaves",
      { rules: [BIDS, BIDS], offer: 60 },
    ],
    [
      "sells before the result",
      {
        rules: [
          ruleWith({
            ...{ entry: ODDS, maxEntries: 3 },
            exit: { target: 6, stop: 5 },
          }),
        ],
        money: PERCENT,
      },
    ],
    [
      "waits in the book",
      {
        rules: [
          ruleWith({
            ...{ entry: ODDS, maxEntries: 3 },
            order: {
              ...{ kind: "wait", offset: 0 },
              ...{ cancelAfter: 120, cancelOnMove: null },
            },
          }),
        ],
        money: PERCENT,
      },
    ],
    [
      "has a strategy that buys once behind one that takes the whole look",
      { rules: [EVERY_TURN, ONCE], offer: 60 },
    ],
  ])("comes within a twentieth of the account that %s", (_, one) => {
    for (const { again, really, ...where } of both(one, ACCOUNTS.slice(2))) {
      const off = Math.abs(again - really) / Math.abs(really)
      expect({ ...where, isClose: off < 0.05 }).toEqual({
        ...where,
        isClose: true,
      })
    }
  })

  // The largest error there is: an order that only this account sends starts a pause that the test
  // never had, and nobody knows what the rule would have asked for after it.
  it("is off by an eighth at most on a day of a rule that pauses, and by 3% on average, whatever the books offer", () => {
    for (const offer of [20, 30, 40, 50, 60, 80, 120]) {
      const rules = [turns({ maxEntries: 3, cooldown: 180 })]
      const off = both({ rules, offer }, ACCOUNTS.slice(2)).map(
        ({ again, really }) => (again - really) / Math.abs(really)
      )
      expect(Math.max(...off.map(Math.abs))).toBeLessThan(1 / 8)
      const mean = off.reduce((sum, one) => sum + one, 0) / off.length
      expect(Math.abs(mean)).toBeLessThan(0.03)
    }
  })
})

describe("the days of a rule in turns that are drawn again", () => {
  /** What an account of `start` ends with that really trades each of these days, one after the other. */
  const really = (
    one: Case,
    days: readonly (readonly TestMarket[])[],
    start: number
  ): number =>
    days.reduce((worth, day) => trade(one, day, worth).result.end, start)

  it.each([20, 1_000, 50_000])(
    "make of $%d what the account makes that trades them",
    (dollars) => {
      const one = { rules: [EVERY_TURN], offer: 60 }
      const test = Array.from({ length: 25 }, (_, day) => walk(day))
      const { days } = trade(one, test.flat(), 1_000 * DOLLAR)
      const [start, paths] = [dollars * DOLLAR, 12]
      const outcomes = days.outcomes(1_000 * DOLLAR)
      const range = rangeOf(start, outcomes, createRandom(4), paths)
      const random = createRandom(4)
      const ends = Array.from({ length: paths }, () => {
        const drawn = drawDays(test.length, random)
        return really(
          one,
          drawn.map((day) => test[day] ?? []),
          start
        )
      }).sort((a, b) => a - b)
      for (const [read, end = 0] of [
        [range.low, ends[0]],
        [range.middle, ends[5]],
        [range.high, ends[11]],
      ] as const)
        expect(Math.abs(read / end - 1)).toBeLessThan(0.02)
    }
  )

  // Were each order grown by itself, an account that outgrew its books would ask for its whole
  // stake again in every turn. A replay that meets one of its days while it is small would then
  // bet many stakes on one market, and most of these replays would end with nothing.
  it.each([100, 20_000])(
    "give the K scores that trading them gives, from $%d on",
    (dollars) => {
      const one = { rules: [EVERY_TURN], offer: 300 }
      /** Sixty days of markets at 50¢ whose odds say 60%, and that is how often they win. */
      const test = Array.from({ length: 60 }, (_, day) => {
        const random = createRandom(7_000 + day)
        return Array.from({ length: 12 }, (_, n) =>
          barsFrom(
            Array.from({ length: 15 }, (): Row => [48, 50]),
            {
              ticker: `TEST-${day}-${n}`,
              openTs: OPEN + day * DAY + n * QUARTER,
              odds: new Uint16Array(15).fill(6_000),
              result: random.uniform() < 0.6 ? "yes" : "no",
            }
          )
        )
      })
      const { days, result } = trade(one, test.flat(), 100 * DOLLAR)
      expect(result.cutToBook).toBeGreaterThan(200)
      const start = dollars * DOLLAR
      const scores = kScoresOf(start, days.outcomes(100 * DOLLAR), 1)

      const random = createRandom(5)
      const ends = Array.from({ length: 40 }, () => {
        const other = drawDays(test.length, random)
        const drawn = drawDays(test.length, random, KSCORE_DAYS)
        return really(
          one,
          drawn.map((n) => test[other[n] ?? 0] ?? []),
          start
        )
      }).sort((a, b) => a - b)
      expect(ends[0]).toBeGreaterThan(start)
      expect(scores.dead).toBe(0)
      expect(scores.profitable).toBeGreaterThan(0.98)
      // The middle of two thousand draws lies within the middle half of forty.
      expect(scores.middle).toBeGreaterThan(ends[9] ?? Infinity)
      expect(scores.middle).toBeLessThan(ends[30] ?? 0)
    }
  )
})
