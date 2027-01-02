import { describe, expect, it } from "vitest"

import { CONTRACT, DOLLAR } from "../units"
import { statementOf } from "./statement"
import type { StatementOptions } from "./statement"
import type {
  AccountLedger,
  LedgerFill,
  LedgerTransfer,
} from "./statement-cash"
import { ENOUGH_DAYS, medianOf, METRICS } from "./statement-performance"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Noon in New York on 1 December 2026. */
const NOON = Date.UTC(2026, 11, 1, 17)

let next = 0
const fill = (more: Partial<LedgerFill>): LedgerFill => ({
  ...{ id: `f${(next += 1)}`, orderId: `o${next}`, ticker: "KXBTC15M-A" },
  ...{ book: "bid", price: 5_000, qty: 10 * CONTRACT, fee: 0, maker: false },
  ...{ ts: NOON, subaccount: null, by: "bot", bot: "real", strategy: "Dip" },
  ...more,
})
const paid = (more: Partial<LedgerTransfer>): LedgerTransfer => ({
  ...{ id: `d${(next += 1)}`, kind: "deposit", ts: NOON - DAY },
  ...{ amount: 100 * DOLLAR, fee: 0, method: "ach", state: "done" },
  ...more,
})
const EMPTY: AccountLedger = {
  ...{ fills: [], settlements: [], ends: {}, transfers: [], cash: null },
}
const ALL: StatementOptions = {
  ...{ from: null, to: "2027-02-28", manual: true, balances: true },
}

/** One trade of ten contracts for 50 cents each on a market of its own: it makes $5 or loses $5. */
function trades(
  results: readonly ("yes" | "no")[],
  more: (at: number) => Partial<LedgerFill> = () => ({})
): Pick<AccountLedger, "fills" | "ends"> {
  const fills = results.map((_, at) =>
    fill({ ticker: `KXBTC15M-${at}`, ts: NOON + at * DAY, ...more(at) })
  )
  return {
    fills,
    ends: Object.fromEntries(
      fills.map(({ ticker, ts }, at) => [
        ticker,
        { result: results[at] ?? null, ts: ts + HOUR / 4 },
      ])
    ),
  }
}

describe("the numbers of the trades", () => {
  it("counts the typical win and loss, and what a trade and a contract made", () => {
    const { performance } = statementOf(
      {
        ...EMPTY,
        ...trades(["yes", "no", "yes"], () => ({ fee: 0.2 * DOLLAR })),
      },
      ALL
    )
    expect(performance).toMatchObject({
      ...{ gross: 5 * DOLLAR, fees: 0.6 * DOLLAR, net: 4.4 * DOLLAR },
      ...{ medianWin: 4.8 * DOLLAR, medianLoss: 5.2 * DOLLAR },
      ...{ contracts: 30 * CONTRACT, perTrade: 1_466_667 },
      heldMs: { average: HOUR / 4, median: HOUR / 4 },
    })
    // $4.40 over 30 contracts: 14.67 cents each, in price units.
    expect(performance.perContract).toBeCloseTo(1_466.67, 1)
  })

  it("takes the middle one, and of two the one between them", () => {
    expect(medianOf([9, 1, 2])).toBe(2)
    expect(medianOf([4, 1, 2, 9])).toBe(3)
    expect(medianOf([])).toBeNull()
  })

  it("says how long the profit stayed below its highest point", () => {
    const of = (results: ("yes" | "no")[]) =>
      statementOf({ ...EMPTY, ...trades(results) }, ALL).performance.fall
    expect(of(["yes", "no", "no", "yes", "yes"])).toEqual({
      ...{ amount: 10 * DOLLAR, fromTs: NOON, lowTs: NOON + 2 * DAY },
      ...{ backTs: NOON + 4 * DAY, lastedMs: 4 * DAY },
    })
    // Never back: it lasts until the last trade.
    expect(of(["no", "no", "yes"])).toMatchObject({
      ...{ fromTs: null, backTs: null, lastedMs: 2 * DAY },
    })
    expect(of(["yes", "yes"])).toBeNull()
  })

  it("puts trades together by what they share, and every grouping adds up to the whole", () => {
    const ledger = {
      ...EMPTY,
      ...trades(["yes", "no", "yes", "no"], (at) => ({
        bot: at < 2 ? "real" : "b00001",
        strategy: at % 2 === 0 ? "Dip" : "Climb",
        ts: NOON + at * 7 * HOUR,
        fee: 0.1 * DOLLAR,
      })),
    }
    const { performance, stats } = statementOf(ledger, {
      ...ALL,
      factsOf: () => ({ asset: "Bitcoin", kind: "15 minutes" }),
    })
    const { groups } = performance
    for (const list of Object.values(groups))
      expect(list.reduce((total, { net }) => total + net, 0)).toBe(stats.net)
    expect(groups.strategy.map(({ name, net }) => [name, net])).toEqual([
      ["Dip", 9.8 * DOLLAR],
      ["Climb", -10.2 * DOLLAR],
    ])
    expect(groups.asset.map(({ name }) => name)).toEqual(["Bitcoin"])
    expect(groups.bot.map(({ name }) => name).sort()).toEqual([
      "b00001",
      "real",
    ])
    expect(groups.price.map(({ name }) => name)).toEqual(["50¢ to 59¢"])
    // Noon, 7 PM, 2 AM and 9 AM in New York.
    expect(groups.hour.map(({ name }) => name.slice(0, 2))).toEqual([
      ...["02", "09", "12", "19"],
    ])
    // 1 December 2026 is a Tuesday.
    expect(groups.week.map(({ name }) => name)).toEqual(["2026-11-30"])
    expect(groups.month.map(({ name }) => name)).toEqual(["2026-12"])
  })

  it("shows ratios and growth only once there are enough days", () => {
    const cycle = (count: number) =>
      Array.from({ length: count }, (_, at): "yes" | "no" =>
        at % 3 === 0 ? "no" : "yes"
      )
    const few = statementOf(
      { ...EMPTY, ...trades(cycle(ENOUGH_DAYS - 1)), cash: 145 * DOLLAR },
      ALL
    ).performance
    expect(few).toMatchObject({
      ...{ spanDays: ENOUGH_DAYS - 1, sharpe: null, sortino: null },
      timeWeighted: null,
    })
    const enough = statementOf(
      {
        ...{ ...EMPTY, ...trades(cycle(ENOUGH_DAYS)) },
        ...{ transfers: [paid({})], cash: 150 * DOLLAR },
      },
      ALL
    ).performance
    // Twenty days of +5 and ten of -5: the average is 5/3.
    const mean = 5 / 3
    const spread = Math.sqrt((20 * (5 - mean) ** 2 + 10 * (5 + mean) ** 2) / 29)
    expect(enough.sharpe).toBeCloseTo((mean / spread) * Math.sqrt(365), 6)
    expect(enough.sortino).toBeCloseTo(
      (mean / Math.sqrt((10 * 25) / 30)) * Math.sqrt(365),
      6
    )
    expect(enough.timeWeighted).toBeCloseTo(0.5, 9)
  })

  it("grows by the trades alone when money is paid in on the way", () => {
    // $100 becomes $110 in the first two days, then $110 come in, then 28 even days of two trades.
    const { fills, ends } = trades([
      "yes",
      "yes",
      ...Array.from({ length: 28 }, (_, at): "yes" | "no" =>
        at % 2 ? "yes" : "no"
      ),
    ])
    const { performance } = statementOf(
      {
        ...{ ...EMPTY, fills, ends },
        transfers: [
          paid({}),
          paid({ ts: NOON + 1.5 * DAY, amount: 110 * DOLLAR }),
        ],
        cash: 220 * DOLLAR,
      },
      ALL
    )
    expect(performance.timeWeighted).toBeCloseTo(0.1, 9)
  })

  it("has no growth for a part of an account", () => {
    const { fills, ends } = trades(
      Array.from({ length: 31 }, () => "yes" as const)
    )
    const byHand = fill({ ts: NOON, by: "manual", bot: null, ticker: "X-1" })
    const ledger = {
      ...{ ...EMPTY, fills: [...fills, byHand], ends },
      ...{ transfers: [paid({})], cash: 250 * DOLLAR },
    }
    expect(
      statementOf(ledger, { ...ALL, manual: false }).performance.timeWeighted
    ).toBeNull()
    expect(
      statementOf(ledger, { ...ALL, bots: ["real"] }).performance.timeWeighted
    ).toBeNull()
  })

  it("defines every number that a statement shows", () => {
    expect(new Set(METRICS.map(([name]) => name)).size).toBe(METRICS.length)
    for (const [, meaning] of METRICS) expect(meaning).toMatch(/\.$/)
  })
})

describe("bots and trades by hand", () => {
  const ledger: AccountLedger = {
    ...EMPTY,
    fills: [
      fill({ ticker: "M-1" }),
      // The owner buys the other side of what the bot holds.
      fill({
        ...{ ticker: "M-1", book: "ask", price: 7_000, ts: NOON + 1_000 },
        ...{ by: "manual", bot: null, strategy: null },
      }),
      fill({
        ticker: "M-1",
        bot: "b00001",
        ts: NOON + 2_000,
        strategy: "Climb",
      }),
    ],
    ends: { "M-1": { result: "yes", ts: NOON + HOUR } },
    transfers: [paid({})],
    cash: 107 * DOLLAR,
  }

  it("keeps a trade of each bot apart, and what no bot placed as a trade of its own", () => {
    const made = statementOf(ledger, ALL)
    expect(made.trades.map(({ bot, by, pnl }) => [bot, by, pnl])).toEqual([
      ["real", "bot", 5 * DOLLAR],
      [null, "manual", -3 * DOLLAR],
      ["b00001", "bot", 5 * DOLLAR],
    ])
    expect(made.cash).toMatchObject({ trading: 7 * DOLLAR, unexplained: 0 })
  })

  it("shows the trades of the chosen bots, and no balance, because the account is shared", () => {
    const made = statementOf(ledger, { ...ALL, bots: ["b00001"] })
    expect(made.trades.map(({ bot }) => bot)).toEqual(["b00001"])
    expect(made.confirms).toHaveLength(1)
    expect(made.cash).toBeNull()
    expect(made.ledger).toBeNull()
    expect(made.confirms[0]?.balance).toBeNull()
  })

  it("says when a trade was entered and left, and what came back", () => {
    const sold: AccountLedger = {
      ...EMPTY,
      fills: [
        fill({ ticker: "M-2", orderId: "a", fee: 0.1 * DOLLAR }),
        fill({
          ...{ ticker: "M-2", orderId: "b", book: "ask", price: 6_500 },
          ...{ ts: NOON + 60_000, fee: 0.1 * DOLLAR },
        }),
      ],
    }
    expect(statementOf(sold, ALL).trades[0]).toMatchObject({
      ...{ entryTs: NOON, exitTs: NOON + 60_000, orders: ["a", "b"] },
      ...{ proceeds: 6.5 * DOLLAR, exitPrice: 6_500, pnl: 1.3 * DOLLAR },
      strategies: ["Dip"],
    })
    const [real] = statementOf(ledger, ALL).trades
    expect(real).toMatchObject({ exitTs: NOON + HOUR, exitPrice: 10_000 })
  })
})

describe("what was open when the period ended", () => {
  /** Bought a minute before midnight in New York, and over a quarter of an hour later. */
  const late = Date.UTC(2026, 11, 2, 4, 59)
  const ledger: AccountLedger = {
    ...EMPTY,
    fills: [fill({ ticker: "M-9", ts: late, price: 4_000, book: "ask" })],
    ends: { "M-9": { result: "no", ts: late + HOUR / 4 } },
    ...{ transfers: [paid({})], cash: 104 * DOLLAR },
  }

  it("is listed with its cost and its value then, and is gone a day later", () => {
    const made = statementOf(ledger, {
      ...{ ...ALL, from: "2026-12-01", to: "2026-12-01" },
      marks: { "M-9": { bid: 2_800, ask: 3_000 } },
    })
    expect(made.open).toEqual([
      {
        ...{ ticker: "M-9", bot: "real", by: "bot", side: "no" },
        ...{ qty: 10 * CONTRACT, cost: 6 * DOLLAR, value: 7 * DOLLAR },
        entryTs: late,
      },
    ])
    // The purchase left the account on the first day, and the market paid on the second.
    expect(made.cash).toMatchObject({
      closing: 94 * DOLLAR,
      trading: -6 * DOLLAR,
    })
    const after = statementOf(ledger, {
      ...{ ...ALL, from: "2026-12-02", to: "2026-12-02" },
    })
    expect(after.open).toEqual([])
    expect(after.cash).toMatchObject({
      opening: 94 * DOLLAR,
      trading: 10 * DOLLAR,
    })
  })

  it("has no value when nobody knows the price of that moment", () => {
    const made = statementOf(ledger, { ...ALL, to: "2026-12-01" })
    expect(made.open[0]?.value).toBeNull()
  })
})

describe("the cash of a statement", () => {
  const all = (ledger: Partial<AccountLedger>, more = ALL) =>
    statementOf({ ...EMPTY, ...ledger }, more).cash

  it("adds up: start, payments, profit before fees, fees and the unexplained make the end", () => {
    const cash = all({
      fills: [fill({ fee: 0.3 * DOLLAR })],
      ends: { "KXBTC15M-A": { result: "yes", ts: NOON + HOUR } },
      transfers: [
        paid({ fee: 2 * DOLLAR }),
        paid({ kind: "withdrawal", amount: 20 * DOLLAR, ts: NOON + DAY }),
        paid({ kind: "credit", amount: 3 * DOLLAR, method: "bonus" }),
        paid({ kind: "interest", amount: 0.5 * DOLLAR, source: "entered" }),
        paid({ kind: "move", way: "out", amount: 10 * DOLLAR }),
      ],
      cash: 77.2 * DOLLAR,
    })
    expect(cash).toEqual({
      ...{ opening: 0, closing: 77.2 * DOLLAR },
      ...{ deposits: 100 * DOLLAR, depositFees: 2 * DOLLAR },
      ...{ withdrawals: 20 * DOLLAR, credits: 3 * DOLLAR },
      ...{ interest: 0.5 * DOLLAR, moves: -10 * DOLLAR, started: 0 },
      ...{ trading: 4.7 * DOLLAR, fees: 0.3 * DOLLAR },
      ...{ unexplained: 1 * DOLLAR, unexplainedBefore: 0 },
    })
  })

  it("names what came before the first line in the period that has it, and keeps it in the start of later ones", () => {
    const ledger = {
      transfers: [paid({ ts: NOON }), paid({ ts: NOON + 2 * DAY })],
      cash: 207 * DOLLAR,
    }
    expect(all(ledger)).toMatchObject({ opening: 0, unexplained: 7 * DOLLAR })
    expect(all(ledger, { ...ALL, from: "2026-12-02" })).toMatchObject({
      ...{ opening: 107 * DOLLAR, unexplained: 0 },
      unexplainedBefore: 7 * DOLLAR,
    })
  })

  it("finds cash that changed between two readings, on the day of the later one", () => {
    const looks = [
      { ts: NOON, cash: 100 * DOLLAR },
      { ts: NOON + DAY, cash: 96 * DOLLAR },
    ]
    const ledger = { transfers: [paid({})], looks, cash: 96 * DOLLAR }
    expect(
      all(ledger, { ...ALL, from: "2026-12-02", to: "2026-12-02" })
    ).toMatchObject({
      ...{ opening: 100 * DOLLAR, closing: 96 * DOLLAR },
      unexplained: -4 * DOLLAR,
    })
    // A reading right beside a movement says nothing: the exchange writes the two at different moments.
    expect(
      all({
        ...ledger,
        transfers: [
          paid({}),
          paid({ ts: NOON + DAY + 60_000, amount: DOLLAR }),
        ],
        cash: 101 * DOLLAR,
      })
    ).toMatchObject({ unexplained: 0 })
  })

  it("puts an entered line where the cash changed on its day, and explains that change with it", () => {
    const entered = paid({
      ...{ kind: "interest", amount: 2 * DOLLAR, source: "entered" },
      ts: NOON + DAY,
    })
    const ledger = {
      transfers: [paid({}), entered],
      looks: [
        { ts: NOON, cash: 100 * DOLLAR },
        { ts: NOON + DAY - 3 * HOUR, cash: 100 * DOLLAR },
        { ts: NOON + DAY - 2 * HOUR, cash: 102 * DOLLAR },
        { ts: NOON + DAY + 2 * HOUR, cash: 102 * DOLLAR },
      ],
      cash: 102 * DOLLAR,
    }
    const made = statementOf({ ...EMPTY, ...ledger }, ALL)
    expect(made.cash).toMatchObject({ unexplained: 0, closing: 102 * DOLLAR })
    expect(made.ledger?.map(({ kind }) => kind)).toEqual([
      "deposit",
      "interest",
    ])
    // Another amount explains nothing: both stay as they are.
    const other = statementOf(
      {
        ...EMPTY,
        ...ledger,
        transfers: [paid({}), { ...entered, amount: DOLLAR }],
      },
      ALL
    )
    expect(other.cash?.unexplained).toBe(DOLLAR)
  })

  it("counts a payment only once it is done", () => {
    const made = statementOf(
      {
        ...EMPTY,
        transfers: (["waiting", "failed", "returned", "done"] as const).map(
          (state) => paid({ state, amount: 50 * DOLLAR, fee: DOLLAR })
        ),
        cash: 49 * DOLLAR,
      },
      ALL
    )
    expect(made.cash).toMatchObject({
      ...{ deposits: 50 * DOLLAR, depositFees: DOLLAR, unexplained: 0 },
    })
    expect(made.ledger?.map(({ cash }) => cash)).toEqual([
      ...[0, 0, 0, 49 * DOLLAR],
    ])
  })

  it("keeps a move between two parts of the account as a line that changed nothing", () => {
    const made = statementOf(
      {
        ...EMPTY,
        transfers: [paid({}), paid({ kind: "move", amount: 30 * DOLLAR })],
        cash: 100 * DOLLAR,
      },
      ALL
    )
    expect(made.cash).toMatchObject({ moves: 0, unexplained: 0 })
    expect(made.ledger).toHaveLength(2)
  })

  it("says which lists the exchange did not give", () => {
    const unread = [{ list: "Moves", problem: "403" }]
    expect(statementOf({ ...EMPTY, unread }, ALL).unread).toEqual(unread)
  })
})
