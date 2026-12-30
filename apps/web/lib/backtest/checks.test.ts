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
    held: 880,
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
  edge: [],
  fading: {
    answer: "holding",
    recent: stats({ net: 1_000, days: 28 }),
    before: stats({ net: 1_150, days: 32 }),
    drop: 150,
    margin: 700,
  },
  later: { ms: 1_000, stats: stats({ net: 900, trades: 950 }) },
  worse: { by: 100, stats: stats({ net: 990 }) },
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
  const how =
    "Each run settles the trades again that were held to the result, 880 of 900, each as a fair bet at the price it paid: a contract bought at 60¢ wins 6 times in 10. On average such a run loses its fees and nothing else. In 9 of 10 runs a contract made between a loss of $0.041 and a profit of $0.010. The rule made $0.11 a contract."

  it("holds for a rule that beat 95 in 100 runs on luck alone", () => {
    expect(lineOf("luck")).toMatchObject({
      answer: "holds",
      title: "The rule beat 998 of 1,000 runs on luck alone",
      detail: how,
    })
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.95 } })).toMatchObject({
      answer: "holds",
      title: "The rule beat 950 of 1,000 runs on luck alone",
    })
  })

  it("stays open for a rule that beat most of them, but not 95 in 100", () => {
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.949 } })).toMatchObject({
      answer: "open",
      title:
        "The rule beat 949 of 1,000 runs on luck alone, too few to rule luck out",
      detail: how,
    })
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.5 } }).answer).toBe(
      "open"
    )
  })

  it("fails for a rule that luck alone matched in most runs", () => {
    expect(lineOf("luck", { luck: { ...luck, beaten: 0.3 } })).toMatchObject({
      answer: "fails",
      title: "Luck alone did as well or better in 700 of 1,000 runs",
      detail: how,
    })
  })

  it("says so when no trade was held to its result", () => {
    // Every run is then the real one, and it beats none of them.
    const none = { ...luck, held: 0, beaten: 0, rank: 1_001 }
    expect(lineOf("luck", { luck: none })).toEqual({
      id: "luck",
      name: "Luck in the results",
      answer: "open",
      title: "No trade was held to its result",
      detail:
        "Every trade got out before its contract ended, so no result decided what the rule made. There is no luck of this kind to test.",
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
  const later = (changes: Partial<BacktestStats>, ms = 1_000) => ({
    later: { ms, stats: stats({ trades: 950, ...changes }) },
  })
  const how = (made: string) =>
    `Every order reached the exchange a second later than in the result. Then the rule ${made} a contract in 950 trades. As it is, it made $0.11 a contract.`

  it("holds when the rule keeps half or more of what it makes", () => {
    expect(lineOf("later")).toMatchObject({
      answer: "holds",
      title: "With every order a second later the rule still made money",
      detail: `${how("made $0.090")} That leaves 82% of what a contract makes.`,
    })
    // Exactly half is still half.
    expect(lineOf("later", later({ net: 545 }))).toMatchObject({
      answer: "holds",
      detail: `${how("made $0.055")} That leaves 50% of what a contract makes.`,
    })
  })

  it("stays open when less than half is left", () => {
    expect(lineOf("later", later({ net: 544 }))).toMatchObject({
      answer: "open",
      title:
        "With every order a second later the rule made less than half of what it makes",
      detail: `${how("made $0.054")} That leaves 49% of what a contract makes.`,
    })
  })

  it("fails when nothing is left", () => {
    expect(lineOf("later", later({ net: -40 }))).toMatchObject({
      answer: "fails",
      title: "With every order a second later the rule made no money",
      detail: how("lost $0.004"),
    })
    expect(lineOf("later", later({ net: 0 })).answer).toBe("fails")
  })

  it("fails when no order filled any more", () => {
    expect(lineOf("later", later({ trades: 0, net: 0 }))).toMatchObject({
      answer: "fails",
      title: "With every order a second later the rule made no trade",
      detail:
        "Every order reached the exchange a second later than in the result, and none of them filled. What the rule makes depends on being that fast.",
    })
  })

  it("holds for a rule that loses as it is and makes money later", () => {
    const losing = { ...later({ net: 30 }), real: stats({ net: -50 }) }
    expect(lineOf("later", losing)).toMatchObject({
      answer: "holds",
      title: "With every order a second later the rule made money",
      detail:
        "Every order reached the exchange a second later than in the result. Then the rule made $0.003 a contract in 950 trades. As it is, it lost $0.005 a contract.",
    })
  })

  it("names the time it was given", () => {
    expect(lineOf("later", later({ net: 900 }, 2_500))).toMatchObject({
      name: "Orders 2.5 s later",
      title: "With every order 2.5 s later the rule still made money",
    })
  })
})

describe("fills a cent worse", () => {
  it("holds when the rule keeps half or more of what it makes", () => {
    expect(lineOf("worse")).toEqual({
      id: "worse",
      name: "Fills 1¢ worse",
      answer: "holds",
      title: "With every fill 1¢ worse the rule still made money",
      detail:
        "The same trades, each bought for 1¢ more and, where it got out before the result, sold for 1¢ less. Then the rule made $0.099 a contract. As it is, it made $0.11 a contract. That leaves 90% of what a contract makes.",
    })
  })

  it("fails when the cent takes all of it", () => {
    const thin = {
      real: stats({ net: 60 }),
      worse: { by: 100, stats: stats({ net: -40 }) },
    }
    expect(lineOf("worse", thin)).toMatchObject({
      answer: "fails",
      title: "With every fill 1¢ worse the rule made no money",
      detail:
        "The same trades, each bought for 1¢ more and, where it got out before the result, sold for 1¢ less. Then the rule lost $0.004 a contract. As it is, it made $0.006 a contract.",
    })
  })

  it("names what it was given", () => {
    const harder = { worse: { by: 250, stats: stats({ net: 840 }) } }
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
