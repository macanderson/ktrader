/**
 * Several strategies in one account: what they share, and what each has for itself. What
 * one strategy does alone is in `account.test.ts`, and `apps/bot/src/parity-set.test.ts`
 * holds the orders of a set to those of the bot.
 *
 * Nearly all markets here are the same: YES costs 50¢, so 51.75¢ with its fee, and our own
 * odds put it at 60%. Half of the Kelly stake is then 8.5492% of the account. Of $100 that
 * buys 16.52 contracts.
 */
import { describe, expect, it } from "vitest"

import type { AccountSettings } from "../account"
import type { MarketBars } from "../backtest"
import { createRandom } from "../math/random"
import type { MoneySizing } from "../money"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { findVersion } from "../strategy/catalog"
import { DOLLAR } from "../units"
import { MIN_DAYS_TO_DRAW } from "./account"
import { runBacktest, runSetBacktest } from "./backtest"
import type { SetBacktestPart } from "./backtest"
import { barsFrom, fairMarkets, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const MINUTE = 60_000
const DAY = 86_400_000
/** When a rule that looks at the end of the first minute gets its contracts. */
const BOUGHT = OPEN + MINUTE + BOT_REACTION.delayMs

/** Fifteen minutes in which YES costs 50¢ to buy. Our odds say 60% all the time, and YES wins. */
const sixty = (changes: Partial<MarketBars> = {}): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, (): Row => [48, 50]),
    { odds: new Uint16Array(15).fill(6_000), ...changes }
  )
/** One market a day with these results. */
const days = (
  name: string,
  ...results: readonly ("yes" | "no")[]
): MarketBars[] =>
  results.map((result, day) =>
    sixty({ ticker: `${name}-${day}`, openTs: OPEN + day * DAY, result })
  )

/** Buys the side that our own odds put at least a cent above its price, once in a market. */
const BY_ODDS = ruleWith({ entry: { kind: "edge", minEdge: 1, odds: "model" } })
/** The same in every minute from the first to the thirteenth. */
const EVERY_TURN: Rule = { ...EVERY_MINUTE, entry: BY_ODDS.entry }
/** Gets out before the end, for more and for less than it paid. */
const SELLS = ruleWith({
  entry: BY_ODDS.entry,
  filters: { price: { min: 20, max: 80 } },
  exit: { target: 8, stop: 6 },
  maxEntries: 3,
})
/** Waits two minutes at the best price for somebody who trades with it. */
const WAITS = ruleWith({
  entry: BY_ODDS.entry,
  order: { kind: "wait", offset: 0, cancelAfter: 120, cancelOnMove: null },
  maxEntries: 3,
})
const BUY_YES = ruleWith()
const BUY_NO = ruleWith({ entry: { kind: "always", side: "no" } })

/** What this many contracts of YES cost at 50¢ with their fee. The balance is rounded down to a hundredth of a cent. */
const paid = (contracts: number): number =>
  Math.ceil(contracts * 5_175 - 1e-6) * 100
const won = (contracts: number): number =>
  Math.round(contracts * DOLLAR) - paid(contracts)

/** The tests count as ten orders and no trade fades, so that the shares can be worked out by hand. */
const account = (
  sizing: MoneySizing = { kind: "kelly", fraction: 0.5 },
  start = 100 * DOLLAR
): AccountSettings => ({
  start,
  money: {
    sizing,
    minTrade: 0,
    maxTrade: null,
    edge: { follows: true, priorOrders: 10, halfLifeDays: 0 },
  },
  mostContracts: null,
})
const fixed = (contracts: number, dollars: number): AccountSettings =>
  account({ kind: "contracts", contracts }, dollars * DOLLAR)

const dataset = { id: "test", version: "1", lockedFrom: Infinity }
const part = (
  rule: Rule,
  markets: readonly MarketBars[],
  market: Partial<Pick<SetBacktestPart, "share" | "grows">> = {}
): SetBacktestPart => ({ rule, markets, dataset, share: 1, ...market })

const test = (
  parts: readonly SetBacktestPart[],
  settings: AccountSettings = account()
) =>
  runSetBacktest({
    parts,
    account: settings,
    reaction: BOT_REACTION,
    locked: false,
  })
const play = (...asked: Parameters<typeof test>) => test(...asked).account

/** Days of prices that walk at random. Our odds know a little of the result. */
function walk(seed: number): MarketBars[] {
  const random = createRandom(seed)
  return fairMarkets({ seed, count: 40, bars: 15, stepMs: MINUTE }).map(
    (market) => {
      const target = market.result === "yes" ? 9_900 : 100
      const odds = market.odds.map((_, bar) => {
        const middle = ((market.bid[bar] ?? 0) + (market.ask[bar] ?? 0)) / 2
        return Math.round(
          middle + 0.3 * random.uniform() * (target - middle) || 5_000
        )
      })
      return { ...market, odds }
    }
  )
}

describe("a set of one strategy with the whole stake", () => {
  it.each<[string, Rule]>([
    ["buys once in a market", BY_ODDS],
    ["buys every minute", EVERY_TURN],
    ["sells before the end", SELLS],
    ["waits at its price", WAITS],
  ])("makes what a rule that %s makes alone", (_name, rule) => {
    const markets = walk(3)
    const alone = runBacktest({
      ...part(rule, markets),
      reaction: BOT_REACTION,
      locked: false,
      tried: 1,
      account: account(),
    }).account
    if (!alone) throw new Error("The run has no account.")
    expect(alone.trades).toBeGreaterThan(5)
    const { edge, ...rest } = alone
    expect(play([part(rule, markets)])).toEqual({
      ...rest,
      parts: [
        {
          made: alone.end - 100 * DOLLAR,
          fees: alone.fees,
          trades: alone.trades,
          lastShare: edge?.reading.share,
          edge,
        },
      ],
    })
  })
})

describe("the stake of several strategies on one result", () => {
  const one = [sixty()]
  const madeBy = (...shares: number[]): number[] =>
    play(shares.map((share) => part(BY_ODDS, one, { share }))).parts.map(
      ({ made }) => made
    )

  it("is one whole stake for all of them, and the first in the set comes first", () => {
    // 16.52 on order at 50¢ use up $8.26 of the $8.5492. The other 28.92¢ buy 0.55.
    expect(madeBy(1, 1)).toEqual([won(16.52), won(0.55)])
    expect(madeBy(1, 0.5)).toEqual([won(16.52), won(0.55)])
    expect(madeBy(0.5, 1)).toEqual([won(8.26), won(8.53)])
  })

  it("is the whole share of each while the shares fit into one stake", () => {
    // Half of $8.5492 buys 8.26, and the other half as well.
    expect(madeBy(0.5, 0.5)).toEqual([won(8.26), won(8.26)])
  })
})

describe("the small edges behind the main rule", () => {
  /** A version of the catalog by our own odds alone, so that the edge is known to the cent. */
  const byModel = (id: string): Rule => {
    const rule = findVersion(id)?.rule
    if (rule?.entry.kind !== "edge") throw new Error(`No edge rule ${id}.`)
    return { ...rule, entry: { ...rule.entry, odds: "model" } }
  }
  /** YES at 80 cents costs 81.12 with its fee. Only the first minute shows this edge. */
  const once = (edge: number): MarketBars[] => {
    const odds = new Uint16Array(15).fill(8_000)
    odds[1] = Math.round((81.12 + edge) * 100)
    const nightly = { odds, expectedMove: null, lastWindowSd: null }
    return [
      barsFrom(
        Array.from({ length: 15 }, (): Row => [78, 80]),
        { odds, nightly }
      ),
    ]
  }
  /** What the second one buys alone with a whole stake, and what each buys in the set, with the orders in its tally. */
  const bought = (edge: number) => {
    const markets = once(edge)
    const [main, small] = [
      part(byModel("learned-odds@12"), markets),
      part(byModel("learned-odds@13"), markets, { share: 0.25, grows: true }),
    ]
    // The test makes 18.88 cents a contract. The balance is rounded once for each order.
    const contracts = (made = 0) => Math.round(made / 1_888) / 100
    return {
      alone: play([part(small.rule, markets)]).parts.map(({ made }) =>
        contracts(made)
      ),
      together: play([main, small]).parts.map(({ made, edge }) => [
        contracts(made),
        Math.round(edge?.reading.orders ?? 0),
      ]),
    }
  }

  it("buy a quarter of a stake where only they see an edge", () => {
    // Half of the Kelly stake is 0.6 / 18.88 / 2 of $100: $1.589, or 1.95 contracts.
    expect(bought(0.6)).toEqual({
      alone: [1.95],
      together: [
        [0, 0],
        [0.48, 1],
      ],
    })
  })

  it("buy and count nothing from 1 cent on, though the main rule leaves a rest of the stake", () => {
    // $5.297 buy 6.52 at 81.12 cents. The bid of the main rule is on order at 79 cents without a
    // fee, so 14.6 cents of the stake are left. A rule without a highest edge would buy 0.17 with them.
    expect(bought(2)).toEqual({
      alone: [0],
      together: [
        [6.52, 1],
        [0, 0],
      ],
    })
  })
})

describe("what the account holds", () => {
  it("is one position on a market, so two sides pay their dollar at once", () => {
    // Ten YES for $5.175 and ten NO at 52¢ for $5.3748 pay $10 together: $9.4502 of the $10 are left at once.
    const both = sixty({ ticker: "A-1" })
    // Five minutes later that is enough for ten more, while the first market is still open.
    const later = sixty({ ticker: "A-2", openTs: OPEN + 5 * MINUTE })
    const result = play(
      [part(BUY_YES, [both, later]), part(BUY_NO, [both])],
      fixed(10, 10)
    )
    expect(result).toMatchObject({
      end: 14_275_200,
      trades: 3,
      trimmed: 0,
      skipped: 0,
      parts: [{ made: 2 * won(10) }, { made: -5_374_800 }],
    })
    expect(result.curve).toContainEqual({ ts: BOUGHT, worth: 9_450_200 })
  })

  it("is all that a strategy can sell, and the rest of its contracts gets the result", () => {
    // The price falls to 40¢, five and more below the 50¢ that were paid.
    const falls = barsFrom(
      Array.from({ length: 15 }, (_, bar): Row =>
        bar < 5 ? [48, 50] : [40, 42]
      )
    )
    const stops = ruleWith({ exit: { stop: 5 } })
    const alone = play([part(stops, [falls])], fixed(10, 100))
    // All ten go for 40¢ less a fee of 1.68¢ each.
    expect(alone.end - 100 * DOLLAR).toBe(-paid(10) + 4_000_000 - 168_000)
    // Another strategy holds four NO, so the account holds six YES. Six are sold, and the other four win.
    const result = play(
      [part(stops, [falls]), part(BUY_NO, [falls], { share: 0.4 })],
      fixed(10, 100)
    )
    const [first, second] = result.parts
    expect(first?.made).toBe(-paid(10) + 2_400_000 - 100_800 + 4 * DOLLAR)
    // Four NO cost 52¢ each and a fee of 6.99¢.
    expect(second?.made).toBe(-2_149_900)
  })

  it("is one balance, and the first in the set gets it first", () => {
    const [a, b] = [sixty({ ticker: "A-1" }), sixty({ ticker: "B-1" })]
    // Fifteen contracts take $7.7625 and a cent of room for rounding. Of the other $2.2275 one more cent is
    // kept, and the rest pays for 4.28.
    const first = play([part(BUY_YES, [a]), part(BUY_YES, [b])], fixed(15, 10))
    expect(first).toMatchObject({
      end: 10 * DOLLAR + won(15) + won(4.28),
      trimmed: 1,
      parts: [{ made: won(15) }, { made: won(4.28) }],
    })
    const other = play([part(BUY_YES, [b]), part(BUY_YES, [a])], fixed(15, 10))
    expect(other).toEqual(first)
  })

  it("is what the parts made, to the last millionth, whatever they trade", () => {
    const first = walk(5)
    const other = walk(6).map((one, i) => ({ ...one, ticker: `OTHER-${i}` }))
    const pairs: [Rule, Rule][] = [
      [BY_ODDS, EVERY_TURN],
      [EVERY_TURN, SELLS],
      [SELLS, WAITS],
      [WAITS, EVERY_TURN],
    ]
    for (const [rule, next] of pairs) {
      // The last one takes the other side of whatever the others buy, by odds that say the opposite.
      const against = first.map((one) => ({
        ...one,
        odds: one.odds.map((odds) => 10_000 - odds),
      }))
      const result = play([
        part(rule, first),
        part(next, first, { share: 0.5 }),
        part(rule, other, { share: 0.25, grows: true }),
        part(EVERY_TURN, against, { share: 0.5 }),
      ])
      const sum = (of: "made" | "fees" | "trades"): number =>
        result.parts.reduce((so, one) => so + one[of], 0)
      expect(sum("made")).toBe(result.end - 100 * DOLLAR)
      expect(sum("fees")).toBe(result.fees)
      expect(sum("trades")).toBe(result.trades)
      for (const { trades } of result.parts) expect(trades).toBeGreaterThan(2)
    }
  })
})

describe("an order of which the cash pays for less than its strategy holds against it", () => {
  /** Odds of 50%, at which nobody buys, but for these minutes. */
  const oddsIn = (minutes: Record<number, number>): Uint16Array =>
    Uint16Array.from({ length: 15 }, (_, bar) => minutes[bar + 1] ?? 5_000)

  it("counts in the measured edge as it went out, and is no trade left out", () => {
    const on = (ticker: string, minutes: Record<number, number>) =>
      part(EVERY_TURN, [sixty({ ticker, odds: oddsIn(minutes) })])
    const { skipped, trades, parts } = play(
      [
        // Buys YES, and turns once the others have spent the cash.
        on("A", { 1: 9_000, 5: 10 }),
        on("A", { 2: 1_000 }),
        on("B", { 3: 8_500 }),
      ],
      account({ kind: "kelly", fraction: 1 })
    )
    expect({ skipped, trades }).toEqual({ skipped: 0, trades: 3 })
    // 153.18 of YES and then 63.67 of NO, which is less than it holds.
    expect(parts[0]?.edge?.reading).toMatchObject({
      orders: 2,
      contracts: 216.85,
    })
  })
})

describe("the measured edge of a strategy in a set", () => {
  /** What the rule expects of a contract that costs 51.75¢ and that our odds put at 60%, and what one wins or loses. In cents. */
  const [EXPECTED, WON, LOST] = [8.25, 48.25, -51.75]
  const shareAfter = (from: number, ...made: number[]): number =>
    (10 * EXPECTED * from + made.reduce((sum, one) => sum + one, 0)) /
    ((10 + made.length) * EXPECTED)

  it("lowers its own stakes and no others", () => {
    // Day 1: each buys 16.52 contracts on its own market. One loses them and the other one wins: $99.4218.
    // Day 2: 33.9% of 8.5492% of that are $2.8801, and buy 5.56. The whole 8.5492% are $8.4998, and buy 16.42.
    const result = play([
      part(BY_ODDS, days("A", "no", "no")),
      part(BY_ODDS, days("B", "yes", "yes")),
    ])
    expect(result.parts).toMatchObject([
      { made: -paid(16.52) - paid(5.56), trades: 2, lastShare: 0 },
      { made: won(16.52) + won(16.42), trades: 2, lastShare: 1 },
    ])
    const [loses, wins] = result.parts
    expect(loses?.edge?.lowest).toBeCloseTo(shareAfter(1, LOST), 9)
    expect(wins?.edge?.lowest).toBe(1)
    expect(loses?.edge?.reading.orders).toBe(2)
    expect(result).not.toHaveProperty("edge")
  })

  it("leaves a share where it is, unless the share grows", () => {
    const yes = days("A", "yes", "yes", "yes")
    // A quarter of the stake: 4.13, then 4.21 and 4.29 of an account that grew.
    const [stays] = play([part(BY_ODDS, yes, { share: 0.25 })]).parts
    expect(stays).toMatchObject({
      made: won(4.13) + won(4.21) + won(4.29),
      lastShare: 0.25,
    })
    // Day 2: 75.9% of a stake on $101.9927 buy 12.78. Day 3: a whole stake on $108.159 buys 17.86.
    const [grows] = play([
      part(BY_ODDS, yes, { share: 0.25, grows: true }),
    ]).parts
    expect(shareAfter(0.25, WON)).toBeCloseTo(0.759, 3)
    expect(shareAfter(0.25, WON, WON)).toBeGreaterThan(1)
    expect(grows).toMatchObject({
      made: won(4.13) + won(12.78) + won(17.86),
      lastShare: 1,
      edge: { lowest: 0.25 },
    })
  })

  it("takes a share that grows down to nothing, and a signal then buys a hundredth of a contract", () => {
    const [falls] = play([
      part(BY_ODDS, days("A", "no", "yes"), { share: 0.25, grows: true }),
    ]).parts
    expect(shareAfter(0.25, LOST)).toBeLessThan(0)
    expect(falls).toMatchObject({
      made: -paid(4.13) + won(0.01),
      edge: { lowest: 0 },
    })
  })

  it("is not counted while the owner has the stakes follow nothing", () => {
    const settings = account()
    const off = {
      ...settings,
      money: {
        ...settings.money,
        edge: { follows: false, priorOrders: 10, halfLifeDays: 0 },
      },
    }
    const markets = days("A", "no", "yes")
    const result = play(
      [part(BY_ODDS, markets, { share: 0.25, grows: true })],
      off
    )
    // A quarter of 8.5492% of $97.8627 buys 4.04.
    expect(result.parts).toEqual([
      {
        made: -paid(4.13) + won(4.04),
        fees: paid(4.13) + paid(4.04) - (8.17 * DOLLAR) / 2,
        trades: 2,
        lastShare: 0.25,
      },
    ])
  })
})

describe("the days of a set", () => {
  const even = new Uint16Array(15).fill(5_000)
  /** One market a day. On the days that are left out our odds see nothing to buy. */
  const some = (
    name: string,
    count: number,
    trades: (day: number) => boolean
  ): MarketBars[] =>
    Array.from({ length: count }, (_, day) =>
      sixty({
        ticker: `${name}-${day}`,
        openTs: OPEN + day * DAY,
        result: day % 3 === 0 ? "no" : "yes",
        ...(!trades(day) && { odds: even }),
      })
    )

  it("have traded when any strategy traded, and with enough of them the set gets its scores", () => {
    const count = MIN_DAYS_TO_DRAW + 4
    const parts = [
      part(
        BY_ODDS,
        some("A", count, (day) => day % 2 === 0)
      ),
      part(
        BY_ODDS,
        some("B", count, (day) => day % 2 === 1)
      ),
    ]
    for (const one of parts)
      expect(play([one])).toMatchObject({
        tradingDays: count / 2,
        kScores: null,
      })
    const result = play(parts)
    expect(result.tradingDays).toBe(count)
    expect(result.byMonth.reduce((sum, { trades }) => sum + trades, 0)).toBe(
      count
    )
    expect(result.kScores?.start).toBe(100 * DOLLAR)
    expect(result.kScores?.profit).toBeGreaterThanOrEqual(1)
    expect(play(parts).kScores).toEqual(result.kScores)
  })

  it("and the trades of all its strategies are what its scores rest on", () => {
    const count = MIN_DAYS_TO_DRAW + 4
    const { account, from, to } = test([
      part(
        BY_ODDS,
        some("A", count, () => true)
      ),
      part(
        BY_ODDS,
        some("B", count, (day) => day % 2 === 0)
      ),
    ])
    expect(account.kScores?.basis).toMatchObject({
      from,
      to,
      trades: 1.5 * count,
      tradingDays: count,
      isLocked: false,
      looks: null,
    })
  })

  const yes = days("A", "yes", "yes", "yes", "yes", "yes")
  const other = days("B", "no", "no", "no", "no", "no", "no", "no")
  /** A set of two: the days of data of the first one, and those of the second. */
  const withDays = (first: number[], second: number[]) =>
    test([
      part(
        BY_ODDS,
        first.flatMap((day) => yes[day] ?? [])
      ),
      part(
        BY_ODDS,
        second.flatMap((day) => other[day] ?? [])
      ),
    ])

  it("are those of the first strategy, and one whose data begins later joins then", () => {
    expect(withDays([0, 1, 2, 4], [2, 3, 4, 5, 6])).toMatchObject({
      from: OPEN,
      to: OPEN + 4 * DAY + 15 * MINUTE,
      days: 4,
      joined: [null, OPEN + 2 * DAY],
      account: {
        days: 5,
        tradingDays: 4,
        parts: [{ trades: 4 }, { trades: 2 }],
      },
    })
    // What the first one has no data for is not tested, however old the data of another one is.
    expect(withDays([1, 2], [0, 1, 2, 3])).toMatchObject({
      from: OPEN + DAY,
      days: 2,
      joined: [null, null],
    })
  })

  it("leave out a day without data of a strategy that has joined", () => {
    expect(withDays([0, 1, 2, 3, 4], [1, 2, 4])).toMatchObject({
      days: 4,
      joined: [null, OPEN + DAY],
      account: { parts: [{ trades: 4 }, { trades: 3 }] },
    })
  })

  it("are none when no day has data for all of them", () => {
    const none =
      "There is no day for which every strategy of this set has data."
    expect(() => withDays([0, 1], [2, 3])).toThrow(none)
    expect(() => withDays([2, 3], [0, 1])).toThrow(none)
    expect(() => test([])).toThrow(none)
  })

  it("before that still teach how far our own odds can be trusted", () => {
    const blended = ruleWith({
      entry: { kind: "edge", minEdge: 1, odds: "blended" },
    })
    // Our odds said 80% on forty days, and four of five times they were right.
    const long = Array.from({ length: 43 * 5 }, (_, i) =>
      sixty({
        ticker: `A-${i}`,
        openTs: OPEN + Math.floor(i / 5) * DAY + (i % 5) * 15 * MINUTE,
        odds: new Uint16Array(15).fill(8_000),
        result: i % 5 === 3 ? "no" : "yes",
      })
    )
    const from = OPEN + 40 * DAY
    const idle = Array.from({ length: 3 }, (_, day) =>
      sixty({ ticker: `B-${day}`, openTs: from + day * DAY, odds: even })
    )
    // The first one says which days are tested.
    const set = play([part(BY_ODDS, idle), part(blended, long)])
    const alone = runBacktest({
      ...part(blended, long),
      dataset: { ...dataset, lockedFrom: from },
      reaction: BOT_REACTION,
      locked: true,
      tried: 1,
      account: account(),
    }).account
    expect(alone?.trades).toBeGreaterThan(0)
    expect(set.parts[1]?.made).toBe((alone?.end ?? 0) - 100 * DOLLAR)
    // Without those days nobody knows whether our odds are any good.
    const recent = long.filter(({ openTs }) => openTs >= from)
    const fresh = play([part(BY_ODDS, idle), part(blended, recent)])
    expect(fresh.parts[1]?.made).not.toBe(set.parts[1]?.made)
  })
})

it("says in plain words why a set cannot be tested", () => {
  const blind = sixty({ odds: new Uint16Array(15) })
  expect(() =>
    test([part(BY_ODDS, [sixty()]), part(BY_ODDS, [blind])])
  ).toThrow(
    "This rule needs ktrader's own odds, and this data comes without them."
  )
  expect(() =>
    test([part(BUY_YES, [sixty()])], { ...account(), start: 0 })
  ).toThrow("The account has to start with some money.")
})
