import { describe, expect, it } from "vitest"

import { createRandom } from "../math/random"
import { ledgerStats } from "../strategy/compare"
import { triesBar } from "../tries"
import { CENT, CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import {
  type ComparedRun,
  compareRuns,
  inTableOrder,
  type RunToCompare,
  type Standing,
} from "./bot-compare"
import type { LedgerTrade } from "./run-ledger"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Noon in New York, so that the trades of a day stay on it. */
const START = Date.parse("2026-03-02T17:00:00Z")

/** One contract market, held to its result unless it is open. */
const trade = (
  day: number,
  n: number,
  won: boolean | null,
  { cents = 50, contracts = 1, fee = 0 } = {}
): LedgerTrade => {
  const qty = contracts * CONTRACT
  const ts = START + day * DAY + n * 60_000
  const value = cents * CENT * qty
  const fees = fee * CENT * qty
  const payout = won === null ? null : won ? PRICE_ONE * qty : 0
  return {
    ...{ ticker: `MADEUP-D${day}N${n}-00`, leg: null, side: "yes" },
    bought: { qty, price: cents * CENT, value, fees, fromTs: ts, toTs: ts },
    ...{ sold: null, held: qty, end: won === null ? "open" : "held" },
    closeTs: ts + 60_000,
    result: won === null ? null : won ? "yes" : "no",
    ...{ payout, fees },
    pnl: payout === null ? null : payout - value - fees,
    ...{ odds: null, edge: null, gain3m: null },
    ...{ spot: null, strike: null, gap: null },
  }
}

const run = (
  bot: string,
  trades: readonly LedgerTrade[],
  more: Partial<RunToCompare> = {}
): RunToCompare => ({
  ...{ bot, trades, lastedMs: 10 * DAY },
  worth: { kind: "start", worth: 100 * DOLLAR },
  ...more,
})

/** `each` trades on each of `days` days. */
const many = (
  days: number,
  each: number,
  won: (day: number, n: number) => boolean,
  how: Parameters<typeof trade>[3] = {}
): LedgerTrade[] =>
  Array.from({ length: days * each }, (_, at) => {
    const [day, n] = [Math.floor(at / each), at % each]
    return trade(day, n, won(day, n), how)
  })

const first = (runs: RunToCompare[]): ComparedRun => {
  const [one] = compareRuns(runs).runs
  if (!one) throw new Error("Nothing was compared.")
  return one
}
const standingOf = (trades: LedgerTrade[], others = 0): Standing =>
  first([
    run("b00001", trades),
    ...Array.from({ length: others }, (_, n) =>
      run(`c${n}`, [trade(0, n, true)])
    ),
  ]).standing

describe("what is said of a bot", () => {
  it("counts trades, days, and what one contract made after fees", () => {
    const { settled, open, days, each } = first([
      run("b00001", [
        trade(0, 0, true, { cents: 60, contracts: 3, fee: 1 }),
        trade(1, 0, false, { cents: 20, fee: 1 }),
        trade(1, 1, null),
      ]),
    ])
    expect({ settled, open, days }).toEqual({ settled: 2, open: 1, days: 2 })
    // Three contracts made 39 cents each, and one lost 21.
    expect(each?.net).toBeCloseTo(((3 * 39 - 21) / 4) * CENT)
  })

  it("says nothing of a margin while all trades are of one day, and nothing at all without one", () => {
    expect(first([run("b00001", [trade(0, 0, true)])])).toMatchObject({
      standing: "too_early",
      each: { margin: null },
    })
    expect(first([run("b00001", [trade(0, 0, null)])])).toMatchObject({
      ...{ standing: "no_trades", each: null, growth: null },
      ...{ settled: 0, open: 1 },
    })
  })
})

describe("too early to tell", () => {
  // Seven of ten at 50 cents, a little more or less from day to day.
  const good = many(12, 10, (day, n) => n < 7 + (day % 3) - 1)

  it("ends once a result is clear of its margin, above or below zero", () => {
    expect(standingOf(good)).toBe("makes")
    expect(standingOf(many(12, 10, (day, n) => n >= 7 + (day % 3) - 1))).toBe(
      "loses"
    )
    expect(standingOf(many(12, 10, (day, n) => n < 5 + (day % 3) - 1))).toBe(
      "too_early"
    )
  })

  it("asks for 30 trades on 5 days, however good they are", () => {
    const perfect = (days: number, each: number) =>
      standingOf(many(days, each, (day, n) => n > 0 || day % 2 === 0))
    expect(perfect(4, 20)).toBe("too_early")
    expect(perfect(9, 3)).toBe("too_early")
    expect(perfect(9, 20)).toBe("makes")
  })

  it("has the bar of `triesBar` for all bots with a trade that is over, and no less than the margin of its days", () => {
    const stats = ledgerStats(good)
    const marginAmong = (others: number): number => {
      const { tries, runs } = compareRuns([
        run("b00001", good),
        ...Array.from({ length: others }, (_, n) =>
          run(`c${n}`, [trade(0, n, true)])
        ),
        // Nothing that one without a result made could have looked good.
        run("waits", [trade(0, 0, null)]),
      ])
      expect(tries).toBe(others + 1)
      return runs[0]?.each?.margin ?? 0
    }
    expect(marginAmong(0)).toBeCloseTo(
      Math.max(stats.margin, triesBar(stats, 1).margin ?? 0)
    )
    expect(marginAmong(39)).toBeCloseTo(triesBar(stats, 40).margin ?? 0)
    expect(marginAmong(39)).toBeGreaterThan(marginAmong(0))
  })

  it("takes back what it said of one bot when enough others stand beside it", () => {
    const fair = many(8, 10, (day, n) => n < 7 + (day % 3) - 1)
    expect(standingOf(fair)).toBe("makes")
    expect(standingOf(fair, 400)).toBe("too_early")
  })

  it("does not call rare wins that have not come yet a loss, nor rare losses a profit", () => {
    expect(standingOf(many(6, 6, () => false, { cents: 3 }))).toBe("too_early")
    expect(standingOf(many(6, 6, () => true, { cents: 97 }))).toBe("too_early")
    // After 600 that all lost, the wins would have come.
    expect(standingOf(many(20, 30, () => false, { cents: 3 }))).toBe("loses")
  })

  it("is fooled by luck in few of many lists of bots that are worth nothing", () => {
    const random = createRandom(160)
    const LISTS = 150
    let fooled = 0
    for (let list = 0; list < LISTS; list++) {
      const { runs } = compareRuns(
        Array.from({ length: 20 }, (_, n) =>
          run(
            `b${n}`,
            many(10, 5, () => random.uniform() < 0.5)
          )
        )
      )
      if (runs.some(({ standing }) => standing !== "too_early")) fooled++
    }
    expect(fooled / LISTS).toBeLessThan(0.05)
  })
})

describe("growth and the deepest fall", () => {
  // The account of 100 dollars makes 10, loses 22, and makes 11.
  const ten = [
    trade(0, 0, true, { contracts: 20 }),
    trade(1, 0, false, { contracts: 44 }),
    trade(2, 0, true, { contracts: 22 }),
  ]

  it("are parts of the account, and the fall stands in money beside it", () => {
    const { growth, fall } = first([run("b00001", ten, { lastedMs: 2 * DAY })])
    expect(growth).toBeCloseTo(0.99 ** (1 / 2) - 1)
    expect(fall.share).toBeCloseTo(22 / 110)
    expect(fall.money).toBe(22 * DOLLAR)
  })

  it("does not blow up the growth of a run of an hour to a day of 24 of them", () => {
    const { growth } = first([
      run("b00001", ten.slice(0, 1), { lastedMs: HOUR }),
    ])
    expect(growth).toBeCloseTo(0.1)
  })

  it("go by the worth before each result where money was paid in between", () => {
    const events = ten.map(({ ticker }) => ticker.slice(0, -3))
    const worth = new Map<string, number | null>([
      [events[0] ?? "", 100 * DOLLAR],
      // 890 dollars were paid in.
      [events[1] ?? "", 1_000 * DOLLAR],
      [events[2] ?? "", 978 * DOLLAR],
    ])
    const grown = (known: typeof worth) =>
      first([
        run("real", ten, {
          worth: { kind: "log", worth: known },
          lastedMs: DAY,
        }),
      ])
    const { growth, fall } = grown(worth)
    expect(growth).toBeCloseTo(1.1 * (1 - 0.022) * (1 + 11 / 978) - 1)
    expect(fall.share).toBeCloseTo(0.022)
    // One result without a worth: no guess. What fell in money is known all the same.
    expect(grown(new Map([...worth].slice(1)))).toMatchObject({
      growth: null,
      fall: { share: null, money: 22 * DOLLAR },
    })
  })

  it("end at nothing once the account is lost", () => {
    const { growth, fall } = first([
      run("b00001", [trade(0, 0, false, { contracts: 200 })]),
    ])
    expect(growth).toBe(-1)
    expect(fall.share).toBe(1)
  })

  it("are not known without the worth of the account", () => {
    expect(first([run("b00001", ten, { worth: null })])).toMatchObject({
      growth: null,
      fall: { share: null },
    })
  })
})

describe("how alike two bots are", () => {
  const upAndDown = (day: number, n: number): boolean => n < 2 + (day % 3)
  const main = run("paper", many(24, 5, upAndDown))
  const alikeWith = (trades: LedgerTrade[]) =>
    compareRuns([run("b00001", trades), main]).runs[0]?.alike

  it("is the correlation of their days with its range, whatever the size of the account", () => {
    const same = alikeWith(many(24, 5, upAndDown, { contracts: 50 }))
    expect(same).toMatchObject({ kind: "known", days: 24 })
    expect(same?.kind === "known" && same.value).toBeCloseTo(1)
    const other = alikeWith(many(24, 5, (day, n) => !upAndDown(day, n)))
    expect(other?.kind === "known" && other.value).toBeCloseTo(-1)
    const apart = alikeWith(many(24, 5, (day, n) => n < 2 + (day % 2)))
    expect(apart?.kind === "known" && apart.low < 0 && apart.high > 0).toBe(
      true
    )
  })

  it("is too early to tell before 20 days on which both traded", () => {
    expect(alikeWith(many(19, 5, upAndDown))).toEqual({
      ...{ kind: "too_early", days: 19 },
    })
    // Days that never differ cannot go along with anything.
    expect(alikeWith(many(24, 1, () => true))).toEqual({
      ...{ kind: "too_early", days: 24 },
    })
  })

  it("does not hold the main paper bot against itself, and does without one", () => {
    const { runs } = compareRuns([main])
    expect(runs[0]?.alike).toEqual({ kind: "main" })
    expect(first([run("b00001", many(24, 5, upAndDown))]).alike).toEqual({
      ...{ kind: "too_early", days: 0 },
    })
  })
})

describe("the order of the table", () => {
  const row = (id: string, standing: Standing, side: "real" | "paper") => ({
    bot: { id, side },
    standing,
  })

  it("begins with real money and the main paper bot, and goes by certainty and never by profit", () => {
    expect(
      inTableOrder([
        row("b00003", "no_trades", "paper"),
        row("b00004", "too_early", "paper"),
        row("b00005", "loses", "paper"),
        row("b00006", "makes", "paper"),
        row("b00007", "too_early", "paper"),
        row("paper", "too_early", "paper"),
        row("real", "no_trades", "real"),
        row("b00001", "makes", "real"),
      ]).map(({ bot }) => bot.id)
    ).toEqual([
      ...["real", "b00001", "paper"],
      ...["b00006", "b00005", "b00004", "b00007", "b00003"],
    ])
  })
})
