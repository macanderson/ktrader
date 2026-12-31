import { describe, expect, it } from "vitest"

import {
  type AccountBooks,
  booksAgreement,
  type BooksDifference,
  compareAccount,
  compareResults,
  endedDays,
  type MarketBooks,
  MOST_DIFFERENCES,
  type OrderBooks,
  type Settlement,
} from "./books-check"

const HOUR = 60 * 60_000
/** Noon in New York on 29 December 2026. */
const NOON = Date.UTC(2026, 11, 29, 17)
const DAY = "2026-12-29"
const NOW = NOON + 24 * HOUR

/** 10 contracts of YES at 40 cents, with a fee of 17 cents. */
const order = (over: Partial<OrderBooks> = {}): OrderBooks => ({
  orderId: "order-1",
  ticker: "MARKET",
  ts: NOON,
  qty: 1_000,
  value: 4_000_000,
  fees: 170_000,
  ...over,
})
const market = (over: Partial<MarketBooks> = {}): MarketBooks => ({
  ticker: "MARKET",
  held: 1_000,
  traded: 1_000,
  result: "yes",
  closeTs: NOON + HOUR,
  isFollowed: true,
  ...over,
})
const settlement = (over: Partial<Settlement> = {}): Settlement => ({
  ticker: "MARKET",
  ts: NOON + HOUR,
  result: "yes",
  held: 1_000,
  paid: 10_000_000,
  ...over,
})

const compare = (
  booked: Partial<AccountBooks["booked"]>,
  kalshi: Partial<AccountBooks["kalshi"]>,
  days = [DAY]
) =>
  compareAccount(
    days,
    {
      booked: { orders: [order()], markets: [market()], ...booked },
      kalshi: { orders: [order()], settlements: [settlement()], ...kalshi },
    },
    NOW
  )
const differences = (
  booked: Partial<AccountBooks["booked"]>,
  kalshi: Partial<AccountBooks["kalshi"]>
): BooksDifference[] | undefined => compare(booked, kalshi)[0]?.differences

const about = { ticker: "MARKET", orderId: "order-1" }

describe("the days that are over", () => {
  const names = (from: number, until: number) =>
    endedDays(from, until).map(({ day }) => day)

  it("are New York's, from the first one touched to the last one that ended", () => {
    const midnight = NOON - 12 * HOUR
    expect(endedDays(NOON - 48 * HOUR, NOON)).toEqual([
      {
        day: "2026-12-27",
        from: midnight - 48 * HOUR,
        to: midnight - 24 * HOUR,
      },
      { day: "2026-12-28", from: midnight - 24 * HOUR, to: midnight },
    ])
    expect(endedDays(NOON, NOON + HOUR)).toEqual([])
  })

  it("are complete over both changes of the clock", () => {
    const spring = Date.UTC(2026, 2, 7, 17)
    expect(names(spring, spring + 72 * HOUR)).toEqual([
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
    ])
    const autumn = Date.UTC(2026, 9, 31, 16)
    expect(names(autumn, autumn + 72 * HOUR)).toEqual([
      "2026-10-31",
      "2026-11-01",
      "2026-11-02",
    ])
  })
})

describe("the account at Kalshi", () => {
  it("agrees, and the day says what was compared", () => {
    const totals = {
      contracts: 1_000,
      value: 4_000_000,
      fees: 170_000,
      payouts: 10_000_000,
    }
    expect(compare({}, {})).toEqual([
      {
        day: DAY,
        comparedTs: NOW,
        orders: 1,
        markets: 1,
        runs: 0,
        unfollowed: 0,
        waiting: 0,
        totals: { booked: totals, kalshi: totals },
        differences: [],
        more: 0,
      },
    ])
  })

  it("misses no payout on a market that nobody could ask it about, and the day waits for that", () => {
    const unasked = new Set(["MARKET"])
    // A person may have sold what the bot held. Only the result says so.
    expect(compare({}, { settlements: [], unasked })).toMatchObject([
      { orders: 1, markets: 0, waiting: 1, differences: [] },
    ])
    expect(differences({}, { settlements: [] })).toMatchObject([
      { kind: "payout", kalshi: null },
    ])
    // A payout that is there needs no answer.
    expect(compare({}, { unasked })).toMatchObject([
      { markets: 1, waiting: 0, differences: [] },
    ])
  })

  it("has a fill that ktrader lacks, and paid for its contracts as well", () => {
    expect(
      differences(
        {
          orders: [order({ qty: 600, value: 2_400_000, fees: 100_000 })],
          markets: [market({ held: 600 })],
        },
        {}
      )
    ).toEqual([
      { kind: "contracts", ...about, booked: 600, kalshi: 1_000 },
      {
        kind: "payout",
        ticker: "MARKET",
        orderId: null,
        booked: 6_000_000,
        kalshi: 10_000_000,
      },
    ])
  })

  it("has an order that ktrader lacks altogether, and paid for it", () => {
    expect(differences({ orders: [], markets: [] }, {})).toEqual([
      { kind: "contracts", ...about, booked: null, kalshi: 1_000 },
      {
        kind: "payout",
        ticker: "MARKET",
        orderId: null,
        booked: null,
        kalshi: 10_000_000,
      },
    ])
  })

  it("lacks an order that ktrader booked", () => {
    expect(differences({}, { orders: [], settlements: [] })).toEqual([
      { kind: "contracts", ...about, booked: 1_000, kalshi: null },
      {
        kind: "payout",
        ticker: "MARKET",
        orderId: null,
        booked: 10_000_000,
        kalshi: null,
      },
    ])
  })

  it("took another fee or another price, a cent or more apart", () => {
    const kalshi = order({ fees: 180_000, value: 4_010_000 })
    expect(differences({}, { orders: [kalshi] })).toEqual([
      { kind: "value", ...about, booked: 4_000_000, kalshi: 4_010_000 },
      { kind: "fee", ...about, booked: 170_000, kalshi: 180_000 },
    ])
    const near = order({ fees: 179_999, value: 4_009_999 })
    expect(differences({}, { orders: [near] })).toEqual([])
  })

  it("names what adds up to a cent over the whole day", () => {
    const both = (fees: number) => [
      order({ fees }),
      order({ fees, orderId: "order-2" }),
    ]
    expect(
      differences(
        { orders: both(170_000), markets: [] },
        { orders: both(175_000), settlements: [] }
      )
    ).toEqual([
      {
        kind: "fee",
        ticker: null,
        orderId: null,
        booked: 340_000,
        kalshi: 350_000,
      },
    ])
  })

  it("paid what ktrader has no result for, a loss as well", () => {
    const payout = { kind: "payout", ticker: "MARKET", orderId: null }
    const open = [market({ result: null })]
    expect(differences({ markets: open }, {})).toEqual([
      { ...payout, booked: null, kalshi: 10_000_000 },
    ])
    const lost = settlement({ result: "no", paid: 0 })
    expect(differences({ markets: open }, { settlements: [lost] })).toEqual([
      { ...payout, booked: null, kalshi: 0 },
    ])
    expect(differences({}, { settlements: [lost] })).toEqual([
      { ...payout, booked: 10_000_000, kalshi: 0 },
    ])
  })

  describe("with bots that hold one market in two accounts", () => {
    /** 3 contracts in the first one and 2 in the other. ktrader knows of 5 and not where they are. */
    const orders = [
      order({ qty: 300 }),
      order({ orderId: "order-2", qty: 200 }),
    ]
    const kalshi = orders.map((one, at) => ({ ...one, subaccount: 1 + at }))
    const first = settlement({ subaccount: 1, held: 300, paid: 3_000_000 })
    const second = settlement({ subaccount: 2, held: 200, paid: 2_000_000 })
    const booked = { orders, markets: [market({ held: 500 })] }
    const missing = {
      ...{ kind: "payout", ticker: "MARKET", orderId: null },
      ...{ booked: 5_000_000, kalshi: 3_000_000 },
    }

    it.each([
      ["paid nothing for what is in one of them", { ...second, paid: 0 }],
      ["settled nothing in one of them", null],
    ])("%s", (_, other) => {
      for (const rows of [
        [first, other],
        [other, first],
      ]) {
        const settlements = rows.filter((row) => row !== null)
        expect(differences(booked, { orders: kalshi, settlements })).toEqual([
          missing,
        ])
      }
    })

    it("paid for both, also after a person sold what was in one", () => {
      const sold = { ...second, held: null, paid: null }
      for (const other of [second, sold])
        expect(
          compare(booked, { orders: kalshi, settlements: [first, other] })
        ).toMatchObject([
          {
            ...{ markets: 1, waiting: 0, differences: [] },
            totals: { kalshi: { payouts: 5_000_000 } },
          },
        ])
    })

    it("paid each side of the market where the bots bet against each other", () => {
      const against = [orders[0], { ...orders[1], qty: -200 }].map((one) =>
        order(one)
      )
      const rows = [first, { ...second, held: -200, paid: 0 }]
      expect(
        differences(
          { orders: against, markets: [market({ held: 100 })] },
          {
            orders: against.map((one, at) => ({ ...one, subaccount: 1 + at })),
            settlements: rows,
          }
        )
      ).toEqual([])
    })

    it("is not called wrong when nobody knows what is where", () => {
      // The bots bought 4 more before the orders that are known.
      const markets = [market({ held: 900 })]
      const settlements = [first, { ...second, held: 600, paid: 6_000_000 }]
      expect(
        differences({ orders, markets }, { orders: kalshi, settlements })
      ).toEqual([])
    })
  })

  it("has not paid a payout that ktrader booked", () => {
    expect(differences({}, { settlements: [] })).toEqual([
      {
        kind: "payout",
        ticker: "MARKET",
        orderId: null,
        booked: 10_000_000,
        kalshi: null,
      },
    ])
    // Nothing was due for a loss.
    expect(
      differences({ markets: [market({ result: "no" })] }, { settlements: [] })
    ).toEqual([])
  })

  it("has not paid for a market that ended in between", () => {
    const between = [market({ result: 2_500 })]
    expect(differences({ markets: between }, { settlements: [] })).toEqual([
      {
        kind: "payout",
        ticker: "MARKET",
        orderId: null,
        booked: 2_500_000,
        kalshi: null,
      },
    ])
  })

  it("puts a payout that Kalshi never made on the day of the close", () => {
    const evening = [market({ closeTs: NOON + 11 * HOUR })]
    expect(
      compare({ markets: evening }, { settlements: [] }, [DAY, "2026-12-30"])
    ).toMatchObject([
      { day: DAY, markets: 1, differences: [{ kind: "payout", kalshi: null }] },
      { day: "2026-12-30", markets: 0, differences: [] },
    ])
  })

  it("leaves a market whose result nobody follows to the profit of the run", () => {
    const open = [market({ result: null, isFollowed: false })]
    const [day] = compare({ markets: open }, {})
    expect(day).toMatchObject({
      ...{ orders: 1, markets: 0, unfollowed: 1, waiting: 0 },
      differences: [],
    })
    // It counts on neither side, or the sums of the day would differ.
    expect(day?.totals?.kalshi.payouts).toBe(0)
    // Its contracts and its fees are compared all the same.
    expect(
      differences(
        { orders: [order({ fees: 0 })], markets: open },
        { orders: [order()] }
      )
    ).toMatchObject([{ kind: "fee" }])
  })

  it("waits for a market that was held to the end while nobody knows its result", () => {
    const at = (held: number) =>
      compare(
        { markets: [market({ result: null, held })] },
        { settlements: [] }
      )[0]
    expect(at(1_000)).toMatchObject({ waiting: 1, markets: 0, differences: [] })
    // With nothing left at the close, nothing is due.
    expect(at(0)).toMatchObject({ waiting: 0, markets: 0, differences: [] })
  })

  it("has what the runs made on the day, with every kind of contract", () => {
    const gap = { ticker: "MARKET", booked: 5_830_000, kalshi: -4_170_000 }
    const profit = { day: DAY, runId: "m1", gap: null, unknown: [] }
    const [day] = compareAccount(
      [DAY],
      {
        booked: { orders: [], markets: [] },
        kalshi: { orders: [], settlements: [] },
      },
      NOW,
      [
        profit,
        { ...profit, runId: "m2", gap },
        { ...profit, runId: "m3", unknown: ["A", "B"] },
        { ...profit, day: "2026-12-28", gap },
      ]
    )
    expect(day).toMatchObject({ runs: 2, waiting: 2 })
    expect(day?.differences).toEqual([
      { kind: "profit", ...gap, orderId: null, runId: "m2" },
    ])
  })

  it("counts contracts of NO and a market that ended in between", () => {
    const sold = order({ qty: -1_000 })
    const no = settlement({ held: -1_000, result: "no" })
    const booked = {
      orders: [sold],
      markets: [market({ held: -1_000, result: "no" })],
    }
    expect(differences(booked, { orders: [sold], settlements: [no] })).toEqual(
      []
    )
    const between = settlement({ result: 2_500, paid: 2_500_000 })
    expect(
      differences(
        { markets: [market({ result: 2_500 })] },
        { settlements: [between] }
      )
    ).toEqual([])
  })

  it("leaves what a person traded in the same market to that person", () => {
    // The person bought 5 more by hand, or sold those of the bot.
    for (const own of [
      settlement({ held: 1_500, paid: 15_000_000 }),
      settlement({ held: 0, paid: 0 }),
      settlement({ held: null, paid: null }),
    ])
      expect(differences({}, { settlements: [own] })).toEqual([])
  })

  it("waits with a settlement that names no result and no amount", () => {
    const open = settlement({ result: null, paid: null })
    expect(compare({}, { settlements: [open] })).toMatchObject([
      { waiting: 1, markets: 0, differences: [] },
    ])
  })

  it("puts an order on the day of its first fill and a payout on the day it was settled", () => {
    const late = {
      orders: [order({ ts: NOON + 11 * HOUR })],
      markets: [market({ closeTs: NOON + 13 * HOUR })],
    }
    const days = compare(
      // ktrader heard of the fill a little later, on the next day.
      { ...late, orders: [order({ ts: NOON + 12 * HOUR })] },
      {
        orders: late.orders,
        settlements: [settlement({ ts: NOON + 13 * HOUR })],
      },
      [DAY, "2026-12-30"]
    )
    expect(days).toMatchObject([
      { day: DAY, orders: 1, markets: 0, differences: [] },
      { day: "2026-12-30", orders: 0, markets: 1, differences: [] },
    ])
  })

  it("does not grow without end", () => {
    const orders = Array.from({ length: MOST_DIFFERENCES + 3 }, (_, i) =>
      order({ orderId: `order-${i}` })
    )
    const [day] = compare(
      { orders: [], markets: [] },
      { orders, settlements: [] }
    )
    expect(day?.differences).toHaveLength(MOST_DIFFERENCES)
    expect(day?.more).toBe(3)
  })
})

describe("the results in ktrader's journal, for what the bot on paper traded", () => {
  const closeTs = NOON + HOUR
  const results = (
    booked: Partial<MarketBooks>,
    result: "yes" | "no" | number | null
  ) =>
    compareResults(
      [DAY],
      [market(booked)],
      [{ ticker: "MARKET", closeTs, settledTs: closeTs, result }],
      NOW
    )

  it("agree with what Kalshi published", () => {
    expect(results({}, "yes")).toEqual([
      {
        day: DAY,
        comparedTs: NOW,
        orders: 0,
        markets: 1,
        runs: 0,
        unfollowed: 0,
        waiting: 0,
        totals: null,
        differences: [],
        more: 0,
      },
    ])
  })

  it("differ, are missing here or are missing there", () => {
    const result = { kind: "result", ticker: "MARKET", orderId: null }
    expect(results({}, "no")[0]?.differences).toEqual([
      { ...result, booked: 10_000, kalshi: 0 },
    ])
    expect(results({ result: null }, 2_500)[0]?.differences).toEqual([
      { ...result, booked: null, kalshi: 2_500 },
    ])
    expect(results({}, null)[0]?.differences).toEqual([
      { ...result, booked: 10_000, kalshi: null },
    ])
  })

  it("wait for a market that nobody knows the result of, and leave other days alone", () => {
    expect(results({ result: null }, null)).toMatchObject([
      { waiting: 1, markets: 0, differences: [] },
    ])
    const other = [
      {
        ...{ ticker: "MARKET", closeTs: NOON - 24 * HOUR },
        ...{ settledTs: null, result: null },
      },
    ]
    expect(compareResults([DAY], [market()], other, NOW)).toMatchObject([
      { waiting: 0, markets: 0, differences: [] },
    ])
  })

  it("wait for a market that Kalshi does not name", () => {
    expect(compareResults([DAY], [market()], [], NOW)).toMatchObject([
      { waiting: 1, markets: 0, differences: [] },
    ])
  })

  it("say nothing about a market that the journal does not follow", () => {
    expect(results({ result: null, isFollowed: false }, "yes")).toMatchObject([
      { unfollowed: 1, markets: 0, waiting: 0, differences: [] },
    ])
    // A result that is there all the same is compared.
    expect(results({ isFollowed: false }, "no")).toMatchObject([
      { unfollowed: 0, markets: 1, differences: [{ kind: "result" }] },
    ])
  })
})

describe("up to which day both sides agree", () => {
  const bad: BooksDifference = {
    kind: "fee",
    ...about,
    booked: 0,
    kalshi: 10_000,
  }
  const day = (name: string, isGood = true) => ({
    day: name,
    differences: isGood ? [] : [bad],
  })

  it("is the newest day without a difference, with the days that have one", () => {
    expect(
      booksAgreement([
        day("2026-12-29"),
        day("2026-12-27", false),
        day("2026-12-28"),
      ])
    ).toEqual({
      comparedThrough: "2026-12-29",
      through: "2026-12-29",
      except: ["2026-12-27"],
    })
    expect(
      booksAgreement([day("2026-12-28"), day("2026-12-29", false)])
    ).toEqual({
      comparedThrough: "2026-12-29",
      through: "2026-12-28",
      except: ["2026-12-29"],
    })
  })

  it("is not known before a day was compared or while none agrees", () => {
    expect(booksAgreement([])).toBeNull()
    expect(booksAgreement([day("2026-12-29", false)])?.through).toBeNull()
  })
})
