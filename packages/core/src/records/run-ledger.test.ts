import { describe, expect, it } from "vitest"

import {
  type BotPlan,
  planFor,
  SIGNAL_GENESIS,
  type SignalEntry,
  type SignalLine,
} from "../bot"
import type { Side } from "../market"
import type { SetPlan } from "../plan-legs"
import type { Entry } from "../rule"
import { LEARNED_ODDS } from "../rules/learned-odds"
import { onYesScale } from "../rules/side"
import { CENT, CONTRACT } from "../units"
import type { StrikeEdges } from "./position-marks"
import { type LedgerFill, ledgerTotals, runLedger } from "./run-ledger"

const BITCOIN = "KXBTC15M-26DEC281215-15"
const NEXT = "KXBTC15M-26DEC281230-30"
const RUN = "mrun1"
const ONE: BotPlan = planFor(LEARNED_ODDS)
const SET: SetPlan = {
  kind: "set",
  legs: ["a", "b"].map((id) => ({
    id,
    rule: LEARNED_ODDS,
    markets: [{ series: "KXBTC15M", share: 1 }],
  })),
}

/** An order of `qty` contracts of one side at a price in cents, with a cent of fees a contract. */
const fill = (
  side: Side,
  qty: number,
  cents: number,
  {
    isSale = false,
    ts = 1_000,
    runId = RUN,
    leg = null,
    ticker = BITCOIN,
    n = ts,
  }: {
    isSale?: boolean
    ts?: number
    runId?: string
    leg?: string | null
    ticker?: string
    n?: number
  } = {}
): LedgerFill => ({
  runId,
  clientId: `${runId}-${leg === null ? "" : `${leg}-`}${ticker}-${n}`,
  ticker,
  // Whoever sells YES stands on the same side as whoever buys NO.
  book: (side === "yes") === isSale ? "ask" : "bid",
  price: onYesScale(side, cents * CENT),
  qty: qty * CONTRACT,
  fee: qty * CONTRACT * CENT,
  ts,
  isSale,
})

const ledger = (
  fills: LedgerFill[],
  {
    plan = ONE,
    lines = [],
    results = [],
    plans = [],
    strikes,
  }: {
    plan?: BotPlan
    lines?: SignalLine[]
    results?: [string, Side | number][]
    plans?: [string, BotPlan][]
    strikes?: [string, StrikeEdges][]
  } = {}
) =>
  runLedger({
    runId: RUN,
    fills,
    plans: new Map([[RUN, plan], ...plans]),
    signals: lines.map((line, at): SignalEntry => ({
      seq: at + 1,
      prev: SIGNAL_GENESIS,
      hash: SIGNAL_GENESIS,
      line,
    })),
    results: new Map(results),
    ...(strikes && { strikes: new Map(strikes) }),
  })

/** The bot wants to buy, by these odds of YES. */
const signal = (
  { clientId, ticker, book, price, qty, ts }: LedgerFill,
  side: Side,
  yesOdds: number | null,
  index: number | null = null
): SignalLine => ({
  ...{ kind: "signal", ts, runId: RUN, ticker, side },
  closeTs: 900_000,
  reason: "",
  quote: { ts, bid: 49 * CENT, bidQty: 1, ask: 51 * CENT, askQty: 1 },
  book: null,
  model: yesOdds,
  blended: null,
  index,
  order: { clientId, book, price, qty, expiresTs: null },
  refused: null,
})

const DOLLARS = 1_000_000

describe("a trade that is held to the close", () => {
  it("has what was paid, what the close paid, and the profit after fees", () => {
    const [trade] = ledger(
      [fill("yes", 10, 60), fill("yes", 10, 70, { ts: 2_000 })],
      { results: [[BITCOIN, "yes"]] }
    )
    expect(trade).toMatchObject({
      side: "yes",
      bought: {
        qty: 20 * CONTRACT,
        price: 65 * CENT,
        value: 13 * DOLLARS,
        fromTs: 1_000,
        toTs: 2_000,
      },
      sold: null,
      end: "held",
      held: 20 * CONTRACT,
      payout: 20 * DOLLARS,
      fees: 0.2 * DOLLARS,
      pnl: 6.8 * DOLLARS,
    })
  })

  it("gives the price of NO for a trade on NO", () => {
    const [trade] = ledger([fill("no", 1, 30)], {
      results: [[BITCOIN, "yes"]],
    })
    expect(trade).toMatchObject({
      side: "no",
      bought: { price: 30 * CENT },
      payout: 0,
      pnl: -0.31 * DOLLARS,
    })
  })

  it("is open, without a profit, until the result is known", () => {
    const [trade] = ledger([fill("yes", 1, 60)])
    expect(trade).toMatchObject({ end: "open", payout: null, pnl: null })
  })

  it("takes what a market paid that was settled between yes and no", () => {
    const [trade] = ledger([fill("no", 1, 30)], {
      results: [[BITCOIN, 40 * CENT]],
    })
    expect(trade).toMatchObject({ payout: 0.6 * DOLLARS, end: "held" })
  })
})

describe("a trade that is sold before the close", () => {
  it("has the sale beside the purchase, and its profit at once", () => {
    const [trade] = ledger([
      fill("yes", 10, 60),
      fill("yes", 10, 80, { isSale: true, ts: 5_000 }),
    ])
    expect(trade).toMatchObject({
      end: "sold",
      bought: { price: 60 * CENT },
      sold: { price: 80 * CENT, qty: 10 * CONTRACT, fromTs: 5_000 },
      held: 0,
      payout: 0,
      pnl: 1.8 * DOLLARS,
    })
  })

  it("says so when only a part was sold and the rest went to the close", () => {
    const [trade] = ledger(
      [fill("no", 10, 60), fill("no", 4, 80, { isSale: true, ts: 5_000 })],
      { results: [[BITCOIN, "no"]] }
    )
    expect(trade).toMatchObject({
      end: "partly_sold",
      held: 6 * CONTRACT,
      sold: { price: 80 * CENT },
      payout: 6 * DOLLARS,
      // $6 and $3.20 for $6, less 14 cents of fees.
      pnl: 3.06 * DOLLARS,
    })
  })

  it("is not what a purchase of the other side is: those are two trades", () => {
    const trades = ledger(
      [fill("yes", 1, 60), fill("no", 1, 30, { ts: 2_000 })],
      { results: [[BITCOIN, "yes"]] }
    )
    expect(trades.map(({ side, end, pnl }) => [side, end, pnl])).toEqual([
      ["no", "held", -0.31 * DOLLARS],
      ["yes", "held", 0.39 * DOLLARS],
    ])
  })
})

describe("a run of several strategies", () => {
  it("has a trade for each of them on the same market", () => {
    const trades = ledger(
      [fill("yes", 1, 60, { leg: "a" }), fill("yes", 2, 50, { leg: "b" })],
      { plan: SET }
    )
    expect(trades.map(({ leg, bought }) => [leg, bought.qty])).toEqual([
      ["a", 1 * CONTRACT],
      ["b", 2 * CONTRACT],
    ])
  })

  it("shares a sale of everything out among them, in the order of the set", () => {
    const trades = ledger(
      [
        fill("yes", 2, 50, { leg: "b" }),
        fill("yes", 1, 60, { leg: "a" }),
        fill("yes", 2, 80, { isSale: true, ts: 5_000 }),
      ],
      { plan: SET }
    )
    const sold = trades.map(({ leg, sold: one, end }) => [leg, one?.qty, end])
    expect(sold.sort()).toEqual([
      ["a", 1 * CONTRACT, "sold"],
      ["b", 1 * CONTRACT, "open"],
    ])
  })

  it("leaves out of the ledger what the sale took of an earlier run", () => {
    const early = fill("yes", 3, 40, { runId: "mrun0", leg: "a", ts: 500 })
    const trades = ledger(
      [
        early,
        fill("yes", 1, 60, { leg: "a" }),
        fill("yes", 4, 80, { isSale: true, ts: 5_000 }),
      ],
      { plan: SET, plans: [["mrun0", SET]] }
    )
    expect(trades).toHaveLength(1)
    expect(trades[0]).toMatchObject({
      sold: { qty: 1 * CONTRACT, fees: 1 * CONTRACT * CENT },
      end: "sold",
    })
  })

  it("marks what an earlier run bought as sold when its strategy sells it in a later run", () => {
    const late = { runId: "mrun2", leg: "a", isSale: true, ts: 5_000 }
    const [trade, ...rest] = ledger(
      [fill("yes", 10, 40, { leg: "a" }), fill("yes", 10, 70, late)],
      { plan: SET, plans: [["mrun2", SET]], results: [[BITCOIN, "no"]] }
    )
    expect(rest).toEqual([])
    // Bought for 4 dollars and sold for 7, with 10 cents of fees each way.
    expect(trade).toMatchObject({
      sold: { qty: 10 * CONTRACT },
      held: 0,
      end: "sold",
      pnl: 280 * CENT * CONTRACT,
    })
  })

  it("lets the sale of a strategy take what this run bought before what an earlier run did", () => {
    const [trade] = ledger(
      [
        fill("yes", 3, 40, { runId: "mrun0", leg: "a", ts: 500 }),
        fill("yes", 2, 60, { leg: "a" }),
        fill("yes", 2, 80, { leg: "a", isSale: true, ts: 5_000 }),
      ],
      { plan: SET, plans: [["mrun0", SET]] }
    )
    expect(trade).toMatchObject({ sold: { qty: 2 * CONTRACT }, held: 0 })
  })
})

describe("the edge at the trade", () => {
  it("is what the odds said a contract is worth, minus what it cost with its fee", () => {
    const [yes, no] = [
      fill("yes", 1, 60),
      fill("no", 1, 30, { ts: 2_000, ticker: NEXT }),
    ]
    const trades = ledger([yes, no], {
      lines: [signal(yes, "yes", 0.66), signal(no, "no", 0.66)],
    })
    const [second, first] = trades
    // 66 cents of worth for 61, and 34 for 31.
    expect(first?.edge).toBeCloseTo(5 * CENT, 6)
    expect(second?.edge).toBeCloseTo(3 * CENT, 6)
    expect(second?.odds).toBeCloseTo(0.34, 9)
    expect(first?.closeTs).toBe(900_000)
  })

  it("goes by the odds that the strategy bought by, and not by the others in the line", () => {
    const [one, two, three] = ["a", "b", "c"].map((leg) =>
      fill("yes", 1, 60, { leg })
    ) as [LedgerFill, LedgerFill, LedgerFill]
    const { entry } = LEARNED_ODDS
    if (entry.kind !== "edge") throw new Error("The rule goes by its odds.")
    const entries: Entry[] = [
      { ...entry, odds: "blended" },
      { ...entry, odds: "model" },
      { kind: "leader", pick: "leader" },
    ]
    const plan: SetPlan = {
      kind: "set",
      legs: entries.map((one, at) => ({
        id: ["a", "b", "c"][at] ?? "",
        rule: { ...LEARNED_ODDS, entry: one },
        markets: [],
      })),
    }
    const lines = [one, two, three].map((bought) => ({
      ...signal(bought, "yes", 0.9),
      blended: 0.62,
    })) as SignalLine[]
    const byLeg = Object.fromEntries(
      ledger([one, two, three], { plan, lines }).map((trade) => [
        String(trade.leg),
        trade.odds,
      ])
    )
    expect(byLeg).toEqual({ a: 0.62, b: 0.9, c: null })
  })

  it("is the average by contracts when a trade has several orders", () => {
    const [one, two] = [fill("yes", 1, 60), fill("yes", 3, 50, { ts: 2_000 })]
    const [trade] = ledger([one, two], {
      lines: [signal(one, "yes", 0.61), signal(two, "yes", 0.59)],
    })
    // Nothing on one contract, and 8 cents on three.
    expect(trade?.edge).toBeCloseTo(6 * CENT, 6)
  })

  it("is not known for a strategy without odds, and without the log", () => {
    const one = fill("yes", 1, 60)
    expect(ledger([one])[0]).toMatchObject({ edge: null, odds: null })
    const [trade] = ledger([one], { lines: [signal(one, "yes", null)] })
    expect(trade).toMatchObject({ edge: null, odds: null })
  })

  it("finds the signal of an order that was renewed under another id", () => {
    const first = fill("yes", 1, 60, { n: 1 })
    const renewed = fill("yes", 1, 60, { n: 2 })
    const [trade] = ledger([renewed], {
      lines: [
        signal(first, "yes", 0.7),
        {
          ...{ kind: "fill", ts: 2, signal: 1, maker: true, fillTs: 2 },
          clientId: renewed.clientId,
          price: renewed.price,
          qty: renewed.qty,
          fee: renewed.fee,
        },
        {
          ...{ kind: "quote", ts: 3, signal: 1, afterMs: 180_000, why: null },
          ticker: BITCOIN,
          quote: {
            ts: 3,
            bid: 64 * CENT,
            bidQty: 1,
            ask: 66 * CENT,
            askQty: 1,
          },
        },
      ],
    })
    expect(trade?.edge).toBeCloseTo(9 * CENT, 6)
    // 65 cents three minutes later, for 61.
    expect(trade?.gain3m).toBeCloseTo(4 * CENT, 6)
  })
})

describe("the coin's price at the buy", () => {
  const STRIKE: StrikeEdges = { floor: 94_000, cap: null }
  const seen = (bought: LedgerFill, index: number | null): SignalLine =>
    signal(bought, "yes", 0.6, index)

  it("is what the signal of the order saw, with how far that was from the strike", () => {
    const bought = fill("yes", 1, 60)
    const [trade] = ledger([bought], {
      lines: [seen(bought, 94_470)],
      strikes: [[BITCOIN, STRIKE]],
    })
    expect(trade).toMatchObject({
      spot: 94_470,
      strike: STRIKE,
      gap: { level: 94_000, dollars: 470, share: 470 / 94_000, side: "yes" },
    })
  })

  it("is averaged by the contracts of each order", () => {
    const [first, second] = [
      fill("yes", 3, 60),
      fill("yes", 1, 62, { ts: 2_000 }),
    ]
    const [trade] = ledger([first, second], {
      lines: [seen(first, 93_900), seen(second, 94_300)],
      strikes: [[BITCOIN, STRIKE]],
    })
    expect(trade?.spot).toBe(94_000)
    expect(trade?.gap).toMatchObject({ dollars: 0, side: "yes" })
  })

  it("has no distance where nobody knows the strike", () => {
    const bought = fill("yes", 1, 60)
    const [trade] = ledger([bought], { lines: [seen(bought, 94_470)] })
    expect(trade).toMatchObject({ spot: 94_470, strike: null, gap: null })
  })

  it("is unknown where the log has no price, and so is the distance", () => {
    const bought = fill("yes", 1, 60)
    const [silent] = ledger([bought], {
      lines: [seen(bought, null)],
      strikes: [[BITCOIN, STRIKE]],
    })
    expect(silent).toMatchObject({ spot: null, strike: STRIKE, gap: null })
    const [unlogged] = ledger([bought], { strikes: [[BITCOIN, STRIKE]] })
    expect(unlogged).toMatchObject({ spot: null, gap: null })
  })

  it("is not the price at a sale", () => {
    const bought = fill("yes", 1, 60)
    const sold = fill("yes", 1, 70, { isSale: true, ts: 2_000 })
    const [trade] = ledger([bought, sold], {
      lines: [seen(bought, 94_470), seen(sold, 95_000)],
      strikes: [[BITCOIN, STRIKE]],
    })
    expect(trade?.spot).toBe(94_470)
  })
})

describe("the totals of a run", () => {
  it("say what it made, what its edges promised, and how deep it fell", () => {
    const lost = fill("yes", 1, 60)
    const won = fill("yes", 1, 60, { ts: 2_000, ticker: NEXT })
    const totals = ledgerTotals(
      ledger([lost, won, fill("yes", 1, 40, { ts: 3_000, ticker: "X-1" })], {
        lines: [signal(lost, "yes", 0.66), signal(won, "yes", 0.66)],
        results: [
          [BITCOIN, "no"],
          [NEXT, "yes"],
        ],
      })
    )
    expect(totals).toMatchObject({
      stats: { settled: 2, wins: 1, waiting: 1, net: -0.22 * DOLLARS },
      heldToClose: 2,
      sold: 0,
      open: { trades: 1, paid: 0.4 * DOLLARS },
      byEdge: { expected: 0.1 * DOLLARS, made: -0.22 * DOLLARS },
      maxDrawdown: 0.61 * DOLLARS,
    })
    expect(totals.curve.map(({ pnl }) => pnl)).toEqual([
      -0.61 * DOLLARS,
      -0.22 * DOLLARS,
    ])
    expect(totals.edge).toBeCloseTo(5 * CENT, 6)
  })

  it("are empty for a run without a trade", () => {
    expect(ledgerTotals([])).toMatchObject({
      stats: { settled: 0, net: 0 },
      edge: null,
      byEdge: null,
      maxDrawdown: 0,
      curve: [],
    })
  })
})
