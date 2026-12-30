/**
 * Bitcoin's hourly levels above 98¢ in the bot, on paper: one purchase an hour over
 * four strikes. Which strike a look picks is tested in the core (`sim/ladder-step.test.ts`),
 * and real money in `ladder-real.test.ts`.
 */
import type { BotMoney } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { heldByLeg } from "./legs"
import { openPositions } from "@ktrader/core/risk/account"
import { ABOVE_98 } from "@ktrader/core/rules/above-98"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { describe, expect, it } from "vitest"

import { bench, OPEN } from "./testing/bench"
import type { Bench } from "./testing/bench"
import {
  CLOSE,
  DULL_LADDER,
  HOUR,
  hourAt,
  ladderLeg,
  MINUTE,
  NIGHT,
  QUARTER,
  quotesOf,
  SERIES,
  settledAt,
  strikeAt,
  STRIKES,
  tonight,
  until,
  windowAt,
  WINDOWS,
} from "./testing/ladder"
import type { Ladder } from "./testing/ladder"
import type { Trader } from "./trader"

/** Two strikes that the rule buys. The one at 49,900 has more left after its price. */
const TWO: Ladder = {
  ...DULL_LADDER,
  49_900: { ask: 99, odds: 99.8 },
  50_000: { ask: 99, odds: 99.5 },
}
/** One that it buys. */
const ONE: Ladder = { ...DULL_LADDER, 50_000: { ask: 99, odds: 99.5 } }

/** A bot that has traded this rule since a minute before the last quarter of the first hour. */
async function started(
  changes: Parameters<Bench["arm"]>[1] = {},
  { rule = LADDER_ABOVE_98, start = QUARTER - MINUTE } = {}
): Promise<{ desk: Bench; trader: Trader; lines: string[] }> {
  const desk = bench(start)
  const lines: string[] = []
  const trader = desk.trader("a", {
    series: SERIES,
    trace: ({ text }) => lines.push(text),
  })
  desk.list(windowAt(), ...hourAt())
  await desk.arm(rule, { armedUntil: desk.now + 100 * HOUR, ...changes })
  return { desk, trader, lines }
}

/** The orders that left, each without its run: the strategy, the market and the number. */
const sent = (desk: Bench, trader: Trader): string[] => {
  const { run, pastRuns = [] } = trader.state ?? {}
  const runs = [...pastRuns.map(({ row }) => row.id), run?.id ?? ""]
  return desk.sends.map(({ clientId }) => {
    const id = runs.find((one) => clientId.startsWith(`${one}-`)) ?? ""
    return clientId.slice(id.length + 1)
  })
}

const heldOn = (trader: Trader): Record<string, number> =>
  Object.fromEntries(
    openPositions(trader.state!.account).map(({ ticker, qty }) => [
      ticker,
      qty / CONTRACT,
    ])
  )

const countsOf = async (desk: Bench) => (await desk.status())?.counts

describe("one hour", () => {
  it("is one purchase, on the strike with the most left, held to the result", async () => {
    const { desk, trader } = await started()
    await until(desk, QUARTER + 70_000, TWO)
    expect(sent(desk, trader)).toEqual([`${strikeAt(49_900)}-1`])
    // Now another strike leaves much more. The hour has had its purchase.
    const better = { ...TWO, 50_100: { ask: 99, odds: 99.99 } }
    await until(desk, CLOSE - 1_000, better)
    expect(sent(desk, trader)).toHaveLength(1)
    expect(heldOn(trader)).toEqual({ [strikeAt(49_900)]: 1 })
    // YES at 99¢ and a fee of 0.0693¢, taken as 99.07¢.
    desk.list(...settledAt(50_050, [windowAt(), ...hourAt()]))
    await desk.run(5_000)
    expect(heldOn(trader)).toEqual({})
    expect(await desk.status()).toMatchObject({
      pnlRun: 9_300,
      feesTotal: 700,
      counts: { run: { bought: 1, ordered: 1, filled: 1, markets: 1 } },
    })
  })

  it("can be NO on a strike above the price", async () => {
    const { desk, trader } = await started()
    const above = {
      ...DULL_LADDER,
      50_200: { bid: 1, ask: 2, odds: 0.2 },
    }
    await until(desk, QUARTER + 70_000, above)
    expect(heldOn(trader)).toEqual({ [strikeAt(50_200)]: -1 })
    desk.list(...settledAt(50_050, [windowAt(), ...hourAt()]))
    await desk.run(5_000)
    expect((await desk.status())?.pnlRun).toBe(9_300)
  })

  it("begins with its last quarter, and is about four strikes around that of the 15-minute window", async () => {
    const { desk, trader } = await started({}, { start: OPEN + 5 * MINUTE })
    // All of these are worth buying, all hour long.
    const cheap = { ask: 99, odds: 99.9 }
    const early: Ladder = { ...DULL_LADDER, 50_000: cheap, 50_100: cheap }
    await until(desk, QUARTER - 1_000, early)
    expect(sent(desk, trader)).toEqual([])
    expect((await countsOf(desk))?.run).toEqual({})
    // The rule's first look is at the end of the first minute.
    await until(desk, QUARTER + 59_000, early)
    expect(sent(desk, trader)).toEqual([])
    expect((await countsOf(desk))?.run).toEqual({ early: 1 })
    // The third strike below and the third one above have no part in it.
    const outside: Ladder = { ...DULL_LADDER, 49_800: cheap, 50_300: cheap }
    await until(desk, QUARTER + 150_000, outside)
    expect(sent(desk, trader)).toEqual([])
    expect((await countsOf(desk))?.run).toEqual({ early: 1, fair: 2 })
    await until(desk, QUARTER + 190_000, { ...outside, 49_900: cheap })
    expect(sent(desk, trader)).toEqual([`${strikeAt(49_900)}-1`])
  })

  it("is the last quarter alone for the event at 5 PM in New York too, which is open for days and has other strikes", async () => {
    const strikes = [49_250, 49_500, 49_750, 50_000, 50_250, 50_500, 50_750]
    const spec = { openTs: CLOSE - 7 * 24 * HOUR }
    const { desk, trader } = await started({}, { start: OPEN + 5 * MINUTE })
    desk.list(windowAt(), ...hourAt(CLOSE, spec, strikes))
    const cheap = { ask: 99, odds: 99.5 }
    const dull = Object.fromEntries(
      strikes.map((strike) => [strike, { ask: 50, odds: 50 }])
    )
    // Around 50,040 lie 49,750 and 50,000 below, and 50,250 and 50,500 above.
    await until(desk, QUARTER + 59_000, { ...dull, 49_750: cheap })
    expect(sent(desk, trader)).toEqual([])
    await until(desk, QUARTER + 150_000, {
      ...dull,
      49_500: { ask: 99, odds: 99.9 },
      50_750: { ask: 99, odds: 99.9 },
    })
    expect(sent(desk, trader)).toEqual([])
    await until(desk, QUARTER + 190_000, { ...dull, 49_750: cheap })
    expect(sent(desk, trader)).toEqual([`${strikeAt(49_750)}-1`])
    expect((await countsOf(desk))?.windows).toMatchObject([
      {
        openTs: QUARTER,
        closeTs: CLOSE,
        tally: { early: 1, fair: 2, bought: 1 },
      },
    ])
  })

  it("is followed by the next one, which has a purchase of its own", async () => {
    const { desk, trader } = await started()
    await until(desk, CLOSE - 1_000, ONE)
    const next = CLOSE + HOUR
    desk.list(
      ...settledAt(50_050, [windowAt(), ...hourAt()]),
      windowAt(next, 50_140),
      ...hourAt(next)
    )
    // The window's strike is another one now, and so are the four strikes: 50,000 to 50,300.
    const now: Ladder = {
      ...DULL_LADDER,
      49_900: { ask: 99, odds: 99.9 },
      50_300: { ask: 99, odds: 99.5 },
    }
    await until(desk, next - 13 * MINUTE, now, next)
    expect(sent(desk, trader)).toEqual([
      `${strikeAt(50_000)}-1`,
      `${strikeAt(50_300, next)}-1`,
    ])
    expect((await countsOf(desk))?.run).toMatchObject({ markets: 2, bought: 2 })
  })
})

describe("the counts for the page", () => {
  it("have one look a minute for the hour, and not one for each strike", async () => {
    const { desk } = await started()
    await until(desk, CLOSE - 1_000, DULL_LADDER)
    const counts = await countsOf(desk)
    // From the end of the first minute to the end of the 13th. The two others are outside of the rule's time.
    const tally = { early: 1, fair: 13, late: 1 }
    expect(counts?.run).toEqual(tally)
    expect(counts?.windows).toEqual([
      { openTs: QUARTER, closeTs: CLOSE, tally },
    ])
  })

  it("lie in the window of the 15-minute contract, apart for each strategy", async () => {
    const { desk, trader } = await started({
      plan: {
        kind: "set",
        legs: [
          {
            id: "top",
            rule: ABOVE_98,
            markets: [{ series: WINDOWS, share: 1 }],
          },
          ladderLeg(),
        ],
      },
    })
    const window = windowAt()
    desk.setNight(window.ticker, { nightTs: NIGHT, model: 0.5 })
    for (const stop of [30, 60, 90, 120, 150]) {
      desk.quote(window.ticker, 49, 50)
      await until(desk, QUARTER + stop * 1_000, ONE)
      desk.quote(window.ticker, 49, 50)
    }
    expect(sent(desk, trader)).toEqual([`hour-${strikeAt(50_000)}-1`])
    const counts = await countsOf(desk)
    expect(counts?.windows).toHaveLength(1)
    expect(counts?.legs?.hour).toMatchObject({ bought: 1, markets: 1 })
    expect(counts?.legs?.top).not.toHaveProperty("bought")
  })

  it("say that the bot was off for the hour's looks in which it was", async () => {
    const { desk } = await started()
    await until(desk, QUARTER + 70_000, DULL_LADDER)
    await desk.control({ enabled: false })
    await until(desk, QUARTER + 190_000, DULL_LADDER)
    expect((await countsOf(desk))?.windows).toEqual([
      {
        openTs: QUARTER,
        closeTs: CLOSE,
        tally: { early: 1, fair: 1, off: 2 },
      },
    ])
  })
})

describe("a hole in the prices", () => {
  const { 49_900: best, ...others } = TWO

  it("holds up the look, because the strike without a price could be the best one", async () => {
    const { desk, trader } = await started()
    // No price of 49,900 has come yet. It comes two seconds after the end of the minute.
    await until(desk, QUARTER + 62_000, others)
    expect(sent(desk, trader)).toEqual([])
    await until(desk, QUARTER + 63_500, { ...others, 49_900: best })
    expect(sent(desk, trader)).toEqual([`${strikeAt(49_900)}-1`])
  })

  it("does not cost the look: after four seconds it goes by the other strikes", async () => {
    const { desk, trader } = await started()
    await until(desk, QUARTER + 63_000, others)
    expect(sent(desk, trader)).toEqual([])
    await until(desk, QUARTER + 66_000, others)
    expect(sent(desk, trader)).toEqual([`${strikeAt(50_000)}-1`])
  })

  it("is an old price as well as none", async () => {
    const { desk, trader } = await started()
    // The price of 49,900 stops ten seconds before the end of the minute. After five it is too old.
    await until(desk, QUARTER + 50_000, TWO)
    await until(desk, QUARTER + 66_000, others)
    expect(sent(desk, trader)).toEqual([`${strikeAt(50_000)}-1`])
  })

  it("costs the look when no strike has a price", async () => {
    const { desk, trader } = await started()
    await until(desk, QUARTER + 30_000, TWO)
    await desk.run(40_000)
    expect(sent(desk, trader)).toEqual([])
    expect((await countsOf(desk))?.run).toEqual({ early: 1, old_price: 1 })
  })
})

describe("the strike of the 15-minute window", () => {
  it("is needed: without it the bot buys nothing and says why, and it buys at the first look that has it", async () => {
    const { desk, trader, lines } = await started()
    desk.list(windowAt(CLOSE, null), ...hourAt())
    await until(desk, QUARTER + 130_000, ONE)
    expect(sent(desk, trader)).toEqual([])
    // At the start of the quarter, and at the end of its first two minutes.
    expect((await countsOf(desk))?.run).toEqual({ no_strike: 3 })
    expect(lines).toContain(
      "14 min left. Turn missed. The hourly levels around the strike of the 15-minute window are not known."
    )
    desk.list(windowAt(), ...hourAt())
    await until(desk, QUARTER + 190_000, ONE)
    expect(sent(desk, trader)).toEqual([`${strikeAt(50_000)}-1`])
  })

  it("is missed too when the window is not listed, or when all known levels lie on one side of it", async () => {
    const { desk, trader } = await started()
    desk.list(...hourAt())
    await until(desk, QUARTER + 70_000, ONE)
    desk.list(windowAt(CLOSE, 51_000), ...hourAt())
    await until(desk, QUARTER + 130_000, ONE)
    expect(sent(desk, trader)).toEqual([])
    expect((await countsOf(desk))?.run).toEqual({ no_strike: 3 })
  })

  it("is the one of the window that closes with the hour, not of another", async () => {
    const { desk, trader } = await started()
    const before = windowAt(QUARTER, 49_810)
    desk.list(before, windowAt(), ...hourAt())
    await until(desk, QUARTER + 70_000, {
      ...DULL_LADDER,
      49_700: { ask: 99, odds: 99.9 },
      50_200: { bid: 1, ask: 2, odds: 0.4 },
    })
    expect(sent(desk, trader)).toEqual([`${strikeAt(50_200)}-1`])
  })
})

/** $10,000 on paper and stakes that go by the edge, as a new account has them. */
const MONEY: BotMoney = {
  ...DEFAULT_MONEY,
  bankroll: 10_000 * DOLLAR,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
  edge: { follows: false, priorOrders: 0, halfLifeDays: 30 },
}
const withMoney = { money: MONEY, limits: PAPER_LIMITS }

describe("the stake of the hour", () => {
  it("is what one order gets, at a quarter of a stake as at a whole one", async () => {
    const sizeAt = async (share: number): Promise<number> => {
      const { desk, trader } = await started({
        ...withMoney,
        plan: { kind: "set", legs: [ladderLeg("hour", share)] },
      })
      await until(desk, QUARTER + 70_000, ONE)
      expect(sent(desk, trader)).toHaveLength(1)
      return heldOn(trader)[strikeAt(50_000)] ?? 0
    }
    const whole = await sizeAt(1)
    const quarter = await sizeAt(0.25)
    // To the hundredth of a contract, although the price moves in whole cents.
    expect(Math.round(quarter * 100)).toBe(Math.floor(whole * 100 * 0.25))
  })

  it("is used up by what an earlier run holds on another strike of the hour", async () => {
    const plan = { kind: "set" as const, legs: [ladderLeg()] }
    const { desk, trader } = await started({ ...withMoney, plan })
    await until(desk, QUARTER + 70_000, TWO)
    const first = heldOn(trader)[strikeAt(49_900)] ?? 0
    expect(first).toBeGreaterThan(0)
    // The owner stops the bot and starts it again. The new run remembers no order of this hour.
    await desk.control({ enabled: false })
    await until(desk, QUARTER + 90_000, DULL_LADDER)
    await desk.arm(LADDER_ABOVE_98, {
      ...withMoney,
      plan,
      armedUntil: desk.now + HOUR,
    })
    await until(desk, QUARTER + 250_000, ONE)
    // The odds on 50,000 are lower, so the whole stake there is smaller than what lies on 49,900.
    expect(heldOn(trader)).toEqual({ [strikeAt(49_900)]: first })
    expect((await countsOf(desk))?.run).toMatchObject({ size: 3 })
  })

  it("is not what a strategy on the 15-minute window has: each buys with its own", async () => {
    const alone = await started({
      ...withMoney,
      plan: { kind: "set", legs: [ladderLeg("hour", 0.25)] },
    })
    await until(alone.desk, QUARTER + 70_000, ONE)
    const both = await started({
      ...withMoney,
      plan: {
        kind: "set",
        legs: [
          {
            id: "top",
            rule: ABOVE_98,
            markets: [{ series: WINDOWS, share: 0.25 }],
          },
          ladderLeg("hour", 0.25),
        ],
      },
    })
    const window = windowAt()
    both.desk.setNight(window.ticker, { nightTs: NIGHT, model: 0.995 })
    await until(both.desk, QUARTER + 58_000, ONE)
    both.desk.quote(window.ticker, 98.8, 99, 1_000)
    await until(both.desk, QUARTER + 70_000, ONE)
    expect(sent(both.desk, both.trader)).toEqual([
      `top-${window.ticker}-1`,
      `hour-${strikeAt(50_000)}-1`,
    ])
    const { parts } = both.trader.state!
    const byHour = heldByLeg(parts, "hour", strikeAt(50_000)).qty / CONTRACT
    expect(byHour).toBe(heldOn(alone.trader)[strikeAt(50_000)])
  })
})

describe("a restart in the middle of an hour", () => {
  it("remembers the purchase of the hour under the event's name, and takes its result", async () => {
    const { desk, trader } = await started()
    await until(desk, QUARTER + 70_000, TWO)
    desk.kill(trader)
    const next = desk.trader("b", { series: SERIES })
    desk.list(windowAt(), ...hourAt())
    const better = { ...TWO, 50_100: { ask: 99, odds: 99.99 } }
    await until(desk, CLOSE - 1_000, better)
    expect(sent(desk, next)).toEqual([`${strikeAt(49_900)}-1`])
    expect(Object.keys(next.state?.rules ?? {})).toEqual(["HOURLY-1"])
    expect(next.state?.rules["HOURLY-1"]).toMatchObject({ entries: 1 })
    desk.list(...settledAt(50_050, [windowAt(), ...hourAt()]))
    await desk.run(5_000)
    expect(await desk.status()).toMatchObject({
      pnlRun: 9_300,
      counts: { run: { bought: 1, markets: 1 } },
    })
  })
})

describe("an order that a limit of the owner's refuses", () => {
  it("is not the purchase of the hour: the next look buys, on whichever strike is best then", async () => {
    const { desk, trader, lines } = await started({
      limits: { ...PAPER_LIMITS, maxOrderContracts: 0.5 },
    })
    await until(desk, QUARTER + 70_000, TWO)
    expect(sent(desk, trader)).toEqual([])
    expect(lines.some((line) => line.startsWith("Not sent: "))).toBe(true)
    await desk.control({ limits: PAPER_LIMITS })
    await until(desk, QUARTER + 130_000, ONE)
    // Orders are numbered by the hour, so no two of them have one name.
    expect(sent(desk, trader)).toEqual([`${strikeAt(50_000)}-2`])
    expect((await countsOf(desk))?.run).toMatchObject({ limit: 1, bought: 1 })
  })
})

it("forgets the hours that are over, so that its books do not grow for ever", async () => {
  const { desk, trader } = await started()
  for (let n = 1; n <= 6; n += 1) {
    const closeTs = OPEN + n * HOUR
    desk.list(windowAt(closeTs), ...hourAt(closeTs))
    await desk.run(closeTs - 14 * MINUTE - 5_000 - desk.now)
    await until(desk, closeTs - 13 * MINUTE, ONE, closeTs)
    desk.list(...settledAt(50_050, [windowAt(closeTs), ...hourAt(closeTs)]))
    await desk.run(10_000)
  }
  expect(sent(desk, trader)).toHaveLength(6)
  // The last hours stay for an hour each.
  expect(Object.keys(trader.state?.rules ?? {}).length).toBeLessThan(3)
  expect(Object.keys(trader.state?.markets ?? {}).length).toBeLessThan(3)
}, 120_000)

it("goes by odds with the tails of the 15-minute window, and buys nothing by those that other rules see", async () => {
  const { desk, trader } = await started()
  await until(desk, QUARTER + 50_000, DULL_LADDER)
  // The odds of a rule that trades one hourly contract.
  for (const strike of STRIKES)
    desk.setNight(strikeAt(strike), { nightTs: NIGHT, model: 0.995 })
  const show = async (ts: number): Promise<void> => {
    while (desk.now < ts) {
      desk.feed(quotesOf(ONE, desk.now))
      await desk.run(1_000)
    }
  }
  await show(QUARTER + 70_000)
  expect(sent(desk, trader)).toEqual([])
  expect((await countsOf(desk))?.run).toEqual({ early: 1, no_odds: 1 })
  tonight(desk, ONE)
  await show(QUARTER + 130_000)
  expect(sent(desk, trader)).toEqual([`${strikeAt(50_000)}-1`])
})
