/**
 * A run of one rule that comes after a run of several strategies. It goes on with
 * everything that the bot bought on a market, so by its own exit it also sells
 * what a strategy bought there. That strategy then holds nothing there any more.
 */
import type { BotControl, Fill, Position, Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { flatPosition } from "@ktrader/core/risk/account"
import { describe, expect, it } from "vitest"

import { heldByLeg, partFill, type Parts, partSale } from "./legs"
import { bench, market, ruleWith } from "./testing/bench"

const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
/** Buys YES up to twice in each market, and never while it holds some there. It holds it to the result. */
const TAKE = ruleWith({ maxEntries: 2 })
/** Gets out when the price falls by five cents. It finds no price that it buys at. */
const STOPS = ruleWith({
  exit: { stop: 5 },
  filters: { price: { min: 98, max: 99 } },
})
/** Buys at every full minute, and only ever buys. */
const TURNS = ruleWith({ every: 60 })

const fill = (changes: Partial<Fill>): Fill => ({
  id: "f1",
  orderId: "o1",
  clientId: "r0-a-BTC15-1-1",
  ticker: bitcoin.ticker,
  book: "bid",
  price: 4_000,
  qty: CONTRACT / 2,
  maker: false,
  fee: 8_400,
  ts: 1,
  ...changes,
})

/** The run before traded two strategies. "a" bought half a contract at 40 cents. */
const BEFORE = { id: "r0", legs: [{ id: "a" }, { id: "b" }] }
const PARTS: Parts = partFill({}, BEFORE, fill({}), undefined).parts

const holding = (qty: number): Position => ({
  ...flatPosition(bitcoin.ticker),
  qty,
})
const ofA = (parts: Parts): number => heldByLeg(parts, "a", bitcoin.ticker).qty

describe("a sale of a run of one rule", () => {
  const sale = (changes: Partial<Fill>): Fill =>
    fill({
      id: "f2",
      clientId: "r1-BTC15-1-1",
      book: "ask",
      price: 6_000,
      ...changes,
    })
  const sell = (
    one: Fill,
    byRun: number,
    byBot: number,
    { every }: Pick<Rule, "every"> = STOPS,
    sells = false
  ) =>
    partSale(
      PARTS,
      { id: "r1", every, sells },
      one,
      { byRun: holding(byRun), byBot: holding(byBot) },
      undefined
    )

  it("takes from a strategy of the run before what it sold of it, and gives it the result of that", () => {
    const sold = sell(sale({}), 0, 50)
    expect(ofA(sold.parts)).toBe(0)
    // Half a contract for 20 cents, sold for 30. The sale costs 0.84 cents.
    expect(sold.gains).toEqual([
      { runId: "r0", leg: "a", pnl: 91_600, fees: 8_400 },
    ])
  })

  it("sells first what the run bought itself, with the fee of that much", () => {
    // The run holds a contract, and the strategy half of one. It sells 1.20 for a fee of 2.016 cents.
    const sold = sell(sale({ qty: 120, fee: 20_160 }), 100, 150)
    expect(ofA(sold.parts)).toBe(30)
    // The last 0.20 are the strategy's: 4 cents of profit less a sixth of the fee, 0.336 cents.
    expect(sold.gains).toEqual([
      { runId: "r0", leg: "a", pnl: 36_640, fees: 3_360 },
    ])
    expect(sell(sale({ qty: 100 }), 100, 150)).toEqual({
      parts: PARTS,
      gains: [],
    })
  })

  it("takes nothing from a strategy when it buys the other side", () => {
    // Another strategy holds as much of NO, so the bot holds nothing there, and the rule buys NO.
    expect(sell(sale({}), 0, 0)).toEqual({ parts: PARTS, gains: [] })
    // A rule that buys in turns never sells. The two sides wait for the result, each with what it bought.
    expect(sell(sale({}), 0, 50, TURNS)).toEqual({ parts: PARTS, gains: [] })
  })

  it("takes from the strategies what a rule that buys in turns sold at its stop line", () => {
    expect(ofA(sell(sale({}), 0, 50, TURNS, true).parts)).toBe(0)
  })

  it("takes from the strategies what the sale after a stop sold, also of a rule that buys in turns", () => {
    const after = sale({ clientId: "r1x-BTC15-1-60" })
    expect(ofA(sell(after, 0, 50, TURNS).parts)).toBe(0)
  })
})

describe("a strategy after a run of one rule sold what it held", () => {
  it("buys on that market again, and its result is the one of the sale", async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: { updown: "BTC15" } })
    const show = async (ms: number, bid: number): Promise<void> => {
      for (let passed = 0; passed < ms; passed += 2_000) {
        desk.quote(bitcoin.ticker, bid, bid + 2)
        await desk.run(2_000)
      }
    }
    const placed = (): string[] =>
      desk.trail.flatMap((step) =>
        step.startsWith("place ") ? [step.slice("place ".length)] : []
      )
    const set: Partial<BotControl> = {
      plan: {
        kind: "set",
        legs: [
          {
            id: "btc",
            rule: TAKE,
            markets: [{ series: "BTC15", share: 0.5 }],
          },
        ],
      },
    }
    const held = (): number =>
      trader.state?.account.positions[bitcoin.ticker]?.qty ?? 0
    desk.list(bitcoin)
    // Half a contract at 50 cents.
    await desk.arm(TAKE, set)
    await show(6_000, 48)
    const first = trader.state?.run?.id ?? ""
    expect(held()).toBe(50)
    // The owner puts one rule on the bot. It goes on with the half, and gets out when the price is five cents lower.
    await desk.control({
      plan: { kind: "rule", rule: STOPS, counted: false, checksum: null },
    })
    await show(20_000, 48)
    expect(held()).toBe(50)
    await show(6_000, 44)
    const single = trader.state?.run?.id ?? ""
    expect(held()).toBe(0)
    // The strategies come back in the same window. The one for Bitcoin holds nothing, so it buys.
    await desk.control(set)
    await show(20_000, 44)
    const again = trader.state?.run?.id ?? ""
    expect(placed()).toEqual([
      `${first}-btc-BTC15-1-1`,
      `${single}-BTC15-1-1`,
      `${again}-btc-BTC15-1-1`,
    ])
    expect(held()).toBe(50)
    // Its half was bought at 50 and sold at 44: three cents less. Each fee is rounded up to a hundredth of a cent: 0.875 to 0.88, and 0.8624 to 0.87.
    expect(trader.state?.parts[bitcoin.ticker]?.[`${first}-btc`]).toMatchObject(
      { qty: 0, realized: -30_000, fees: 17_500 }
    )
  })
})
