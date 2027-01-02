/**
 * Bitcoin's hourly levels above 98¢ with real money: the order as the exchange gets it,
 * strikes that take whole contracts only, a person who trades the same hour by hand, a
 * process that dies between an order and its fill, one whose disk is gone, and an hour on
 * another of Kalshi's exchanges.
 *
 * Everything runs against the stand-in exchange on this computer. No order of these
 * tests leaves it. The same strategy on paper: `ladder-above-98.test.ts`.
 */
import type { BotControl, BotMoney, MarketSpec } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { ruleKey } from "@ktrader/core/plan-legs"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { noTradeWords } from "@ktrader/core/sim/turn-words"
import { WHOLE_CENTS } from "@ktrader/core/ticks"
import { checkSignalLog, readBotState, replaceBotState } from "@ktrader/db"
import { NOON, windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { kalshiBookkeeper, withLostOrders } from "./journal-recovery"
import {
  A,
  CREATE,
  first,
  positionOf,
  setUp,
  stopAll,
} from "./testing/exchange-desk"
import {
  dollars,
  FAVORITE,
  NO_LIMITS,
  PLENTY,
  running,
  sent,
  settled,
  toTurn,
  tried,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader } from "./trader"

afterEach(stopAll)

const HOURLY = "KXBTCD"
const EVENT = "KXBTCD-27JAN0512"
const strikeAt = (strike: number): string => `${EVENT}-T${strike}`
/** Two at or below the $60,000 of `first`, the window that closes with this hour, and two above it. */
const STRIKES = [59_900, 60_000, 60_100, 60_200] as const
type Strike = (typeof STRIKES)[number]

/** The hour, on the exchange with the number `shard`. */
const hourOn = (shard = first.shard): MarketSpec[] =>
  [59_800, ...STRIKES, 60_300].map((floorStrike) =>
    windowSpec(first.closeTs - 3_600_000, {
      ticker: strikeAt(floorStrike),
      eventTicker: EVENT,
      seriesTicker: HOURLY,
      kind: "above",
      closeTs: first.closeTs,
      floorStrike,
      floorInclusive: false,
      bands: WHOLE_CENTS,
      shard,
    })
  )

/** What a strike shows: YES at this many cents, our own odds of it in percent, and how many contracts are there. */
type Shown = readonly [ask: number, odds: number, contracts?: number]

/** Shows the four strikes that a look is about. Nothing is worth buying where `offers` names nothing. */
function show(desk: Desk, offers: Partial<Record<Strike, Shown>>): void {
  for (const strike of STRIKES) {
    const [ask, odds, contracts = PLENTY] = offers[strike] ?? [50, 50]
    const ticker = strikeAt(strike)
    desk.setNight(ticker, {
      nightTs: NOON - 12 * 3_600_000,
      model: odds / 100,
      tails: "window",
    })
    desk.show(ticker, ask - 1, ask, contracts)
  }
}

/** A plan with nothing but the hour, or with other strategies before it. */
const hourly = (
  rule = LADDER_ABOVE_98,
  ...before: { id: string; series: string }[]
): BotControl["plan"] => ({
  kind: "set",
  legs: [
    ...before.map(({ id, series }) => ({
      id,
      rule: FAVORITE,
      markets: [{ series, share: 1 }],
    })),
    { id: "hour", rule, markets: [{ series: HOURLY, share: 1 }] },
  ],
})

/**
 * Half of the Kelly stake, as a new account has it. For $100 and odds of 99.8% that is
 * $39.26, which buys 39.62 contracts at 99 cents and their fee.
 */
const BY_EDGE: BotMoney = {
  bankroll: 0,
  openedTs: 0,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
  edge: { follows: false, priorOrders: 0, halfLifeDays: 30 },
}

/** A desk with so many dollars, the hour on its list, and a bot that the owner started. */
async function started(
  plan: BotControl["plan"] = hourly(),
  shard = first.shard,
  cash = 100,
  money = BY_EDGE
): Promise<{ desk: Desk; trader: Trader }> {
  const desk = await setUp("real")
  desk.exchange.floor.open(dollars(cash))
  for (const spec of hourOn(shard)) desk.list(spec)
  const trader = desk.trader("a", {
    series: { updown: first.seriesTicker, ladder: HOURLY },
  })
  await desk.arm(LADDER_ABOVE_98, {
    limits: NO_LIMITS,
    armedUntil: null,
    money,
    plan,
  })
  await running(desk)
  return { desk, trader }
}

/** The market and the number of every order that the exchange got, oldest first. */
const names = (desk: Desk): string[] =>
  desk.exchange.requests
    .filter(({ call }) => call === CREATE)
    .map(({ body }) => String(body?.client_order_id).replace(/^\w+-/, ""))

const holds = (desk: Desk, trader: Trader, strike: Strike): Promise<void> =>
  desk.until(() => {
    expect(positionOf(trader, strikeAt(strike))).toBeGreaterThan(0)
  })

describe("the order of the hour", () => {
  it("leaves at a whole cent and to the hundredth of a contract, once an hour, and is held to the result", async () => {
    const { desk, trader } = await started()
    await toTurn(desk, 13)
    show(desk, { 59_900: [99, 99.8], 60_000: [99, 99.5] })
    await holds(desk, trader, 59_900)
    await settled(desk, trader)
    expect(sent(desk)).toEqual([{ contracts: 39.62, cents: 99 }])
    expect(names(desk)).toEqual([`hour-${strikeAt(59_900)}-1`])
    expect(turnedDown(desk)).toEqual([])

    // A minute later another strike leaves more. The hour has had its order.
    await toTurn(desk, 12)
    show(desk, { 59_900: [99, 99.8], 60_000: [99, 99.95] })
    await desk.pass(300)
    expect(sent(desk)).toHaveLength(1)

    const { floor } = desk.exchange
    const before = floor.cash
    for (const strike of STRIKES)
      desk.settle(strikeAt(strike), strike <= 60_000 ? "yes" : "no")
    await desk.until(() => {
      expect(trader.state?.account.results[strikeAt(59_900)]).toBe("yes")
    })
    await settled(desk, trader)
    expect(floor.cash - before).toBe(dollars(39.62))
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        problem: null,
        counts: { legs: { hour: { bought: 1, filled: 1, markets: 1 } } },
      })
    })
  })

  it("buys no more than stands at the best price, and nothing after that", async () => {
    const { desk, trader } = await started()
    await toTurn(desk, 13)
    show(desk, { 59_900: [99, 99.8, 7] })
    await holds(desk, trader, 59_900)
    await settled(desk, trader)
    expect(sent(desk)).toEqual([{ contracts: 7, cents: 99 }])
    await toTurn(desk, 12)
    show(desk, { 60_000: [99, 99.8] })
    await desk.pass(300)
    expect(sent(desk)).toHaveLength(1)
  })
})

describe("strikes that take whole contracts only", () => {
  const onWholeOnly = async (cash: number) => {
    const all = await started(hourly(), first.shard, cash)
    for (const strike of STRIKES)
      all.desk.exchange.floor.wholeOnly.add(strikeAt(strike))
    await toTurn(all.desk, 13)
    show(all.desk, { 59_900: [99, 99.8], 60_000: [99, 99.5] })
    return all
  }

  it("get the order of the hour again in the same turn and on the same strike, without the part of a contract", async () => {
    const { desk, trader } = await onWholeOnly(100)
    await holds(desk, trader, 59_900)
    await settled(desk, trader)
    expect(tried(trader)).toEqual([
      { contracts: 39.62, status: "rejected" },
      { contracts: 39, status: "filled" },
    ])
    expect(names(desk)).toEqual([
      `hour-${strikeAt(59_900)}-1`,
      `hour-${strikeAt(59_900)}-2`,
    ])
    // It is one turn of one hour that bought, with two orders.
    await desk.until(async () => {
      expect((await desk.status())?.counts?.run).toEqual({
        bought: 1,
        ordered: 2,
        rejected: 1,
        filled: 1,
        markets: 1,
      })
    })

    // The refusal gave the hour its one purchase back, and the second order used it up.
    await toTurn(desk, 12)
    show(desk, { 60_000: [99, 99.95] })
    await desk.pass(300)
    expect(tried(trader)).toHaveLength(2)
  })

  it("leave the turn to another strike that is the better one by then, and it stays one turn", async () => {
    const { desk, trader } = await started()
    desk.exchange.floor.wholeOnly.add(strikeAt(59_900))
    await toTurn(desk, 13)
    // While the order is on its way the price of its strike runs away, and another strike gets a good one.
    const { release } = desk.exchange.hold(CREATE, "request")
    show(desk, { 59_900: [99, 99.8] })
    await desk.until(() => {
      expect(openOrders(trader.state?.ledger ?? {})).toHaveLength(1)
    })
    show(desk, { 60_000: [99, 99.8] })
    release()
    await holds(desk, trader, 60_000)
    await settled(desk, trader)
    expect(names(desk)).toEqual([
      `hour-${strikeAt(59_900)}-1`,
      `hour-${strikeAt(60_000)}-2`,
    ])
    // Only the first strike is known to take no parts of a contract.
    expect(tried(trader)).toEqual([
      { contracts: 39.62, status: "rejected" },
      { contracts: 39.62, status: "filled" },
    ])
    await desk.until(async () => {
      const status = await desk.status()
      expect(status?.counts?.run).toEqual({
        bought: 1,
        ordered: 2,
        rejected: 1,
        filled: 1,
        markets: 1,
      })
      expect(status?.turns).toMatchObject([
        { leg: "hour", ticker: strikeAt(60_000), why: null },
      ])
    })
  })

  it("get nothing while the stake of the hour does not pay for one contract, and the bot says why", async () => {
    // Half of the Kelly stake is 82 cents.
    const { desk, trader } = await onWholeOnly(2.1)
    await desk.until(async () => {
      const turn = (await desk.status())?.turns?.at(-1)
      expect(turn).toMatchObject({ ticker: strikeAt(59_900), why: "size" })
      expect(turn && noTradeWords(turn)).toMatch(
        /^the order would be too small/
      )
    })
    expect(tried(trader)).toEqual([{ contracts: 0.83, status: "rejected" }])

    // Better odds make the stake 1.04 dollars, and the hour still has its purchase.
    await toTurn(desk, 12)
    show(desk, { 59_900: [99, 99.99] })
    await holds(desk, trader, 59_900)
    expect(tried(trader).slice(1)).toEqual([{ contracts: 1, status: "filled" }])
  })
})

describe("a person who trades the same hour by hand", () => {
  it.each<{ where: string; strike: Strike }>([
    { where: "the strike that the bot buys", strike: 59_900 },
    { where: "another strike", strike: 60_100 },
  ])(
    "changes no stake of the bot, on $where, and stays out of its trades",
    async ({ strike }) => {
      const { desk, trader } = await started()
      const ticker = strikeAt(strike)
      show(desk, { [strike]: [90, 50] })
      desk.exchange.floor.byHand(ticker, "bid", 9_000, 10 * CONTRACT)
      await desk.until(() => {
        expect(positionOf(trader, ticker)).toBe(10 * CONTRACT)
      })
      await settled(desk, trader)

      await toTurn(desk, 13)
      show(desk, { 59_900: [99, 99.8] })
      await desk.until(() => {
        expect(sent(desk)).toHaveLength(1)
      })
      await settled(desk, trader)
      // The person paid $9, and a fee of 6.3 cents that the account has less. The stake is $39.23, and all of it is the bot's.
      expect(sent(desk)).toEqual([{ contracts: 39.59, cents: 99 }])
      expect(desk.held(strikeAt(59_900))).toBe(
        3_959 + (strike === 59_900 ? 10 * CONTRACT : 0)
      )

      for (const one of STRIKES) desk.settle(strikeAt(one), "yes")
      await desk.until(async () => {
        // A cent less the fee on each of its own contracts, and nothing of the person's.
        expect((await desk.status())?.legs?.[0]?.pnl).toBeCloseTo(
          dollars(39.59 * (0.01 - 0.000693)),
          -3
        )
      })
    }
  )
})

describe("a process that dies between the order and its fill", () => {
  it("leaves the memory, the orders and the stake of the hour to the next one", async () => {
    // With two orders an hour, the second one shows what the next process remembers.
    const twice = { ...LADDER_ABOVE_98, maxEntries: 2 }
    const { desk, trader: old } = await started(hourly(twice))
    await toTurn(desk, 13)
    // Ten contracts of the stake are there, and no more.
    show(desk, { 59_900: [99, 99.8, 10] })
    // The books only change in a look, and this is the look that sends the order.
    await desk.until(() => {
      expect(openOrders(old.state?.ledger ?? {})).toHaveLength(1)
    })
    expect(positionOf(old, strikeAt(59_900))).toBe(0)
    desk.kill(old)
    await desk.until(() => {
      expect(desk.held(strikeAt(59_900))).toBe(10 * CONTRACT)
    })

    const next = desk.trader("b", {
      series: { updown: first.seriesTicker, ladder: HOURLY },
    })
    await holds(desk, next, 59_900)
    await settled(desk, next)
    expect(next.state?.run?.id).toBe(old.state?.run?.id)
    expect(next.state?.rules).toEqual({
      [ruleKey("hour", EVENT)]: expect.objectContaining({
        entries: 1,
      }) as unknown,
    })

    // The second order of the hour, on another strike, gets what the first one left of the stake: $39.25 less $9.90.
    await toTurn(desk, 11)
    show(desk, { 60_000: [99, 99.8] })
    await holds(desk, next, 60_000)
    await settled(desk, next)
    expect(sent(desk)).toEqual([
      { contracts: 10, cents: 99 },
      { contracts: 29.62, cents: 99 },
    ])
    expect(names(desk)).toEqual([
      `hour-${strikeAt(59_900)}-1`,
      `hour-${strikeAt(60_000)}-2`,
    ])

    // That was the last one, whatever else is offered.
    await toTurn(desk, 10)
    show(desk, { 60_100: [99, 99.9] })
    await desk.pass(300)
    expect(sent(desk)).toHaveLength(2)
    expect(await checkSignalLog(desk.store, desk.owner)).toMatchObject({
      ok: true,
    })
  })
})

describe("a process whose disk is gone", () => {
  it("knows the purchase of the hour from the exchange, also before any contract is listed", async () => {
    const { desk, trader: old } = await started()
    const { exchange, store, owner, clock } = desk
    const { saved: copy } = await readBotState(store, owner)
    await toTurn(desk, 13)
    show(desk, { 59_900: [99, 99.8] })
    await holds(desk, old, 59_900)
    await settled(desk, old)
    desk.kill(old)

    // The last copy of the books is from before the order. What `bookRecovery` does with it.
    const kalshi = kalshiBookkeeper(
      exchange.credentials,
      exchange.hosts,
      clock.now,
      undefined
    )
    const { saved, count } = await withLostOrders(
      copy!,
      await kalshi.orders(0, 0),
      (ticker) => kalshi.market(ticker)
    )
    expect(count).toBe(1)
    const { etag } = await readBotState(store, owner)
    await replaceBotState(store, owner, saved, etag)

    const next = desk.trader("b", {
      series: { updown: first.seriesTicker, ladder: HOURLY },
    })
    const listed = (markets: MarketSpec[]): void => {
      next.hear({ type: "markets", markets }, clock.now())
    }
    listed([])
    await holds(desk, next, 59_900)
    await settled(desk, next)
    listed([first, ...hourOn()])
    // The better odds of another strike would buy eight dollars more.
    await toTurn(desk, 12)
    show(desk, { 60_000: [99, 99.95] })
    await desk.pass(300)
    expect(names(desk)).toEqual([`hour-${strikeAt(59_900)}-1`])
  })
})

describe("an hour on another of Kalshi's exchanges than the 15-minute windows", () => {
  const ELSEWHERE = 5

  it("takes a bot there that trades nothing else, and the window's strike is read all the same", async () => {
    // Left alone, the bot would bring the $100 there too: see `cash-moves-real.test.ts`.
    const money = { ...BY_EDGE, moveCash: false }
    const { desk, trader } = await started(hourly(), ELSEWHERE, 100, money)
    desk.exchange.floor.deposit(dollars(60), ELSEWHERE)
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        cash: dollars(60),
      })
    })
    await toTurn(desk, 13)
    show(desk, { 59_900: [99, 99.8] })
    await holds(desk, trader, 59_900)
    await settled(desk, trader, ELSEWHERE)
    // The stake of the $60 that lie there.
    expect(sent(desk)).toEqual([{ contracts: 23.77, cents: 99 }])
  })

  it("waits when another strategy comes first in the plan, and counts one look a minute", async () => {
    const { desk, trader } = await started(
      hourly(LADDER_ABOVE_98, { id: "btc", series: first.seriesTicker }),
      ELSEWHERE
    )
    await toTurn(desk, 13)
    desk.show(A, 50, 52, PLENTY)
    show(desk, { 59_900: [99, 99.8] })
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        problem: expect.stringMatching(/some strategies/) as string,
        counts: { legs: { hour: { exchange: 1 } } },
      })
    })
    expect(sent(desk)).toEqual([])
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
  })
})
