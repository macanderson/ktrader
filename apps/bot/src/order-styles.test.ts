/**
 * The orders of a rule that buys in turns, as the real trader sends them: through the real
 * gateway to the stand-in exchange on this computer. Nothing here reaches Kalshi.
 */
import type { BotControl, Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { ruleWith } from "@ktrader/core/sim/testing"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import type { MockOrder } from "@ktrader/kalshi/testing/memory-exchange"
import { afterEach, describe, expect, it } from "vitest"

import {
  A,
  first,
  LIMITS,
  positionOf,
  setUp,
  stopAll,
  TEN_CONTRACTS,
} from "./testing/exchange-desk"
import { frozen } from "./testing/bench"
import type { Trader } from "./trader"

afterEach(stopAll)

type Desk = Awaited<ReturnType<typeof setUp>>
type TakeOrder = Extract<Rule["order"], { kind: "take" }>

/** The turn with 13 minutes left. */
const TURN = first.closeTs - 13 * 60_000
/** One cent of one contract, in the money of the books. */
const CENT_A_CONTRACT = 10_000

const NO_ROOM: TakeOrder = { kind: "take", maxSlippage: 0 }
const PAYS_MORE: TakeOrder = { kind: "take", maxSlippage: 10 }
const BID_FIRST: TakeOrder = { kind: "take", maxSlippage: 10, bidFirst: 5 }
const BELOW_OFFER: TakeOrder = { ...BID_FIRST, bidAt: "below_offer" }

/** The size of a test with real money, which goes by the owner's money settings and not by the rule. */
const TWO_CONTRACTS = {
  ...TEN_CONTRACTS,
  sizing: { kind: "contracts", contracts: 2 },
} as const

/** Buys two YES contracts in one turn, at 10 to 90 cents. One turn only, so that no later turn is in the count. */
const twoWith = (order: TakeOrder): Rule =>
  ruleWith({ every: 60, size: { kind: "contracts", contracts: 2 }, order })

/**
 * A bot at its turn, before it has seen a price.
 *
 * An answer that is on its way during a long jump of the clock looks as old as the jump, and the
 * gateway trusts nothing older than five seconds. So the long jump ends three seconds before the
 * turn, and the short one waits until the gateway has read the exchange's records again.
 */
async function atTurn(
  rule: Rule,
  changes: Partial<BotControl> = {},
  side: "demo" | "real" = "demo"
): Promise<{ desk: Desk; trader: Trader }> {
  const desk = await setUp(side)
  const trader = desk.trader("a")
  await desk.arm(rule, changes)
  await desk.until(async () => {
    expect((await desk.status())?.state).toBe("running")
  })
  const { clock, exchange } = desk
  const readings = () =>
    exchange.requests.filter(
      ({ call }) => call === "GET /exchange/user_data_timestamp"
    ).length
  clock.jump(TURN - 3_000 - clock.now())
  const before = readings()
  await desk.until(() => {
    expect(readings()).toBeGreaterThanOrEqual(before + 2)
  })
  clock.jump(TURN + 200 - clock.now())
  return { desk, trader }
}

/** When the rule decided on the turn that is under way. */
function decidedTs(trader: Trader): number {
  const ts = trader.state?.rules[A]?.attempt?.ts
  if (ts === undefined) throw new Error("No turn is under way.")
  return ts
}

/**
 * Moves the clock to `ts` in steps that the gateway can follow, with the trader looking.
 *
 * It never goes further than that. An order that is on its way during a jump arrives later
 * by as much, and the second order of a turn lives for three seconds. So a test that waits
 * for one stops where the bid is over, and lets the clock run by itself from there.
 */
async function goTo(desk: Desk, ts: number): Promise<void> {
  const { clock } = desk
  for (let left = ts - clock.now(); left > 0; left = ts - clock.now()) {
    clock.jump(Math.min(left, 2_000))
    await desk.pass(100)
  }
}

/** The others on the exchange change their prices, in cents, and the bot does not hear of it. */
const moveUnheard = (desk: Desk, bid: number, ask: number): void =>
  desk.exchange.floor.setBook(A, {
    bid: [[bid * 100, 5 * CONTRACT]],
    ask: [[ask * 100, 5 * CONTRACT]],
  })

/** Every order of ours that reached the exchange, oldest first. */
const ordersAt = (desk: Desk): MockOrder[] =>
  desk.exchange.floor.account(0).orders

/** The words of each signal that the bot wrote down, oldest first. */
const reasons = async (desk: Desk): Promise<string[]> =>
  (await desk.signals()).flatMap((line) =>
    line.kind === "signal" ? [line.reason] : []
  )

/** What went out, what became of it, and where the turn stands: for the message of a failed test. */
const told = (desk: Desk, trader: Trader): string =>
  JSON.stringify({
    now: desk.clock.now() - TURN,
    sent: ordersAt(desk).map(({ price, qty, filled, status, expiresTs }) => ({
      price,
      qty,
      filled,
      status,
      expires: expiresTs === null ? null : expiresTs - TURN,
    })),
    rule: trader.state?.rules[A],
    ledger: Object.values(trader.state?.ledger ?? {}),
  })

/** The bot and the exchange agree on what is held, on what it cost and on the money, and no order is open. `contracts` can be a part of one. */
async function settled(
  desk: Desk,
  trader: Trader,
  contracts: number,
  cents: number
): Promise<void> {
  const qty = Math.round(contracts * CONTRACT)
  await desk.until(() => {
    expect(positionOf(trader, A), told(desk, trader)).toBe(qty)
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
  })
  expect(desk.held(A)).toBe(qty)
  expect(desk.exchange.floor.resting(A)).toEqual([])
  expect(openPositions(trader.state!.account)).toMatchObject(
    contracts === 0
      ? []
      : [
          {
            ticker: A,
            qty,
            cost: Math.round(cents * CENT_A_CONTRACT),
          },
        ]
  )
  expect(trader.state?.account.cash).toBe(desk.exchange.floor.account(0).cash)
}

describe("an order that may pay more than the price it saw", () => {
  it("asks for up to 10 cents more, and pays the price on offer", async () => {
    const { desk, trader } = await atTurn(twoWith(PAYS_MORE))
    desk.show(A, 60, 62)
    await settled(desk, trader, 2, 2 * 62)
    expect(ordersAt(desk)).toMatchObject([
      {
        book: "bid",
        price: 7_200,
        qty: 2 * CONTRACT,
        tif: "gtc",
        postOnly: false,
        filled: 2 * CONTRACT,
        status: "executed",
      },
    ])
    // It ends by itself within four seconds, whatever becomes of its answer.
    const [order] = ordersAt(desk)
    expect(order?.expiresTs).toBe(TURN + 4_000)
  })

  it("buys when the offer went up before the order arrived", async () => {
    const { desk, trader } = await atTurn(twoWith(PAYS_MORE))
    desk.show(A, 60, 62)
    moveUnheard(desk, 63, 65)
    await settled(desk, trader, 2, 2 * 65)
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, filled: 2 * CONTRACT, status: "executed" },
    ])
    await desk.pass(600)
    expect(desk.created()).toHaveLength(1)
  })

  it("buys nothing in that turn when it has no room and the offer went up", async () => {
    const { desk, trader } = await atTurn(twoWith(NO_ROOM))
    desk.show(A, 60, 62)
    moveUnheard(desk, 63, 65)
    await desk.until(() => {
      expect(ordersAt(desk)).toMatchObject([
        { price: 6_200, filled: 0, status: "canceled" },
      ])
    })
    await settled(desk, trader, 0, 0)
    await desk.pass(600)
    expect(desk.created()).toHaveLength(1)
  })

  it("never asks for more than the highest price that the rule buys at", async () => {
    const { desk, trader } = await atTurn(twoWith(PAYS_MORE))
    desk.show(A, 83, 85)
    await settled(desk, trader, 2, 2 * 85)
    expect(ordersAt(desk)).toMatchObject([{ price: 9_000, status: "executed" }])
  })
})

describe("an order that bids first", () => {
  /** A bot whose bid for two contracts waits at the best bid of 60 cents, with 62 cents on offer. */
  const withBid = async (): Promise<{ desk: Desk; trader: Trader }> => {
    const { desk, trader } = await atTurn(twoWith(BID_FIRST))
    desk.show(A, 60, 62)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toMatchObject([
        { book: "bid", price: 6_000, qty: 2 * CONTRACT, postOnly: true },
      ])
      expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
        { status: "resting" },
      ])
    })
    return { desk, trader }
  }
  /** Someone sells at 60 cents: five contracts go to the others who bid there, and what is left to the bot. */
  const sellToBid = (desk: Desk, contracts: number): void =>
    desk.exchange.floor.trade(A, "no", 6_000, (5 + contracts) * CONTRACT)

  it("waits at the best bid for its five seconds, and no longer on the exchange than six", async () => {
    const { desk, trader } = await withBid()
    const decided = decidedTs(trader)
    const [bid] = ordersAt(desk)
    expect(bid).toMatchObject({ tif: "gtc" })
    const life = (bid?.expiresTs ?? 0) - decided
    expect(life).toBeGreaterThanOrEqual(5_000)
    expect(life).toBeLessThan(6_000)
    await goTo(desk, decided + 3_000)
    // Nothing else was sent, and nothing was bought: the bid is still the only order.
    expect(desk.created()).toHaveLength(1)
    expect(desk.exchange.floor.resting(A)).toMatchObject([
      { orderId: bid?.orderId, filled: 0 },
    ])
    expect(positionOf(trader, A)).toBe(0)
    expect(trader.state?.rules[A]?.attempt).toMatchObject({
      side: "yes",
      from: 0,
      goal: 2 * CONTRACT,
      limit: 7_200,
    })
  })

  it("buys what the bid left with the order that the turn decided, at the price on offer by then", async () => {
    const { desk, trader } = await withBid()
    const decided = decidedTs(trader)
    sellToBid(desk, 1)
    // The price runs away, and the bot hears of it: 68 cents are on offer now.
    desk.show(A, 66, 68)
    await goTo(desk, decided + 5_000)
    // One contract at the bid of 60 cents, and the other at the 68 cents on offer.
    await settled(desk, trader, 2, 60 + 68)
    // The second order is for the one contract that is missing, at 10 cents above the 62 that the turn saw.
    expect(ordersAt(desk)).toMatchObject([
      { price: 6_000, qty: 2 * CONTRACT, postOnly: true, filled: CONTRACT },
      {
        book: "bid",
        price: 7_200,
        qty: CONTRACT,
        tif: "gtc",
        postOnly: false,
        filled: CONTRACT,
        status: "executed",
      },
    ])
    expect(await reasons(desk)).toEqual([
      "The rule always wants this side. It waits at the best bid first.",
      "The rule always wants this side. This is what the bid did not buy.",
    ])
    // The turn is over and counts once.
    expect(trader.state?.rules[A]).toMatchObject({ attempt: null, entries: 1 })
    await desk.pass(600)
    expect(desk.created()).toHaveLength(2)
  })

  it("buys everything at once after the wait when nobody sold to the bid", async () => {
    const { desk, trader } = await withBid()
    await goTo(desk, decidedTs(trader) + 5_000)
    await settled(desk, trader, 2, 2 * 62)
    expect(ordersAt(desk)).toMatchObject([
      { price: 6_000, filled: 0, status: "canceled" },
      { price: 7_200, qty: 2 * CONTRACT, status: "executed" },
    ])
    expect(trader.state?.rules[A]).toMatchObject({ attempt: null, entries: 1 })
  })

  it("sends no second order when the bid bought everything", async () => {
    const { desk, trader } = await withBid()
    const decided = decidedTs(trader)
    sellToBid(desk, 2)
    await settled(desk, trader, 2, 2 * 60)
    await desk.until(() => {
      expect(trader.state?.rules[A]).toMatchObject({
        attempt: null,
        entries: 1,
      })
    })
    await goTo(desk, decided + 6_000)
    expect(desk.created()).toHaveLength(1)
    expect(ordersAt(desk)).toMatchObject([
      { price: 6_000, filled: 2 * CONTRACT, status: "executed" },
    ])
  })

  it("buys at once when the exchange turns the bid down, because the offer came to it", async () => {
    const { desk, trader } = await atTurn(twoWith(BID_FIRST))
    desk.show(A, 60, 62)
    // Before the bid arrives, someone offers at 60 cents: a bid there would trade at once, and the exchange refuses it.
    moveUnheard(desk, 58, 60)
    await settled(desk, trader, 2, 2 * 60)
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, postOnly: false, status: "executed" },
    ])
    expect(await reasons(desk)).toEqual([
      "The rule always wants this side. It waits at the best bid first.",
      "The rule always wants this side. This is what the bid did not buy.",
    ])
    expect(trader.state?.rules[A]).toMatchObject({ attempt: null, entries: 1 })
  })
})

describe("an order that bids first, one price step below the offer, with the stand-in for real money", () => {
  /** A bot whose bid for two contracts stands alone at 61 cents, between 58 bid and 62 offered. */
  const withBid = async (): Promise<{ desk: Desk; trader: Trader }> => {
    const { desk, trader } = await atTurn(
      twoWith(BELOW_OFFER),
      { money: TWO_CONTRACTS },
      "real"
    )
    desk.show(A, 58, 62)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toMatchObject([
        { book: "bid", price: 6_100, qty: 2 * CONTRACT, postOnly: true },
      ])
      expect(openOrders(trader.state?.ledger ?? {})).toMatchObject([
        { status: "resting" },
      ])
    })
    return { desk, trader }
  }

  it("buys what is sold at its price before the others, and the rest at once", async () => {
    const { desk, trader } = await withBid()
    const decided = decidedTs(trader)
    // One contract, and nobody was ahead of the bot.
    desk.exchange.floor.trade(A, "no", 6_100, CONTRACT)
    expect(desk.held(A)).toBe(CONTRACT)
    desk.show(A, 66, 68)
    await goTo(desk, decided + 5_000)
    await settled(desk, trader, 2, 61 + 68)
    expect(ordersAt(desk)).toMatchObject([
      { price: 6_100, qty: 2 * CONTRACT, postOnly: true, filled: CONTRACT },
      { price: 7_200, qty: CONTRACT, postOnly: false, filled: CONTRACT },
    ])
    expect(await reasons(desk)).toEqual([
      "The rule always wants this side. It waits one price step below the offer first.",
      "The rule always wants this side. This is what the bid did not buy.",
    ])
    expect(trader.state?.rules[A]).toMatchObject({ attempt: null, entries: 1 })
    await desk.pass(600)
    expect(desk.created()).toHaveLength(2)
  })

  it("buys at once when the offer came down to the bid on its way", async () => {
    const { desk, trader } = await atTurn(
      twoWith(BELOW_OFFER),
      { money: TWO_CONTRACTS },
      "real"
    )
    desk.show(A, 58, 62)
    moveUnheard(desk, 58, 61)
    await settled(desk, trader, 2, 2 * 61)
    // The exchange refused the bid, so it holds no order of it.
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, postOnly: false, status: "executed" },
    ])
    expect(trader.state?.rules[A]).toMatchObject({ attempt: null, entries: 1 })
  })

  it("goes on in the next process with what the bid bought while nobody looked", async () => {
    const { desk, trader } = await withBid()
    desk.kill(trader)
    desk.exchange.floor.trade(A, "no", 6_100, CONTRACT)
    const next = desk.trader("b")
    // The rest is bought when the wait is over, and not before.
    await desk.until(() => {
      expect(positionOf(next, A)).toBe(CONTRACT)
    })
    await goTo(desk, decidedTs(next) + 5_000)
    await settled(desk, next, 2, 61 + 62)
    expect(ordersAt(desk)).toMatchObject([
      { price: 6_100, filled: CONTRACT },
      { price: 7_200, qty: CONTRACT, filled: CONTRACT },
    ])
    expect(next.state?.rules[A]).toMatchObject({ attempt: null, entries: 1 })
  })
})

describe("a part of a contract", () => {
  it("is bought when the stake does not pay for a whole one, and the offer keeps the rest", async () => {
    // Once, for 10 cents. 62 cents and a fee of 1.6492 cents: that pays for 0.15 of a contract.
    const small = ruleWith({
      size: { kind: "dollars", dollars: 0.1 },
      order: PAYS_MORE,
      maxEntries: 1,
    })
    const { desk, trader } = await atTurn(small)
    desk.show(A, 60, 62, 3)
    await settled(desk, trader, 0.15, 0.15 * 62)
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, qty: 15, filled: 15, status: "executed" },
    ])
    expect(desk.exchange.floor.levels(A, "ask")).toEqual([[6_200, 285]])
    await desk.pass(600)
    expect(desk.created()).toHaveLength(1)
  })

  it("is all that is asked for when the book offers no more", async () => {
    const { desk, trader } = await atTurn(twoWith(PAYS_MORE))
    desk.show(A, 60, 62, 0.03)
    await settled(desk, trader, 0.03, 0.03 * 62)
    expect(ordersAt(desk)).toMatchObject([{ qty: 3, filled: 3 }])
  })

  it("is bid for first, and what the bid left of it is bought to the hundredth", async () => {
    const { desk, trader } = await atTurn(twoWith(BID_FIRST))
    desk.show(A, 60, 62, 0.15)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toMatchObject([
        { price: 6_000, qty: 15, postOnly: true },
      ])
    })
    const decided = decidedTs(trader)
    // Someone sells: the 0.15 of the others who bid there go first, and then 0.04 of ours.
    desk.exchange.floor.trade(A, "no", 6_000, 15 + 4)
    desk.show(A, 66, 68)
    await goTo(desk, decided + 5_000)
    await settled(desk, trader, 0.15, 0.04 * 60 + 0.11 * 68)
    expect(ordersAt(desk)).toMatchObject([
      { price: 6_000, qty: 15, postOnly: true, filled: 4 },
      { price: 7_200, qty: 11, postOnly: false, filled: 11 },
    ])
    expect(trader.state?.rules[A]).toMatchObject({ attempt: null, entries: 1 })
  })
})

describe("the size of an order, against the book", () => {
  /** Wants 50 contracts of the side that the odds put at least 1 cent above its price after the fee, for up to 10 cents more. */
  const FIFTY = ruleWith({
    every: 60,
    entry: { kind: "edge", minEdge: 1, odds: "model" },
    size: { kind: "contracts", contracts: 50 },
    order: PAYS_MORE,
  })
  /** No limit of the bot's is in the way of 50 contracts. */
  const WIDE: Partial<BotControl> = {
    limits: {
      ...LIMITS,
      maxOrderContracts: null,
      maxMarketLoss: null,
      maxOpenLoss: null,
      maxDailyLoss: null,
      maxTotalLoss: null,
      maxDrawdown: null,
    },
  }
  const BEST = { price: 6_200, qty: 5 * CONTRACT }
  const NEXT = { price: 6_300, qty: 100 * CONTRACT }
  const BID = { price: 6_000, qty: 5 * CONTRACT }

  /** The exchange offers 5 contracts at 62 cents and 100 at 63. The bot hears the prices, and the book too when `withBook`. */
  const thinThenDeep = (desk: Desk, withBook: boolean): void => {
    const ts = desk.clock.now()
    desk.exchange.floor.setBook(A, {
      bid: [[BID.price, BID.qty]],
      ask: [
        [BEST.price, BEST.qty],
        [NEXT.price, NEXT.qty],
      ],
    })
    for (const trader of desk.traders) {
      trader.hear(
        {
          type: "quotes",
          quotes: [
            {
              ticker: A,
              ts,
              bid: BID.price,
              bidQty: BID.qty,
              ask: BEST.price,
              askQty: BEST.qty,
              last: null,
            },
          ],
        },
        ts
      )
      if (withBook)
        trader.hear(
          {
            type: "book",
            book: { ticker: A, ts, bids: [BID], asks: [BEST, NEXT] },
          },
          ts
        )
    }
  }
  const fiftyWanted = async (odds: number, withBook = true) => {
    const { desk, trader } = await atTurn(FIFTY, WIDE)
    desk.setOdds(A, odds)
    thinThenDeep(desk, withBook)
    return { desk, trader }
  }

  it("asks for the 5 contracts at the best price when the edge ends before the next one", async () => {
    // Odds of 65%: after the fee, 62 cents leave more than a cent and 63 cents do not.
    const { desk, trader } = await fiftyWanted(0.65)
    await settled(desk, trader, 5, 5 * 62)
    // The room above the price is still there: it is for a price that moves on the way.
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, qty: 5 * CONTRACT, filled: 5 * CONTRACT },
    ])
    await desk.pass(600)
    expect(desk.created()).toHaveLength(1)
  })

  it("asks for all 50 when the edge reaches past the next price", async () => {
    // Odds of 70%: the edge is there up to 67 cents, so both prices count.
    const { desk, trader } = await fiftyWanted(0.7)
    await settled(desk, trader, 50, 5 * 62 + 45 * 63)
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, qty: 50 * CONTRACT, filled: 50 * CONTRACT },
    ])
  })

  it("goes by the size that the quote names at the best price when it has no book", async () => {
    const { desk, trader } = await fiftyWanted(0.7, false)
    await settled(desk, trader, 5, 5 * 62)
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, qty: 5 * CONTRACT, filled: 5 * CONTRACT },
    ])
  })

  it("leaves a run that counts with the size in its rule", async () => {
    const { desk, trader } = await atTurn(FIFTY, {
      ...WIDE,
      plan: frozen(FIFTY),
    })
    desk.setOdds(A, 0.65)
    thinThenDeep(desk, true)
    await settled(desk, trader, 50, 5 * 62 + 45 * 63)
    expect(ordersAt(desk)).toMatchObject([
      { price: 7_200, qty: 50 * CONTRACT, filled: 50 * CONTRACT },
    ])
  })
})

describe("the engine of a bot", () => {
  it("is in its status, so that the web app gives it no rule that it cannot trade", async () => {
    const desk = await setUp()
    desk.trader("a")
    await desk.arm(twoWith(PAYS_MORE))
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
    })
    expect((await desk.status())?.engine).toBe(ENGINE_VERSION)
  })
})
