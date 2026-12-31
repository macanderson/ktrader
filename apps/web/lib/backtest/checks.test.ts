import type { BacktestStats } from "@ktrader/core"
import type { Checks, WalkBlock } from "@ktrader/core/sim/robust"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import type { CheckLine } from "@ktrader/ui/kit/check-list"

import { checkLines, checksSummary } from "./checks"

/** A rule that made 10.9¢ a contract in 900 trades on 60 days. */
const stats = (changes: Partial<BacktestStats> = {}): BacktestStats => ({
  trades: 900,
  markets: 900,
  days: 60,
  net: 1_090,
  margin: 370,
  t: 5.9,
  winRate: 0.6,
  avgPaid: 5_000,
  pnl: 98 * DOLLAR,
  fees: 15 * DOLLAR,
  maxDrawdown: 12 * DOLLAR,
  worstDay: -6 * DOLLAR,
  bestDay: 9 * DOLLAR,
  ...changes,
})

const month = (from: string, changes: Partial<BacktestStats>): WalkBlock => ({
  from,
  to: from,
  stats: stats(changes),
})
const december = month("2026-12-28", { net: 240, trades: 40 })
const january = month("2027-01-01", { net: 1_200, trades: 600 })
const february = month("2027-02-01", { net: -130, trades: 260 })

/** Checks that all hold. */
const checksWith = (changes: Partial<Checks> = {}): Checks => ({
  real: stats(),
  luck: {
    runs: 1_000,
    rank: 3,
    beaten: 0.998,
    tries: 1,
    needed: 976,
    early: 0,
    qty: 900 * CONTRACT,
    real: 98 * DOLLAR,
    low: -37 * DOLLAR,
    middle: -14 * DOLLAR,
    high: 9 * DOLLAR,
  },
  oldSignals: [{ days: 1, stats: stats({ net: -302, trades: 979 }) }],
  months: {
    blocks: [december, january, february],
    profitable: 2 / 3,
    worst: february,
    earlier: stats({ net: 1_100, days: 30 }),
    later: stats({ net: 1_000, days: 30 }),
    halves: { drop: 100, margin: 600 },
    holds: "yes",
  },
  window: 30,
  edge: { points: [], now: null, best: null },
  fading: {
    answer: "holding",
    recent: stats({ net: 1_000, days: 28 }),
    before: stats({ net: 1_150, days: 32 }),
    drop: 150,
    margin: 700,
  },
  later: {
    ms: 1_000,
    stats: stats({ net: 900, trades: 950, pnl: 85 * DOLLAR }),
    missed: { orders: 0, qty: 0, paper: 0 },
  },
  worse: { by: 100, stats: stats({ net: 990, pnl: 89 * DOLLAR }) },
  ...changes,
})

const lineOf = (id: string, changes: Partial<Checks> = {}): CheckLine => {
  const line = checkLines(checksWith(changes)).find((one) => one.id === id)
  if (!line) throw new Error(`There is no line "${id}".`)
  return line
}

describe("checkLines", () => {
  it("has one line for each question, in this order", () => {
    const lines = checkLines(checksWith())
    expect(lines.map(({ id, name, answer }) => [id, name, answer])).toEqual([
      ["luck", "Luck in the results", "holds"],
      ["old_signals_1", "Signals a day old", "holds"],
      ["halves", "Earlier half against later half", "holds"],
      ["newest", "The newest 30 days", "holds"],
      ["later", "Orders a second later", "holds"],
      ["worse", "Fills 1¢ worse", "holds"],
    ])
  })

  it("asks nothing about a rule that never traded", () => {
    expect(checkLines(checksWith({ real: stats({ trades: 0 }) }))).toEqual([])
  })

  it("has no line about signals for a rule that reads only prices", () => {
    const ids = checkLines(checksWith({ oldSignals: null })).map(({ id }) => id)
    expect(ids).toEqual(["luck", "halves", "newest", "later", "worse"])
  })
})

describe("luck in the results", () => {
  const luck = checksWith().luck
  const runs =
    "Each run takes every trade and settles it as a fair bet at the price it paid: a contract bought at 60¢ wins 6 times in 10. In 9 of 10 runs a contract made between a loss of $0.041 and a profit of $0.010. The rule made $0.11 a contract."
  const how = `${runs} To be more than luck, it has to beat 976 runs.`

  it("holds for a rule that beat as many runs as the engine asks for", () => {
    expect(lineOf("luck")).toMatchObject({
      answer: "holds",
      title: "The rule beat 998 of 1,000 runs on luck alone",
      detail: how,
    })
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.976 } })).toMatchObject({
      answer: "holds",
      title: "The rule beat 976 of 1,000 runs on luck alone",
    })
  })

  it("stays open for a rule that beat most of them, but one too few", () => {
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.975 } })).toMatchObject({
      answer: "open",
      title:
        "The rule beat 975 of 1,000 runs on luck alone, too few to rule luck out",
      detail: how,
    })
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.5 } }).answer).toBe(
      "open"
    )
  })

  it("asks for more after more tries on the same data, and says so", () => {
    const tenth = { ...luck, runs: 2_000, tries: 10, needed: 1_996 }
    const after = `${runs} To be more than luck after 10 tries on this data, it has to beat 1,996 runs.`
    expect(lineOf("luck", { luck: { ...tenth, beaten: 0.998 } })).toMatchObject(
      {
        answer: "holds",
        title: "The rule beat 1,996 of 2,000 runs on luck alone",
        detail: after,
      }
    )
    expect(
      lineOf("luck", { luck: { ...tenth, beaten: 0.9975 } })
    ).toMatchObject({
      answer: "open",
      title:
        "The rule beat 1,995 of 2,000 runs on luck alone, too few to rule luck out",
      detail: after,
    })
  })

  it("says when the runs are too few to tell, whatever the rule beat", () => {
    const many = { ...luck, beaten: 1, tries: 30, needed: null }
    expect(lineOf("luck", { luck: many })).toMatchObject({
      answer: "open",
      title:
        "The rule beat 1,000 of 1,000 runs on luck alone, too few to rule luck out",
      detail: `${runs} 1,000 runs are too few to tell luck from more after 30 tries on this data.`,
    })
    expect(
      lineOf("luck", { luck: { ...many, tries: 1, runs: 20, beaten: 1 } })
        .detail
    ).toBe(`${runs} 20 runs are too few to tell luck from more.`)
  })

  it("names the answer of the result itself where that is more careful", () => {
    const [line] = checkLines(checksWith(), "could_be_luck")
    expect(line).toMatchObject({
      id: "luck",
      answer: "holds",
      detail: `${how} The result is still called "Could be luck", because that answer asks for more: it goes by how much the days differ, and each half of them has to hold on its own.`,
    })
    // Only where the two differ: a result that is called promising needs no word, and a check that is open says the same as the result.
    expect(checkLines(checksWith(), "promising")[0]?.detail).toBe(how)
    const open = checksWith({ luck: { ...luck, beaten: 0.9 } })
    expect(checkLines(open, "could_be_luck")[0]).toMatchObject({
      answer: "open",
      detail: how,
    })
  })

  it("fails for a rule that luck alone matched in most runs", () => {
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.3 } })).toMatchObject({
      answer: "fails",
      title: "Luck alone did as well or better in 700 of 1,000 runs",
      detail: how,
    })
  })
})

describe("luck in the results of a rule that gets out early", () => {
  // Held to their results the entries would have made $45, and with its exits the rule made $98.
  const luck = { ...checksWith().luck, early: 500, real: 45 * DOLLAR }
  const how =
    "Each run takes every trade as if it had been held to its result, also the 500 of 900 that got out or sold before it, with every fee the trade paid. It settles each as a fair bet at the price it paid: a contract bought at 60¢ wins 6 times in 10. In 9 of 10 runs a contract made between a loss of $0.041 and a profit of $0.010. Held to the result, these entries made $0.050 a contract. With its early exits the rule made $0.11 a contract. What the exits added or took is not tested here. To be more than luck, the entries have to beat 976 runs."

  it("says that it tests the entries, and gives both sums", () => {
    expect(lineOf("luck", { luck })).toMatchObject({
      answer: "holds",
      title: "Its entries beat 998 of 1,000 runs on luck alone",
      detail: how,
    })
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.9 } })).toMatchObject({
      answer: "open",
      title:
        "Its entries beat 900 of 1,000 runs on luck alone, too few to rule luck out",
      detail: how,
    })
  })

  it("does not hold for a rule that made no money, whatever its entries beat", () => {
    for (const pnl of [0, -3 * DOLLAR])
      expect(
        lineOf("luck", { luck, real: stats({ pnl, net: pnl / 90_000 }) })
      ).toMatchObject({
        answer: "open",
        title:
          "Its entries beat 998 of 1,000 runs on luck alone, but the rule made no money",
      })
  })

  it("stays open for a rule that made money with entries that did not beat luck", () => {
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.3 } })).toMatchObject({
      answer: "open",
      title:
        "Luck alone did as well or better than its entries in 700 of 1,000 runs",
      detail: how,
    })
  })

  it("fails for a rule that lost money with entries that did not beat luck", () => {
    const lost = stats({ pnl: -3 * DOLLAR, net: -33 })
    expect(
      lineOf("luck", { luck: { ...luck, beaten: 0.3 }, real: lost })
    ).toMatchObject({
      answer: "fails",
      title:
        "Luck alone did as well or better than its entries in 700 of 1,000 runs",
    })
  })
})

describe("signals a day old", () => {
  const how =
    "Each contract kept its prices and its result, and the rule read what was known a day earlier: the coin's moves, the large orders, and how far our odds stood from the price."
  const old = (changes: Partial<BacktestStats>, days = 1): Partial<Checks> => ({
    oldSignals: [{ days, stats: stats({ trades: 979, ...changes }) }],
  })

  it("holds when the rule loses money without its signal", () => {
    expect(lineOf("old_signals_1")).toMatchObject({
      answer: "holds",
      title: "Without its signal the rule made no money",
      detail: `${how} On those it lost $0.030 a contract in 979 trades. So what it makes comes from its signal, not from the way it trades.`,
    })
  })

  it("does not speak of a profit that the rule does not have", () => {
    const losing = { ...old({ net: -302 }), real: stats({ net: -50 }) }
    expect(lineOf("old_signals_1", losing).detail).toBe(
      `${how} On those it lost $0.030 a contract in 979 trades.`
    )
  })

  it("fails when the rule makes money for sure without its signal", () => {
    expect(
      lineOf("old_signals_1", old({ net: 500, margin: 300 }))
    ).toMatchObject({
      answer: "fails",
      title: "Without its signal the rule still made money",
      detail: `${how} On those it made $0.050 a contract in 979 trades, between $0.020 and $0.080 to be 95% sure. A signal that says nothing cannot earn that. It comes from the prices or from the way the test fills orders, and the result has it in it too.`,
    })
  })

  it("stays open when the little it made can be chance", () => {
    expect(
      lineOf("old_signals_1", old({ net: 120, margin: 300 }))
    ).toMatchObject({
      answer: "open",
      title: "Without its signal the rule made a little, which can be chance",
      detail: `${how} On those it made $0.012 a contract in 979 trades, between a loss of $0.018 and a profit of $0.042 to be 95% sure.`,
    })
    // One day cannot say how far off its average is.
    expect(
      lineOf("old_signals_1", old({ net: 500, margin: 0, days: 1 }))
    ).toMatchObject({
      answer: "open",
      detail: `${how} On those it made $0.050 a contract in 979 trades.`,
    })
  })

  it("stays open when the rule found nothing to trade", () => {
    expect(lineOf("old_signals_1", old({ trades: 0, net: 0 }))).toMatchObject({
      answer: "open",
      title: "Without its signal the rule made no trade",
      detail: `${how} It found nothing to trade there, so this does not say where its money comes from.`,
    })
  })

  it("has a line for each age of the signals", () => {
    const both: Partial<Checks> = {
      oldSignals: [
        { days: 1, stats: stats({ net: -302 }) },
        { days: 7, stats: stats({ net: -478 }) },
      ],
    }
    expect(lineOf("old_signals_7", both)).toMatchObject({
      name: "Signals 7 days old",
      answer: "holds",
    })
    expect(lineOf("old_signals_7", both).detail).toContain(
      "what was known 7 days earlier"
    )
    expect(checkLines(checksWith(both))).toHaveLength(7)
  })
})

describe("earlier half against later half", () => {
  const months = checksWith().months
  const sides =
    "In the earlier half of its days the rule made $0.11 a contract. In the later half it made $0.10 a contract."
  const byMonth =
    "2 of 3 months made money. The one that made the least was February 2027: it lost $0.013 a contract in 260 trades."

  it("holds when the later half did not fall behind", () => {
    expect(lineOf("halves")).toMatchObject({
      answer: "holds",
      title: "The later half did not fall behind the earlier half",
      detail: `${sides} ${byMonth}`,
    })
  })

  it("stays open when the later half made less, and still a profit", () => {
    const weaker = {
      months: {
        ...months,
        later: stats({ net: 300, days: 30 }),
        holds: "weaker" as const,
      },
    }
    expect(lineOf("halves", weaker)).toMatchObject({
      answer: "open",
      title: "The later half made less than the earlier half",
      detail: `In the earlier half of its days the rule made $0.11 a contract. In the later half it made $0.030 a contract. That is less by more than chance allows, and still a profit. ${byMonth}`,
    })
  })

  it("fails when the later half made no money", () => {
    const lost = {
      months: {
        ...months,
        later: stats({ net: -210, days: 30 }),
        holds: "no" as const,
      },
    }
    expect(lineOf("halves", lost)).toMatchObject({
      answer: "fails",
      title: "The later half made no money",
      detail: `In the earlier half of its days the rule made $0.11 a contract. In the later half it lost $0.021 a contract. ${byMonth}`,
    })
  })

  it("stays open with too few days in a half", () => {
    const few = {
      months: {
        ...months,
        blocks: [january],
        profitable: 1,
        worst: january,
        earlier: stats({ days: 3 }),
        later: stats({ days: 4 }),
        holds: "too_few" as const,
      },
    }
    expect(lineOf("halves", few)).toMatchObject({
      answer: "open",
      title: "Too few days to set one half against the other",
      detail:
        "Each half needs 5 days with a trade. The earlier half has 3 and the later half has 4. Every trade fell into one month, January 2027.",
    })
  })
})

describe("the newest days", () => {
  const fading = checksWith().fading
  const sides =
    "In the newest 30 days the rule made $0.10 a contract. In the days before them it made $0.12 a contract."

  it("holds when they did not fall behind", () => {
    expect(lineOf("newest")).toMatchObject({
      answer: "holds",
      title: "The newest 30 days did not fall behind",
      detail: `${sides} They are not lower by more than chance allows.`,
    })
  })

  it("fails when they made less by more than chance allows", () => {
    const faded = {
      fading: {
        ...fading,
        answer: "fading" as const,
        recent: stats({ net: -80, days: 28 }),
      },
    }
    expect(lineOf("newest", faded)).toMatchObject({
      answer: "fails",
      title: "The newest 30 days made less than the days before them",
      detail:
        "In the newest 30 days the rule lost $0.008 a contract. In the days before them it made $0.12 a contract. That is lower by more than chance allows: the edge is fading.",
    })
  })

  it("stays open with too few days on one side, and names the window it was given", () => {
    const few = {
      window: 10,
      fading: {
        ...fading,
        answer: "too_few" as const,
        recent: stats({ days: 9 }),
        before: stats({ days: 2 }),
      },
    }
    expect(lineOf("newest", few)).toEqual({
      id: "newest",
      name: "The newest 10 days",
      answer: "open",
      title: "Too few days to set the newest 10 against the days before them",
      detail:
        "Each side needs 5 days with a trade. The newest 10 days have 9 and the days before them have 2.",
    })
  })
})

describe("orders a second later", () => {
  const NONE = { orders: 0, qty: 0, paper: 0 }
  /** 210 orders of one contract that would have made 9.9¢ each. */
  const GONE = { orders: 210, qty: 210 * CONTRACT, paper: 20.79 * DOLLAR }
  const later = (
    changes: Partial<BacktestStats>,
    missed = NONE,
    ms = 1_000
  ) => ({
    later: { ms, stats: stats({ trades: 950, ...changes }), missed },
  })
  const arrived =
    "Every order reached the exchange a second later than in the result."
  const asItIs = "As it is, it made $0.11 a contract in 900 trades."
  const how = (made: string) =>
    `${arrived} Then the rule ${made} a contract in 950 trades. ${asItIs}`
  const gone =
    "210 orders that may pay no more than the price they saw bought nothing, because the next price in the data was higher or nobody sold any more. At the price they saw they would have made $0.099 a contract."
  const bounds =
    "The data shows that a price moved, not when. The result as it is takes these orders as filled and this run takes them as missed, so the truth lies between the two. An order that may pay more can still fill."

  it("holds when the rule keeps half or more of its profit", () => {
    expect(lineOf("later")).toEqual({
      id: "later",
      name: "Orders a second later",
      answer: "holds",
      title: "With every order a second later the rule still made money",
      detail: `${how("made $0.090")} That leaves 86% of its profit.`,
    })
    // Exactly half is still half.
    expect(
      lineOf("later", later({ net: 545, pnl: 49 * DOLLAR }))
    ).toMatchObject({
      answer: "holds",
      detail: `${how("made $0.055")} That leaves 50% of its profit.`,
    })
  })

  it("goes by the whole profit, not by what a contract makes", () => {
    // Fewer trades that each make as much as before: half the trades, half the profit.
    const fewer = later({ net: 1_090, trades: 400, pnl: 43.6 * DOLLAR })
    expect(lineOf("later", fewer)).toMatchObject({
      answer: "open",
      detail: `${arrived} Then the rule made $0.11 a contract in 400 trades. ${asItIs} That leaves 44% of its profit.`,
    })
  })

  it("stays open when less than half is left", () => {
    expect(
      lineOf("later", later({ net: 544, pnl: 48.9 * DOLLAR }))
    ).toMatchObject({
      answer: "open",
      title:
        "With every order a second later the rule made less than half of what it makes",
      detail: `${how("made $0.054")} That leaves 49% of its profit.`,
    })
  })

  it("fails when nothing is left and no order found its price gone", () => {
    expect(
      lineOf("later", later({ net: -40, pnl: -4 * DOLLAR }))
    ).toMatchObject({
      answer: "fails",
      title: "With every order a second later the rule made no money",
      detail: how("lost $0.004"),
    })
    expect(lineOf("later", later({ net: 0, pnl: 0 })).answer).toBe("fails")
  })

  it("fails when no order filled any more", () => {
    expect(lineOf("later", later({ trades: 0, net: 0, pnl: 0 }))).toMatchObject(
      {
        answer: "fails",
        title: "With every order a second later the rule made no trade",
        detail:
          "Every order reached the exchange a second later than in the result, and none of them filled. What the rule makes depends on being that fast.",
      }
    )
  })

  it("says how many orders found their price gone, and what they would have made", () => {
    const some = later({ net: 800, trades: 760, pnl: 61 * DOLLAR }, GONE)
    expect(lineOf("later", some)).toEqual({
      id: "later",
      name: "Orders a second later",
      answer: "holds",
      title: "With every order a second later the rule still made money",
      detail: `${arrived} ${gone} Without them the rule looked again later and made $0.080 a contract in 760 trades. ${asItIs} That leaves 62% of its profit.`,
    })
    const one = later(
      { net: 800, trades: 899, pnl: 97 * DOLLAR },
      { orders: 1, qty: 3 * CONTRACT, paper: -1.56 * DOLLAR }
    )
    expect(lineOf("later", one).detail).toContain(
      "1 order that may pay no more than the price it saw bought nothing, because the next price in the data was higher or nobody sold any more. At the price it saw it would have lost $0.52 a contract. Without it the rule looked again later and made $0.080 a contract in 899 trades."
    )
  })

  it("stays open when most of the profit depends on such orders", () => {
    const most = later({ net: 300, trades: 700, pnl: 21 * DOLLAR }, GONE)
    expect(lineOf("later", most)).toMatchObject({
      answer: "open",
      title:
        "More than half of the profit depends on orders whose price can be gone a second later",
      detail: `${arrived} ${gone} Without them the rule looked again later and made $0.030 a contract in 700 trades. ${asItIs} That leaves 21% of its profit. ${bounds}`,
    })
  })

  it("stays open when all of the profit depends on such orders", () => {
    const all = later({ net: -40, trades: 700, pnl: -2.8 * DOLLAR }, GONE)
    expect(lineOf("later", all)).toMatchObject({
      answer: "open",
      title:
        "All of the profit depends on orders whose price can be gone a second later",
      detail: `${arrived} ${gone} Without them the rule looked again later and lost $0.004 a contract in 700 trades. ${asItIs} ${bounds}`,
    })
    // Also when the rule never got in again.
    const never = later({ net: 0, trades: 0, pnl: 0 }, GONE)
    expect(lineOf("later", never)).toMatchObject({
      answer: "open",
      title:
        "All of the profit depends on orders whose price can be gone a second later",
      detail: `${arrived} ${gone} Without them the rule made no trade. ${asItIs} ${bounds}`,
    })
  })

  it("says when the rule made no less than it makes as it is", () => {
    const more = later({ net: 1_150, trades: 880, pnl: 101 * DOLLAR }, GONE)
    expect(lineOf("later", more)).toMatchObject({
      answer: "holds",
      detail: `${arrived} ${gone} Without them the rule looked again later and made $0.12 a contract in 880 trades. ${asItIs} That is no less than its profit as it is.`,
    })
  })

  it("holds for a rule that loses as it is and makes money later", () => {
    const losing = {
      ...later({ net: 30, pnl: 2.8 * DOLLAR }),
      real: stats({ net: -50, pnl: -4.5 * DOLLAR }),
    }
    const lostAsItIs = "As it is, it lost $0.005 a contract in 900 trades."
    expect(lineOf("later", losing)).toMatchObject({
      answer: "holds",
      title: "With every order a second later the rule made money",
      detail: `${arrived} Then the rule made $0.003 a contract in 950 trades. ${lostAsItIs}`,
    })
    // And it fails when it loses then too, whatever its orders found.
    const both = {
      ...later({ net: -80, pnl: -7.6 * DOLLAR }, GONE),
      real: stats({ net: -50, pnl: -4.5 * DOLLAR }),
    }
    expect(lineOf("later", both)).toMatchObject({
      answer: "fails",
      title: "With every order a second later the rule made no money",
      detail: `${arrived} ${gone} Without them the rule looked again later and lost $0.008 a contract in 950 trades. ${lostAsItIs}`,
    })
  })

  it("names the time it was given", () => {
    expect(
      lineOf("later", later({ net: 900, pnl: 85 * DOLLAR }, NONE, 2_500))
    ).toMatchObject({
      name: "Orders 2.5 s later",
      title: "With every order 2.5 s later the rule still made money",
    })
    const most = later({ net: 300, trades: 700, pnl: 21 * DOLLAR }, GONE, 2_500)
    expect(lineOf("later", most).title).toBe(
      "More than half of the profit depends on orders whose price can be gone 2.5 s later"
    )
  })
})

describe("fills a cent worse", () => {
  const how = (then: string, asItIs = "made $0.11") =>
    `The same trades, each bought for 1¢ more and, where it got out before the result, sold for 1¢ less. Then the rule ${then} a contract. As it is, it ${asItIs} a contract.`

  it("holds when the rule keeps half or more of its profit", () => {
    expect(lineOf("worse")).toEqual({
      id: "worse",
      name: "Fills 1¢ worse",
      answer: "holds",
      title: "With every fill 1¢ worse the rule still made money",
      detail: `${how("made $0.099")} That leaves 90% of its profit.`,
    })
  })

  it("stays open when less than half is left", () => {
    const thin = {
      real: stats({ net: 180, pnl: 16.2 * DOLLAR }),
      worse: { by: 100, stats: stats({ net: 80, pnl: 7.2 * DOLLAR }) },
    }
    expect(lineOf("worse", thin)).toMatchObject({
      answer: "open",
      title:
        "With every fill 1¢ worse the rule made less than half of what it makes",
      detail: `${how("made $0.008", "made $0.018")} That leaves 44% of its profit.`,
    })
  })

  it("fails when the cent takes all of it", () => {
    const thin = {
      real: stats({ net: 60, pnl: 5.4 * DOLLAR }),
      worse: { by: 100, stats: stats({ net: -40, pnl: -3.6 * DOLLAR }) },
    }
    expect(lineOf("worse", thin)).toMatchObject({
      answer: "fails",
      title: "With every fill 1¢ worse the rule made no money",
      detail: how("lost $0.004", "made $0.006"),
    })
  })

  it("names what it was given", () => {
    const harder = {
      worse: { by: 250, stats: stats({ net: 840, pnl: 75.6 * DOLLAR }) },
    }
    expect(lineOf("worse", harder)).toMatchObject({
      name: "Fills 2.5¢ worse",
      title: "With every fill 2.5¢ worse the rule still made money",
    })
  })
})

describe("checksSummary", () => {
  const lines = (...answers: CheckLine["answer"][]): CheckLine[] =>
    answers.map((answer, i) => ({
      id: `${i}`,
      name: "",
      answer,
      title: "",
      detail: "",
    }))

  it("counts what holds, what fails and what is open", () => {
    expect(checksSummary(checkLines(checksWith()))).toBe("6 of 6 checks hold.")
    expect(checksSummary(lines("holds", "holds", "fails", "open"))).toBe(
      "2 of 4 checks hold, 1 fails and 1 is open."
    )
    expect(
      checksSummary(lines("holds", "fails", "fails", "open", "open"))
    ).toBe("1 of 5 checks hold, 2 fail and 2 are open.")
    expect(checksSummary(lines("fails", "open"))).toBe(
      "0 of 2 checks hold, 1 fails and 1 is open."
    )
  })
})
