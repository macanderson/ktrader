import type { MarketView, Rule } from "@ktrader/core"
import { NEW_RULE_STATE } from "@ktrader/core/sim/rule-engine"
import { orderWith, viewWith } from "@ktrader/core/sim/testing"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import { bench, LIMITS, market, OPEN, ruleWith } from "./testing/bench"
import type { TraceLine } from "./trader"
import { TurnTracer } from "./turn-trace"

const TICKER = "TEST-1"
const TURNS = ruleWith({
  every: 60,
  maxEntries: 13,
  filters: { secondsLeft: { min: 120, max: 840 } },
})

/** A paper bot 30 seconds into a window, and what it tells. */
function told(start = OPEN + 30_000) {
  const desk = bench(start)
  const lines: TraceLine[] = []
  const runs = new Set<string | null>()
  const trader = desk.trader("a", {
    trace: (line, runId) => {
      lines.push(line)
      runs.add(runId)
    },
  })
  desk.list(market())
  const pass = async (seconds: number, priced = true): Promise<void> => {
    for (let passed = 0; passed < seconds; passed += 5) {
      if (priced) desk.quote(TICKER, 48, 50)
      await desk.run(5_000)
    }
  }
  const of = (kind: TraceLine["kind"]): string[] =>
    lines.filter((line) => line.kind === kind).map(({ text }) => text)
  return { desk, trader, lines, runs, pass, of }
}

describe("a turn that got no look in time", () => {
  const RULE = findVersion("learned-odds@12")!.rule

  /** What is told of the turn that began nine seconds ago, when the look before it was half a minute earlier. */
  function late(
    secondsLeft: number,
    {
      rule = RULE,
      entries = 0,
      ...changes
    }: Partial<MarketView> & { rule?: Rule; entries?: number } = {}
  ) {
    const tracer = new TurnTracer()
    const state = { ...NEW_RULE_STATE, entries }
    const turn = market().closeTs - secondsLeft * 1_000
    const look = (ts: number) =>
      tracer.look(rule, state, state, viewWith({ ts, ...changes }))
    look(turn - 30_000)
    return look(turn + 9_000)
  }

  it("was not seen, where the rule could have bought", () => {
    expect(late(120)).toMatchObject({
      words:
        "2 min left. Turn missed. The bot could not see the market at that moment.",
      reading: { why: "missed" },
      outcome: "not_seen",
    })
    // What costs too much now, or is on order now, may not have been so then.
    expect(late(120, { bid: 100, ask: 9_900 })?.outcome).toBe("not_seen")
    expect(late(120, { orders: [orderWith()] })?.outcome).toBe("not_seen")
  })

  it("is no lost look where the time, the news, the hours or the purchases keep the rule out", () => {
    expect(late(60)).toMatchObject({
      words: "1 min left. No trade: it is too late in the window.",
      reading: { why: "late", sides: [] },
      outcome: "late",
    })
    expect(late(120, { newsWindow: true })?.outcome).toBe("news")
    // It is 10 AM.
    const hours = { from: 15, to: 17 }
    const rule = { ...RULE, filters: { ...RULE.filters, hours } }
    expect(late(120, { rule })?.outcome).toBe("hours")
    const entries = RULE.maxEntries
    expect(late(120, { entries })?.outcome).toBe("most_buys")
  })
})

describe("a turn of a rule whose stake goes by a model", () => {
  const rule = ruleWith({
    ...TURNS,
    size: { kind: "kelly", fraction: 0.5, bankroll: 4, cap: null },
    stakeModelVersion: "a".repeat(64),
  })

  /** What is told of one turn, of which the looks in time saw these odds of the stake's model. */
  function turnOf(traded: Rule, stakeOdds: (number | null)[], over = 9_000) {
    const tracer = new TurnTracer()
    const turn = market().closeTs - 120_000
    const look = (late: number, odds: number | null) =>
      tracer.look(
        traded,
        NEW_RULE_STATE,
        NEW_RULE_STATE,
        viewWith({
          ts: turn + late,
          stakeOdds:
            odds === null ? null : { modelVersion: "a".repeat(64), odds },
        })
      )
    stakeOdds.forEach((odds, i) => look(500 * (i + 1), odds))
    return look(over, null)
  }

  const missed = {
    words:
      "2 min left. Turn missed. The model that sets the stake had no odds.",
    reading: { why: "missed" },
    outcome: "no_odds",
  }

  it("is missed for lack of odds when the model had none all along", () => {
    expect(turnOf(rule, [null, null])).toMatchObject(missed)
    const pace = { perMinute: 20, entries: "change", exits: "turn" } as const
    // It has the whole turn, and is told near its end.
    expect(turnOf({ ...rule, pace }, [null], 59_900)).toMatchObject(missed)
  })

  it("is not, once a look had them", () => {
    expect(turnOf(rule, [null, 0.2])?.outcome).not.toBe("no_odds")
    // Without the field nothing of this counts.
    const plain = { ...rule, stakeModelVersion: undefined }
    expect(turnOf(plain, [null])?.words).not.toContain("sets the stake")
  })
})

describe("the bot's live log of its turns", () => {
  it("tells of every turn once, and of what became of its order", async () => {
    const { desk, pass, of } = told()
    await desk.arm(TURNS)
    await pass(100)
    expect(of("minute")).toEqual([
      "14 min left. Wants to buy 1 UP at 50.0¢. No odds. UP costs 50.0¢. DOWN costs 52.0¢.",
      "13 min left. Wants to buy 1 UP at 50.0¢. No odds. UP costs 50.0¢. DOWN costs 52.0¢.",
    ])
    expect(of("order").slice(0, 2)).toEqual([
      "Sent: buy 1 UP at 50.0¢ or better. The rule always wants this side.",
      "Filled: bought 1 UP at 50.0¢, fee $0.02.",
    ])
  })

  it("says of a turn within the pause after an order that the rule pauses", async () => {
    const { desk, pass, of } = told()
    await desk.arm({ ...TURNS, cooldown: 120 })
    await pass(220)
    expect(of("minute").map((text) => text.slice(0, 40))).toEqual([
      "14 min left. Wants to buy 1 UP at 50.0¢.",
      "13 min left. No trade: the rule pauses a",
      "12 min left. Wants to buy 1 UP at 50.0¢.",
      "11 min left. No trade: the rule pauses a",
    ])
    expect(desk.sends).toHaveLength(2)
  })

  it("tells once of a turn that bids first and buys nothing, also when the rule pauses for longer than a turn after a buy", async () => {
    const { desk, pass, of } = told()
    desk.setOdds(TICKER, 0.7)
    await desk.arm(
      ruleWith({
        every: 60,
        maxEntries: 13,
        cooldown: 180,
        entry: { kind: "edge", minEdge: 1, odds: "model" },
        order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
      })
    )
    await pass(30)
    // Nobody sells at the bid, and the price is gone when the bid is over.
    for (let second = 0; second < 20; second += 1) {
      desk.quote(TICKER, 80, 82)
      await desk.run(1_000)
    }
    expect(of("minute")).toEqual([
      expect.stringMatching(/^14 min left. Wants to buy 1 UP at 48.0¢/),
    ])
    expect((await desk.status())?.counts?.run).toMatchObject({ bought: 1 })
  })

  it("tells of a turn that was missed, and why", async () => {
    const { desk, pass, of } = told()
    await desk.arm(TURNS)
    await pass(60, false)
    expect(of("minute")).toEqual([
      "14 min left. Turn missed. There was no price.",
    ])
  })

  it("tells of an order that the limits refused, as a warning in every turn", async () => {
    const { desk, lines, pass } = told()
    await desk.arm(TURNS, { limits: { ...LIMITS, maxMarketLoss: 1_200_000 } })
    await pass(220)
    const refused = lines.filter(({ level }) => level === "warn")
    // Two contracts fit into the limit. The third and the fourth turn are refused.
    expect(refused).toHaveLength(2)
    expect(refused[0]?.text).toMatch(/^Not sent: buy 1 UP at 50\.0¢\. /)
    expect(refused[0]?.ticker).toBe(TICKER)
  })

  it("does not call an order sent that never left", async () => {
    const { desk, pass, of } = told()
    const swap = desk.store.compareAndSwap.bind(desk.store)
    desk.store.compareAndSwap = (name, body, expected) =>
      name.includes("/signals/")
        ? Promise.reject(new Error("The store did not answer."))
        : swap(name, body, expected)
    await desk.arm(TURNS)
    await pass(60)
    expect(desk.sends).toEqual([])
    const orders = of("order")
    expect(orders.some((text) => text.includes("It was never sent"))).toBe(true)
    expect(orders.filter((text) => text.startsWith("Sent"))).toEqual([])
  })

  it("says what a settled market held and brought", async () => {
    const { desk, pass, of } = told()
    await desk.arm(TURNS)
    await pass(60)
    desk.list({ ...market(), status: "determined", result: "no" })
    await desk.run(4_000)
    expect(of("order").at(-1)).toBe(
      "Settled: DOWN. Held 1 UP, lost $0.50 before fees."
    )
  })

  it("says what a run takes over from the one before", async () => {
    const { desk, pass, of } = told()
    await desk.arm(TURNS)
    await pass(40)
    await desk.control({ enabled: false })
    await pass(10)
    await desk.arm(TURNS)
    await pass(10)
    expect(of("order")).toContain(
      "The run starts with 1 UP from an earlier run. Its result counts to the run that bought it."
    )
  })

  it("names the run with every line", async () => {
    const { desk, trader, runs, pass } = told()
    await desk.arm(TURNS)
    await pass(100)
    expect([...runs]).toEqual([trader.state?.run?.id])
  })

  it("tells of no turn while a run may only close what it holds", async () => {
    const { desk, trader, pass } = told()
    await desk.arm(TURNS)
    await pass(60)
    expect(trader.state?.account.positions[TICKER]?.qty).toBeGreaterThan(0)
    trader.leave()
    await desk.run(2_000)
    const later: TraceLine[] = []
    const after = desk.trader("b", {
      checksumLike: (frozen) => `${frozen.slice(0, 3)}${"0".repeat(28)}`,
      trace: (line) => {
        later.push(line)
      },
    })
    desk.list(market())
    await pass(100)
    expect((await desk.status())?.note).toContain("The bot's code has changed")
    expect(after.state?.account.positions[TICKER]?.qty).toBeGreaterThan(0)
    expect(later.filter(({ kind }) => kind === "minute")).toEqual([])
  })

  it("puts every turn into the status as numbers, as soon as it is decided", async () => {
    const { desk, pass } = told()
    await desk.arm(TURNS)
    await pass(35)
    expect((await desk.status())?.turns).toMatchObject([
      {
        ticker: TICKER,
        turn: OPEN + 60_000,
        closeTs: market().closeTs,
        side: "yes",
        why: null,
        limit: 5_000,
        refused: null,
        sides: [
          { side: "yes", price: 5_000, meets: true },
          { side: "no", price: 5_200, meets: false },
        ],
      },
    ])
    await pass(60)
    expect(
      (await desk.status())?.turns?.map(({ turn }) => turn - OPEN)
    ).toEqual([60_000, 120_000])
  })

  it("goes on with the turns of the process before", async () => {
    const { desk, trader, pass } = told()
    await desk.arm(TURNS)
    await pass(100)
    trader.leave()
    await desk.run(2_000)
    desk.trader("b")
    desk.list(market())
    await pass(60)
    expect(
      (await desk.status())?.turns?.map(({ turn }) => turn - OPEN)
    ).toEqual([60_000, 120_000, 180_000])
  })

  it("says in the status why the order of a turn was not sent", async () => {
    const { desk, pass } = told()
    await desk.arm(TURNS, { limits: { ...LIMITS, maxMarketLoss: 1_200_000 } })
    await pass(220)
    const turns = (await desk.status())?.turns ?? []
    expect(turns).toHaveLength(4)
    expect(turns.map(({ refused }) => refused !== null)).toEqual([
      false,
      false,
      true,
      true,
    ])
  })

  it("puts a turn that was missed into the status too", async () => {
    const { desk, pass } = told()
    await desk.arm(TURNS)
    await pass(60, false)
    expect((await desk.status())?.turns).toMatchObject([
      { turn: OPEN + 60_000, why: "missed", side: null, sides: [] },
    ])
  })

  it("says nothing while no run is on", async () => {
    const { lines, pass } = told()
    await pass(100)
    expect(lines).toEqual([])
  })
})
