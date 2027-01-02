/**
 * One account, three users: the bot, a person who trades by hand, and a person
 * who pays money in and takes it out. These tests are about the person who
 * trades by hand: nothing that person does ends a run, the books hold what the
 * exchange holds, and only the bot's own orders are the strategy's trades.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import type { BotControl, SizeChoices } from "@ktrader/core"
import { CONTRACT, tradeFee } from "@ktrader/core"
import { NOON, windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { gainOfRun } from "./saved"
import { A, first, positionOf, stopAll } from "./testing/exchange-desk"
import {
  BID_FIRST,
  contracts,
  dollars,
  FAVORITE,
  NO_LIMITS,
  ownContracts,
  PLENTY,
  running,
  seconds,
  sent,
  settled,
  started,
  toTurn,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader } from "./trader"

afterEach(stopAll)

const ALL = PLENTY * CONTRACT
/** Ten contracts an order, and no more than $10 at risk on one market. */
const TEN = {
  money: contracts(10),
  limits: { ...NO_LIMITS, maxMarketLoss: dollars(10) },
}

/** A person trades on the first market: buys YES at 88 cents, or sells YES at 86. Nobody tells the bot. */
const byHand = (desk: Desk, what: "buys" | "sells", n: number): void => {
  const { floor } = desk.exchange
  floor.setBook(A, { bid: [[8_600, ALL]], ask: [[8_800, ALL]] })
  if (what === "buys") floor.byHand(A, "bid", 8_800, n * CONTRACT)
  else floor.byHand(A, "ask", 8_600, n * CONTRACT)
}

/** The fee of a trade that fills at once, at so many cents. */
const fee = (cents: number, n: number): number =>
  tradeFee(cents * 100, n * CONTRACT, first.fees, "taker")

/** What the run on duty made by its own orders so far, after fees. */
const ownProfit = (trader: Trader): number => {
  const { state } = trader
  return state?.run ? gainOfRun(state, state.run).pnl : NaN
}

/** The process ends and another one takes over, when the test asks for that. */
const maybeRestart = (desk: Desk, trader: Trader, restart: boolean): Trader => {
  if (!restart) return trader
  desk.kill(trader)
  return desk.trader("b")
}

const stillRunning = async (desk: Desk, runId: string | undefined) => {
  const stops = (await desk.signals()).filter(({ kind }) => kind === "stop")
  expect(stops).toEqual([])
  expect(await desk.status()).toMatchObject({
    runId,
    state: "running",
    stopReason: null,
  })
}

describe.each([
  { name: "", restart: false },
  { name: " when the bot's program starts again in the middle", restart: true },
])(
  "a person trades by hand on a market the bot follows$name",
  ({ restart }) => {
    it("buys less when a person bought the same side, and the trade by hand is not the strategy's", async () => {
      const { desk, trader: old } = await started(dollars(100), TEN)
      const runId = old.state?.run?.id
      // The rule puts YES at 95%, so the bot's own order has an edge to measure.
      desk.setOdds(A, 0.95)
      byHand(desk, "buys", 5)
      const trader = maybeRestart(desk, old, restart)
      // The books hold what the account holds, and the run holds nothing of it.
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(5 * CONTRACT)
      })
      expect(ownContracts(trader, A)).toBe(0)
      await stillRunning(desk, runId)

      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(1)
      })
      await settled(desk, trader)
      // $10 may be at risk on this market, and the $4.40 of the person's five contracts are part of it. The rest pays for 5.69 at 98 cents with the fee and a cent of room.
      expect(sent(desk)).toEqual([{ contracts: 5.69, cents: 98 }])
      expect(positionOf(trader, A)).toBe(5 * CONTRACT + 569)
      expect(ownContracts(trader, A)).toBe(5.69)
      // The measure of the edge has the bot's own contracts, and nothing of the person's.
      expect(trader.state?.edge.open[A]?.[runId ?? ""]).toMatchObject({
        qty: 569,
        mixed: false,
      })

      desk.settle(A, "yes")
      await desk.until(() => {
        expect(ownProfit(trader)).toBe(
          569 * 1_200 - tradeFee(8_800, 569, first.fees, "taker")
        )
      })
      await settled(desk, trader)
      expect(turnedDown(desk)).toEqual([])
      await stillRunning(desk, runId)
    })

    it("judges the bot's order by the result when a person sold its contracts before", async () => {
      const { desk, trader: old } = await started(dollars(100), TEN)
      const runId = old.state?.run?.id
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(positionOf(old, A)).toBe(10 * CONTRACT)
      })
      await settled(desk, old)
      byHand(desk, "sells", 10)
      const trader = maybeRestart(desk, old, restart)
      // The account holds nothing there any more. The run still has its ten contracts to be judged.
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(0)
      })
      await settled(desk, trader)
      expect(ownContracts(trader, A)).toBe(10)
      await stillRunning(desk, runId)

      desk.settle(A, "yes")
      await desk.until(() => {
        expect(ownProfit(trader)).toBe(10 * dollars(0.12) - fee(88, 10))
      })
      // The cash is the exchange's: it paid nothing for contracts that were sold.
      await settled(desk, trader)
      await stillRunning(desk, runId)
    })
  }
)

describe("the stake by the edge and the trades of a person", () => {
  const BY_EDGE = { kind: "kelly", fraction: 0.5 } as const
  const ONE = { kind: "rule", rule: FAVORITE, counted: false, checksum: null }
  const SET = {
    kind: "set",
    legs: [
      {
        id: "x",
        rule: FAVORITE,
        markets: [{ series: first.seriesTicker, share: 1 }],
      },
    ],
  }
  const STATE = "state.json"

  /** A run with half of the Kelly stake. At odds of 95% that is $27.80 of $100, for contracts at 88 cents and their fee. */
  const byEdge = async (plan: typeof ONE | typeof SET) => {
    const money = { ...contracts(0), sizing: BY_EDGE }
    const made = await started(dollars(100), {
      money,
      plan: plan as BotControl["plan"],
    })
    made.desk.setOdds(A, 0.95)
    return made
  }

  /** Another process goes on with the run as a bot from before `ownOnly` started it. */
  const fromBefore = async (desk: Desk, old: Trader): Promise<Trader> => {
    desk.kill(old)
    const { documents } = await desk.store.list("bot/")
    const name = documents.find((one) => one.name.endsWith(STATE))?.name ?? ""
    const saved = await desk.store.read(name)
    const state = JSON.parse(new TextDecoder().decode(saved?.body)) as {
      run: { sizes: SizeChoices }
    }
    expect(state.run.sizes.ownOnly).toBe(true)
    delete state.run.sizes.ownOnly
    await desk.store.write(name, JSON.stringify(state))
    return desk.trader("b")
  }

  it.each([
    // $27.78 of the $99.93 that the account is worth after the person's fee.
    { name: "one strategy", plan: ONE, isOld: false, buys: 31.3 },
    { name: "a set", plan: SET, isOld: false, buys: 31.3 },
    // The same less the $8.80 that the person paid.
    { name: "one strategy", plan: ONE, isOld: true, buys: 21.38 },
    { name: "a set", plan: SET, isOld: true, buys: 21.38 },
  ])(
    "$name buys $buys beside ten contracts bought by hand. In a run from before `ownOnly`: $isOld",
    async ({ plan, isOld, buys }) => {
      const { desk, trader: old } = await byEdge(plan)
      const runId = old.state?.run?.id
      const trader = isOld ? await fromBefore(desk, old) : old
      byHand(desk, "buys", 10)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(10 * CONTRACT)
      })
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(1)
      })
      await settled(desk, trader)
      expect(sent(desk)).toEqual([{ contracts: buys, cents: 98 }])
      await stillRunning(desk, runId)
      // The page says that the next start sizes in another way.
      expect((await desk.status())?.oldSizes).toBe(isOld ? true : undefined)
    }
  )

  it.each([
    { name: "one strategy", plan: ONE },
    { name: "a set", plan: SET },
  ])(
    "$name does not buy again what a person sold of it by hand",
    async ({ plan }) => {
      const { desk, trader } = await byEdge(plan)
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(1)
      })
      await settled(desk, trader)
      const bought = ownContracts(trader, A)
      expect(bought).toBe(31.32)
      byHand(desk, "sells", bought)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(0)
      })
      await turn(desk, 12, 86, 88)
      await seconds(desk, 6)
      expect(sent(desk)).toHaveLength(1)
    }
  )
})

describe("a person trades by hand", () => {
  it.each(["yes", "no"] as const)(
    "beside the bot, and %s wins: what the bot reports is of its own orders alone",
    async (outcome) => {
      const told: string[] = []
      const { desk, trader } = await started(
        dollars(100),
        { money: contracts(10), limits: NO_LIMITS },
        0,
        { trace: ({ text }) => void told.push(text) }
      )
      byHand(desk, "buys", 5)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(5 * CONTRACT)
      })
      // The account holds five contracts, and none of them is a trade of the bot.
      expect((await desk.status())?.ownPositions).toEqual([])
      await turn(desk, 13, 86, 88)
      await desk.until(() => {
        expect(positionOf(trader, A)).toBe(15 * CONTRACT)
      })
      await settled(desk, trader)
      const holding = await desk.status()
      expect(holding?.positions).toMatchObject([{ qty: 15 * CONTRACT }])
      expect(holding?.ownPositions).toMatchObject([
        { ticker: A, qty: 10 * CONTRACT, cost: 10 * dollars(0.88) },
      ])

      desk.settle(A, outcome)
      const made = 10 * dollars(outcome === "yes" ? 0.12 : -0.88) - fee(88, 10)
      await desk.until(() => {
        expect(ownProfit(trader)).toBe(made)
      })
      await settled(desk, trader)
      expect(await desk.status()).toMatchObject({
        pnlRun: made,
        pnlToday: made,
        pnlTotal: made,
        ownPositions: [],
      })
      expect(told.filter((text) => text.startsWith("Settled"))).toEqual([
        outcome === "yes"
          ? "Settled: UP. Held 10 UP, made $1.20 before fees."
          : "Settled: DOWN. Held 10 UP, lost $8.80 before fees.",
      ])
    }
  )

  it("holds the other side: the bot buys its signal, and the books say what the exchange says", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const runId = trader.state?.run?.id
    byHand(desk, "sells", 5)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(-5 * CONTRACT)
    })
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toEqual([{ contracts: 10, cents: 98 }])
    })
    await settled(desk, trader)
    // The exchange nets the two.
    expect(desk.held(A)).toBe(5 * CONTRACT)
    expect(positionOf(trader, A)).toBe(5 * CONTRACT)
    expect(ownContracts(trader, A)).toBe(10)
    await stillRunning(desk, runId)
  })

  it("knows the cash in the same look in which it learns of the trade, also when money was paid in at the same time", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const { floor } = desk.exchange
    floor.deposit(dollars(50))
    byHand(desk, "buys", 5)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(5 * CONTRACT)
    })
    // The exchange tells its cash to a hundredth of a cent.
    expect(
      Math.abs((trader.state?.account.cash ?? NaN) - floor.cash)
    ).toBeLessThan(100)
  })

  it("on a market that the bot does not follow: only the cash moves", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    })
    await settled(desk, trader)
    const before = ownProfit(trader)
    // A market of another hour, which nobody told the bot about.
    const other = windowSpec(NOON + 3_600_000)
    floor.addMarket({ ...other, openTs: NOON })
    floor.setBook(other.ticker, { bid: [[4_000, ALL]], ask: [[4_200, ALL]] })
    floor.byHand(other.ticker, "bid", 4_200, 20 * CONTRACT)
    await settled(desk, trader)
    expect(Object.keys(trader.state?.account.positions ?? {})).toEqual([A])
    expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    expect(ownProfit(trader)).toBe(before)
    await stillRunning(desk, runId)
  })

  it("cancels the bot's waiting bid: the bot buys at once what the bid left, as that order does", async () => {
    const { desk, trader } = await started(dollars(100), {
      ...TEN,
      plan: { kind: "rule", rule: BID_FIRST, counted: false, checksum: null },
    })
    await running(desk)
    const { floor } = desk.exchange
    const runId = trader.state?.run?.id
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(floor.resting(A)).toMatchObject([{ price: 8_600 }])
    })
    const [bid] = floor.resting(A)
    floor.cancel(bid?.orderId ?? "")
    // The five seconds of the bid pass.
    await seconds(desk, 6)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBe(10 * CONTRACT)
    })
    await settled(desk, trader)
    expect(await desk.status()).toMatchObject({ problem: null })
    await stillRunning(desk, runId)
  })

  it("leaves an order alone that a person placed by hand before the bot started", async () => {
    const { desk, trader } = await started(dollars(100), TEN)
    const { floor } = desk.exchange
    floor.setBook(A, { bid: [[8_600, ALL]], ask: [[8_800, ALL]] })
    const byHandOrder = floor.place({
      clientId: "",
      ticker: A,
      book: "bid",
      price: 8_000,
      qty: 3 * CONTRACT,
      tif: "gtc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
    })
    desk.kill(trader)
    const next = desk.trader("b")
    await desk.until(() => {
      expect(next.state?.run?.endedTs).toBe(null)
    })
    await toTurn(desk, 13)
    desk.show(A, 86, 88, PLENTY)
    await desk.until(() => {
      expect(positionOf(next, A)).toBe(10 * CONTRACT)
    })
    expect(floor.resting(A).map(({ orderId }) => orderId)).toEqual([
      byHandOrder.orderId,
    ])
  })
})
