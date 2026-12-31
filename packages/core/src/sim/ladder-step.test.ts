import { describe, expect, it } from "vitest"

import type { Intent, MarketView } from "../engine"
import { flatPosition } from "../risk/account"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import type { EntrySizer } from "../rules/signal"
import { WHOLE_CENTS } from "../ticks"
import { bestStrike, stepLadder } from "./ladder-step"
import { NEW_RULE_STATE } from "./rule-engine"
import type { RuleState } from "./rule-engine"
import { CLOSE, market, orderWith, viewWith } from "./testing"

interface Offer {
  /** YES at this many cents, and the bid one cent below. */
  ask: number | null
  bid?: number
  /** ktrader's own odds of YES in percent. */
  odds: number | null
}

/** The strikes of the hour as the rule sees them with `left` seconds to go: STRIKE-0 is the lowest. */
const looksAt = (
  offers: readonly Offer[],
  left = 600,
  changes: Partial<MarketView> = {}
): MarketView[] =>
  offers.map(({ ask, bid, odds }, n) => {
    const ticker = `STRIKE-${n}`
    return viewWith({
      ts: CLOSE - left * 1_000,
      spec: market({
        ticker,
        eventTicker: "HOUR",
        kind: "above",
        openTs: CLOSE - 3_600_000,
        floorStrike: 50_000 + n * 100,
        floorInclusive: false,
        // Kalshi's hourly levels move in whole cents.
        bands: WHOLE_CENTS,
      }),
      bid: Math.round((bid ?? (ask ?? 2) - 1) * 100),
      ask: ask === null ? null : Math.round(ask * 100),
      model: odds === null ? null : odds / 100,
      position: flatPosition(ticker),
      ...changes,
    })
  })

const picked = (views: readonly MarketView[]): string | undefined =>
  bestStrike(LADDER_ABOVE_98, views)?.spec.ticker

const orders = (intents: readonly Intent[]) =>
  intents.flatMap((intent) => (intent.kind === "place" ? [intent.request] : []))

const step = (
  views: readonly MarketView[],
  state: RuleState = NEW_RULE_STATE,
  sizeOf?: EntrySizer
) => stepLadder(LADDER_ABOVE_98, state, views, sizeOf)

describe("the strike of a look", () => {
  it("is the one with the most left after the fee, among those that the rule buys", () => {
    const offers = [
      { ask: 99, odds: 99.5 },
      { ask: 99, odds: 99.8 },
      { ask: 99, odds: 99.7 },
      { ask: 50, odds: 50 },
    ]
    expect(picked(looksAt(offers))).toBe("STRIKE-1")
    expect(orders(step(looksAt(offers)).intents)).toMatchObject([
      { ticker: "STRIKE-1", book: "bid", price: 9_900 },
    ])
  })

  it("can be the NO side of a strike", () => {
    const views = looksAt([
      { ask: 99, odds: 99.4 },
      // NO is offered at 99¢, and it is 99.8% sure.
      { bid: 1, ask: 2, odds: 0.2 },
    ])
    expect(orders(step(views).intents)).toMatchObject([
      { ticker: "STRIKE-1", book: "ask", price: 100 },
    ])
  })

  it("is one that the rule buys before one with more left that it may not buy", () => {
    const views = looksAt([
      { ask: 99, odds: 99.4 },
      // Much more is left here, below the lowest price of the rule.
      { ask: 90, odds: 99 },
    ])
    expect(picked(views)).toBe("STRIKE-0")
  })

  it("is YES before NO and then the lower strike when two leave the same", () => {
    const yes = { ask: 99, odds: 99.75 }
    const no = { bid: 1, ask: 2, odds: 0.25 }
    expect(picked(looksAt([no, yes, yes]))).toBe("STRIKE-1")
    expect(picked(looksAt([no, no]))).toBe("STRIKE-0")
  })

  it("is the one that comes closest when the rule buys none, a price in its range first", () => {
    const far = { ask: 60, odds: 62 }
    const close = { ask: 99, odds: 98.9 }
    expect(picked(looksAt([far, close]))).toBe("STRIKE-1")
    // In the range, but its odds are not known.
    expect(picked(looksAt([far, { ask: 99, odds: null }]))).toBe("STRIKE-1")
    // Outside of the range the one with the most left, on either side.
    const worse = { ask: 70, bid: 50, odds: 60 }
    expect(picked(looksAt([worse, far]))).toBe("STRIKE-1")
    expect(step(looksAt([far, close])).intents).toEqual([])
  })

  it("is the cheapest one in the rule's range when there are no odds, so that its price tells for all of them", () => {
    const at = (left: number, ...asks: number[]) =>
      looksAt(
        asks.map((ask) => ({ ask, bid: ask - 0.1, odds: null })),
        left
      )
    // At 99.8 no odds leave the rule its edge. At 99.5 some do.
    expect(picked(at(600, 99.8, 99.5, 50))).toBe("STRIKE-1")
    expect(picked(at(600, 99.5, 99.8, 50))).toBe("STRIKE-0")
    // Four seconds into its last turn, which began two minutes before the close.
    expect(picked(at(116, 99.8, 99.5, 50))).toBe("STRIKE-1")
    // One whose gap keeps the rule out tells nothing about the others.
    const narrow = {
      ...LADDER_ABOVE_98,
      filters: { ...LADDER_ABOVE_98.filters, maxSpread: 3 },
    }
    const views = looksAt([
      { ask: 98.5, bid: 90, odds: null },
      { ask: 99.5, odds: null },
    ])
    expect(bestStrike(narrow, views)?.spec.ticker).toBe("STRIKE-1")
  })

  it("is nothing without a strike, and then the memory of the hour stays as it was", () => {
    const state = { ...NEW_RULE_STATE, entries: 1 }
    expect(step([], state)).toEqual({ view: null, state, intents: [] })
  })
})

describe("the order at a strike whose price moves in whole cents", () => {
  it("has a whole cent as its highest price, whatever the edge would allow", () => {
    // The odds leave the edge up to 99.6¢. The next whole cent below is what is offered.
    const views = looksAt([{ ask: 99, odds: 99.9 }])
    expect(orders(step(views).intents)).toMatchObject([
      { price: 9_900, postOnly: false },
    ])
    // The same for NO: 99¢ is a sale of YES at 1¢.
    const no = looksAt([{ bid: 1, ask: 2, odds: 0.1 }])
    expect(orders(step(no).intents)).toMatchObject([{ price: 100 }])
  })

  it("can be for hundredths of a contract", () => {
    const views = looksAt([{ ask: 99, odds: 99.9 }])
    const part: EntrySizer = () => 37
    expect(orders(step(views, NEW_RULE_STATE, part).intents)).toMatchObject([
      { price: 9_900, qty: 37 },
    ])
  })

  it("is for a price of 99¢ and no other", () => {
    // 98¢ is below the range of the rule, and nobody can be asked for a dollar.
    for (const [ask, buys] of [
      [98, 0],
      [99, 1],
      [100, 0],
    ] as const)
      expect(
        orders(step(looksAt([{ ask, bid: 97, odds: 99.99 }])).intents)
      ).toHaveLength(buys)
  })
})

describe("the hour", () => {
  const good = { ask: 99, odds: 99.8 }
  const bad = { ask: 60, odds: 60 }

  it("gets one order, whichever strikes are good later on and whether it bought anything", () => {
    const first = step(looksAt([good, bad], 840))
    expect(orders(first.intents)).toHaveLength(1)
    let { state } = first
    for (let left = 780; left >= 120; left -= 60) {
      const next = step(looksAt([bad, good], left), state)
      expect(next.intents).toEqual([])
      state = next.state
    }
    expect(state.entries).toBe(1)
  })

  it("gets it at the first look at which a strike is good, and a new hour has its own", () => {
    let state = NEW_RULE_STATE
    const bought: number[] = []
    for (let left = 840; left >= 120; left -= 60) {
      const views = looksAt([left <= 540 ? good : bad, bad], left)
      const next = step(views, state)
      if (next.intents.length > 0) bought.push(left)
      state = next.state
    }
    expect(bought).toEqual([540])
    expect(orders(step(looksAt([good], 540)).intents)).toHaveLength(1)
  })

  it.each<[left: number, buys: boolean]>([
    // 45 minutes of the hour are over at 900.
    [900, false],
    [840, true],
    [120, true],
    // A look that comes a little late is judged by its own time.
    [117, true],
    [60, false],
  ])("is bought with %s seconds left: %s", (left, buys) => {
    expect(orders(step(looksAt([good], left)).intents)).toHaveLength(
      buys ? 1 : 0
    )
  })

  it("gets no second order while one is under way on another strike", () => {
    const views = looksAt([bad, good])
    const [other, best] = views
    if (!other || !best) throw new Error("There are two strikes.")
    const order = orderWith({ ticker: "STRIKE-0", status: "pending" })
    const next = step([{ ...other, orders: [order] }, best])
    expect(next.intents).toEqual([])
    expect(next.view?.orders).toEqual([order])
  })
})
