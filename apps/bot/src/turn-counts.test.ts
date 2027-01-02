import type { Rule } from "@ktrader/core"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import { OrderTimes } from "./order-times"
import { bench, LIMITS, market, OPEN, ruleWith } from "./testing/bench"
import type { TraderOptions } from "./trader"

const TICKER = "TEST-1"
const TURNS = ruleWith({
  every: 60,
  maxEntries: 13,
  filters: { secondsLeft: { min: 120, max: 840 } },
})
const BY_EDGE = ruleWith({
  every: 60,
  maxEntries: 13,
  entry: { kind: "edge", odds: "blended", minEdge: 1 },
  filters: { secondsLeft: { min: 120, max: 840 } },
})

/** A paper bot 30 seconds into a window. */
function counted(options: Partial<TraderOptions> = {}) {
  const desk = bench(OPEN + 30_000)
  const trader = desk.trader("a", options)
  desk.list(market())
  const pass = async (seconds: number, priced = true): Promise<void> => {
    for (let passed = 0; passed < seconds; passed += 1) {
      if (priced) desk.quote(TICKER, 48, 50)
      await desk.run(1_000)
    }
  }
  const run = async () => (await desk.status())?.counts?.run
  return { desk, trader, pass, run }
}

describe("the counts of turns in the bot's status", () => {
  it("counts turns, orders and markets apart", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(TURNS)
    await pass(100)
    expect(await run()).toEqual({
      bought: 2,
      ordered: 2,
      filled: 2,
      markets: 1,
    })
    const counts = (await desk.status())?.counts
    expect(counts?.today).toEqual(await run())
    expect(counts?.day).toEqual(await run())
    expect(counts?.windows).toEqual([
      { openTs: OPEN, closeTs: market().closeTs, tally: await run() },
    ])
  })

  it("counts why the rule bought nothing, by the rule's own answer", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(BY_EDGE)
    desk.setOdds(TICKER, 0.49)
    await pass(60)
    expect(await run()).toEqual({ fair: 1 })
    desk.setOdds(TICKER, 0.525)
    await pass(60)
    expect(await run()).toEqual({ fair: 1, small_edge: 1 })
  })

  it("counts a turn without odds", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(BY_EDGE)
    await pass(60)
    expect(await run()).toEqual({ no_odds: 1 })
  })

  it("counts what keeps the rule out anyway before the odds that are missing", async () => {
    const { desk, run } = counted()
    await desk.arm({
      ...BY_EDGE,
      filters: { ...BY_EDGE.filters, maxSpread: 3 },
    })
    const pass = async (seconds: number, bid: number, ask: number) => {
      for (let passed = 0; passed < seconds; passed += 1) {
        desk.quote(TICKER, bid, ask)
        await desk.run(1_000)
      }
    }
    // There are no odds in any turn. In the first the gap between the prices keeps the rule out anyway.
    await pass(60, 30, 50)
    expect(await run()).toEqual({ spread: 1 })
    await pass(60, 48, 50)
    expect(await run()).toEqual({ spread: 1, no_odds: 1 })
    // Twelve minutes on, the last turn has less time left than the rule wants.
    await pass(720, 48, 50)
    expect(await run()).toEqual({ spread: 1, no_odds: 12, late: 1 })
    expect((await desk.status())?.turns?.at(-1)).toMatchObject({
      why: "late",
      sides: [],
    })
  })

  /** A bot whose rule gets no look past its filters, or none past what the bot waits for. `quote` is told every second. */
  async function without(
    rule: Rule,
    quote: { bid: number | null; ask: number | null },
    options: Parameters<ReturnType<typeof bench>["trader"]>[1] = {}
  ) {
    const desk = bench(OPEN + 30_000)
    desk.trader("a", options)
    desk.list(market())
    await desk.arm(rule)
    return async (seconds: number, isQuoted = true) => {
      for (let passed = 0; passed < seconds; passed += 1) {
        const size = { bidQty: 10_000, askQty: 10_000, last: null }
        const quotes = [{ ticker: TICKER, ts: desk.now, ...quote, ...size }]
        if (isQuoted) desk.feed({ type: "quotes", quotes })
        await desk.run(1_000)
      }
      return (await desk.status())?.counts?.run
    }
  }

  it("counts no look as lost at a price that the rule does not buy at any odds", async () => {
    const rule = {
      ...BY_EDGE,
      filters: {
        ...BY_EDGE.filters,
        price: { min: 70, max: 98 },
        maxSpread: 3,
      },
    }
    // Somebody bids 99.4 cents for UP and nobody offers it, so there is no blend. DOWN costs 0.6.
    const oneSided = await without(rule, { bid: 9_940, ask: null })
    expect(await oneSided(60)).toEqual({ price: 1 })
    // The book is empty, which is no price that the bot failed to hear.
    const empty = await without(rule, { bid: null, ask: null })
    expect(await empty(60)).toEqual({ spread: 1 })
    const even = await without(rule, { bid: 4_900, ask: 5_000 })
    expect(await even(60)).toEqual({ price: 1 })
    const dear = await without(rule, { bid: 9_000, ask: 9_100 })
    expect(await dear(60)).toEqual({ no_odds: 1 })
    // The same while nobody vouches for the price of the coin.
    const options = { seriesProblem: () => "The index is away." }
    const away = await without(rule, { bid: 4_900, ask: 5_000 }, options)
    expect(await away(60)).toEqual({ price: 1 })
    const missed = await without(rule, { bid: 9_000, ask: 9_100 }, options)
    expect(await missed(60)).toEqual({ no_odds: 1 })
  })

  it("does not go by a price that is too old, and says that it was", async () => {
    const rule = {
      ...BY_EDGE,
      filters: { ...BY_EDGE.filters, price: { min: 70, max: 98 } },
    }
    const options = { seriesProblem: () => "The index is away." }
    for (const [given, reason] of [
      [{}, "old_price"],
      [options, "no_odds"],
    ] as const) {
      // The rule does not buy at 50 cents. Nobody knows whether it still costs that.
      const pass = await without(rule, { bid: 4_900, ask: 5_000 }, given)
      await pass(10)
      expect(await pass(50, false)).toEqual({ [reason]: 1 })
    }
  })

  /** A bot of a published version whose prices stop 10 seconds before its first turn. The odds stay as fresh as ever. */
  async function silent(version: string, ask: number, odds: number) {
    const desk = bench(OPEN + 30_000)
    const lines: string[] = []
    desk.trader("a", {
      trace: ({ kind, text }) => {
        if (kind === "minute") lines.push(text)
      },
    })
    desk.list(market())
    desk.setOdds(TICKER, odds)
    desk.setNight(TICKER, { nightTs: OPEN - 60_000, model: odds })
    await desk.arm(findVersion(version)!.rule)
    const pass = async (seconds: number, isQuoted: boolean) => {
      for (let passed = 0; passed < seconds; passed += 1) {
        if (isQuoted) desk.quote(TICKER, ask - 1, ask)
        await desk.run(1_000)
      }
    }
    await pass(20, true)
    return { desk, lines, pass }
  }

  it.each([
    // By the old price: worth no more than it costs, with too small an edge, outside of the rule's range, and with no edge again.
    ["learned-odds@12", 81, 0.81],
    ["learned-odds@12", 81, 0.83],
    ["learned-odds@12", 61, 0.7],
    ["above-98@2", 91, 0.9],
  ])(
    "does not take the no of %s to %i cents at odds of %d for an answer when that price is too old",
    async (version, ask, odds) => {
      const { desk, lines, pass } = await silent(version, ask, odds)
      await pass(8 * 60, false)
      expect(desk.sends).toEqual([])
      const status = await desk.status()
      expect(status?.counts?.run).toEqual({ old_price: 8 })
      expect(status?.turns?.at(-1)).toMatchObject({ why: "missed", sides: [] })
      expect(lines.at(-1)).toBe(
        "7 min left. Turn missed. The price was too old."
      )
    }
  )

  it("takes the rule's no for an answer again at the first turn with a new price", async () => {
    const { desk, pass } = await silent("learned-odds@12", 81, 0.81)
    await pass(60, false)
    await pass(60, true)
    expect((await desk.status())?.counts?.run).toEqual({
      old_price: 1,
      fair: 1,
    })
  })

  it("counts no look as lost once the rule has bought as often as it may", async () => {
    const { desk, pass, run } = counted()
    await desk.arm({ ...TURNS, maxEntries: 1 })
    await pass(60)
    expect(await run()).toMatchObject({ bought: 1 })
    // Three turns by a price that is too old.
    await pass(180, false)
    expect(await run()).toMatchObject({ bought: 1, most_buys: 3 })
    expect(await run()).not.toHaveProperty("old_price")
  })

  it("counts an order that a limit refused as no buy", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(TURNS, { limits: { ...LIMITS, maxMarketLoss: 1_200_000 } })
    await pass(220)
    expect(await run()).toMatchObject({ bought: 2, ordered: 2, limit: 2 })
  })

  it("goes on counting in the next process", async () => {
    const { desk, trader, pass, run } = counted()
    await desk.arm(TURNS)
    await pass(60)
    trader.leave()
    await desk.run(2_000)
    desk.trader("b")
    desk.list(market())
    await pass(60)
    expect(await run()).toMatchObject({ bought: 2, filled: 2, markets: 1 })
  })

  it("starts a new count with a new run, and counts the turns in between as off", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(TURNS)
    await pass(60)
    await desk.control({ enabled: false })
    await pass(60)
    expect(await run()).toMatchObject({ bought: 1, off: 1 })
    await desk.arm(TURNS)
    await pass(60)
    expect(await run()).toMatchObject({ bought: 1 })
    expect(await run()).not.toHaveProperty("off")
    expect((await desk.status())?.counts?.day).toMatchObject({
      bought: 2,
      off: 1,
    })
  })
})

describe("a turn that something is in the way of", () => {
  it("is not used up by a price that is too old, and buys at the next fresh one", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(TURNS)
    await pass(23)
    // The last price is 7 seconds old when the turn comes. The next one comes 2 seconds into it.
    await pass(9, false)
    expect(desk.sends).toHaveLength(0)
    await pass(3)
    expect(desk.sends).toHaveLength(1)
    expect(await run()).toMatchObject({ bought: 1, filled: 1 })
    expect(await run()).not.toHaveProperty("old_price")
  })

  it("says that the price was too old when no fresh one came", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(TURNS)
    await pass(23)
    await pass(20, false)
    expect(desk.sends).toHaveLength(0)
    expect(await run()).toEqual({ old_price: 1 })
  })

  it("buys no other side at a price that is too old, though that only sets off what it holds", async () => {
    const { desk, pass, run } = counted()
    const other = market({ ticker: "TEST-2" })
    desk.list(market(), other)
    await desk.arm(BY_EDGE)
    desk.setOdds(TICKER, 0.7)
    await pass(40)
    expect(desk.sends).toHaveLength(1)
    desk.setOdds(TICKER, 0.2)
    // The exchange goes on about the other market, so this price alone grows old.
    for (let passed = 0; passed < 60; passed += 1) {
      desk.quote(other.ticker, 48, 50)
      await desk.run(1_000)
    }
    expect(desk.sends).toHaveLength(1)
    expect(await run()).toMatchObject({ bought: 1, filled: 1, old_price: 1 })
    expect((await desk.signals()).at(-1)?.line).toMatchObject({
      side: "no",
      order: null,
      refused: "The last price is 55.0 seconds old. The limit is 5.",
    })
    // At a fresh price it does.
    await pass(60)
    expect(desk.sends).toHaveLength(2)
    expect((await desk.status())?.positions).toEqual([])
  })
})

describe("a turn and the reading of the index that ends its minute", () => {
  const WAITS = ruleWith({
    ...BY_EDGE,
    entry: {
      kind: "edge",
      odds: "blended",
      minEdge: 1,
      waitsForMinute: true,
    },
  })

  /** A paper bot that has looked at the exact start of its first turn, by odds that lack the minute that ends there. */
  async function atTurn(rule: Rule, odds: number) {
    const { desk, run } = counted()
    /** When something was written into the store. */
    const writes: number[] = []
    for (const name of ["write", "compareAndSwap"] as const) {
      const write = desk.store[name].bind(desk.store) as (
        ...of: unknown[]
      ) => Promise<never>
      desk.store[name] = (...of: unknown[]) => {
        writes.push(desk.now)
        return write(...of)
      }
    }
    desk.setLate({ minuteTs: OPEN })
    desk.setOdds(TICKER, odds)
    await desk.arm(rule)
    for (let passed = 0; passed < 30; passed++) {
      desk.quote(TICKER, 48, 50)
      await desk.run(1_000)
    }
    expect(desk.now).toBe(OPEN + 60_000)
    return { desk, run, writes }
  }

  it("waits for it when the rule asks for that, and decides by the odds that have the minute", async () => {
    const { desk, run } = await atTurn(WAITS, 0.49)
    desk.setOdds(TICKER, 0.6)
    desk.setLate({ minuteTs: OPEN + 60_000 })
    await desk.run(500)
    expect(desk.sends).toHaveLength(1)
    await desk.run(500)
    expect(await run()).toMatchObject({ bought: 1, filled: 1 })
    expect(await run()).not.toHaveProperty("fair")
  })

  it("decides without it after a second, and writes nothing while it waits", async () => {
    const { desk, writes } = await atTurn(WAITS, 0.6)
    await desk.run(500)
    expect(desk.sends).toHaveLength(0)
    expect(Math.max(...writes)).toBeLessThan(OPEN + 60_000)
    await desk.run(500)
    expect(desk.sends).toHaveLength(1)
  })

  it("counts as not seen when the bot hangs while it waits, not as a market without a price", async () => {
    const { desk, run } = await atTurn(WAITS, 0.6)
    // Six seconds without a look. The turn is over by then, and goes by what the look before them noted.
    desk.setBack(-6_000)
    desk.quote(TICKER, 48, 50)
    await desk.run(1_000)
    expect(desk.sends).toHaveLength(0)
    expect(await run()).toEqual({ not_seen: 1 })
  })

  it("does not wait when the rule does not ask for it", async () => {
    expect((await atTurn(BY_EDGE, 0.6)).desk.sends).toHaveLength(1)
  })
})

describe("an order that does not go out", () => {
  it("does not make the rule pause, and is none of its buys", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(
      { ...TURNS, cooldown: 180, maxEntries: 1 },
      { limits: { ...LIMITS, maxMarketLoss: 100_000 } }
    )
    await pass(100)
    expect(await run()).toEqual({ limit: 2 })
    await desk.control({ limits: LIMITS })
    await pass(60)
    expect(await run()).toMatchObject({ limit: 2, bought: 1, filled: 1 })
  })

  it("uses up no buy while the bot may only close what it holds", async () => {
    const { desk, pass, run } = counted()
    await desk.arm({ ...TURNS, maxEntries: 3 })
    await pass(40)
    expect(await run()).toMatchObject({ bought: 1 })
    // The fee of the first contract is more than the day may lose now.
    await desk.control({ limits: { ...LIMITS, maxDailyLoss: 10_000 } })
    await pass(120)
    expect(desk.sends).toHaveLength(1)
    await desk.control({ limits: LIMITS })
    await pass(300)
    expect(desk.sends).toHaveLength(3)
  })

  it("is counted as not sent and as lost to the saves when the signal log cannot be written, and the log says so once an hour", async () => {
    const said: string[] = []
    const { desk, pass, run } = counted({
      log: (_level, text, { event }) => {
        if (event === "order_lost_to_saves") said.push(text)
      },
    })
    const swap = desk.store.compareAndSwap.bind(desk.store)
    desk.store.compareAndSwap = (name, body, expected) =>
      name.includes("/signals/")
        ? Promise.reject(new Error("The store did not answer."))
        : swap(name, body, expected)
    await desk.arm(TURNS)
    await pass(60)
    expect(desk.sends).toEqual([])
    expect(await run()).toMatchObject({
      ...{ ordered: 1, not_sent: 1, lost_to_saves: 1 },
    })
    expect(await run()).not.toHaveProperty("unfilled")
    await pass(60)
    expect(await run()).toMatchObject({ not_sent: 2, lost_to_saves: 2 })
    expect(said).toHaveLength(1)
  })
})

describe("an order that comes too late", () => {
  /** A bot whose first look with an order takes `ms` in one place, until its time is over. */
  async function lateBy(place: "rule" | "books" | "log", ms: number) {
    let passed = 0
    const took = (): void => {
      passed += ms
      desk.gateways[0]?.advance(desk.now + 6_000)
    }
    const nothing = (): void => undefined
    const { desk, pass, run } = counted({
      orderClock: new OrderTimes(() => desk.now + passed, nothing),
      meter: {
        ...{ begins: nothing, skipped: nothing, capped: nothing },
        ...{ left: nothing, report: () => null },
        decided: (orders) => {
          if (place === "rule" && orders.length > 0) took()
        },
      },
    })
    await desk.arm(TURNS)
    await pass(20)
    const swap = desk.store.compareAndSwap.bind(desk.store)
    let ordered = 0
    desk.store.compareAndSwap = async (name, body, expected) => {
      const etag = await swap(name, body, expected)
      if (name.endsWith("/state.json") && String(body).includes('"pending"'))
        ordered += 1
      if (place === "books" && ordered === 1) {
        ordered += 1
        took()
      }
      if (place === "log" && name.includes("/signals/")) took()
      return etag
    }
    await pass(30)
    expect(await run()).toMatchObject({ ordered: 1, too_late: 1 })
    expect(await run()).not.toHaveProperty("filled")
    return {
      lost: (await run())?.lost_to_saves ?? 0,
      waited: (await desk.status())?.speed?.day.waited,
    }
  }

  // An order lives three to four seconds from the decision, here at the full minute.
  it.each([
    ["books", 2_500, 1],
    ["log", 2_500, 1],
    ["books", 200, 0],
    ["log", 200, 0],
  ] as const)(
    "after a save of the %s that took %i ms counts as lost to the saves %i times",
    async (place, ms, lost) => {
      expect(await lateBy(place, ms)).toEqual({
        lost,
        waited: { count: 1, middleMs: ms, slowMs: ms },
      })
    }
  )

  it("because the rule took long to decide is not the fault of the saves", async () => {
    expect(await lateBy("rule", 6_000)).toEqual({
      lost: 0,
      waited: { count: 1, middleMs: 0, slowMs: 0 },
    })
  })
})

describe("a purchase whose books cannot be saved", () => {
  /** A bot whose books are refused while `isAway`. */
  async function refusing(rule: Rule) {
    const said: string[] = []
    const { desk, pass, run } = counted({
      log: (_level, text, { event }) => {
        if (event === "order_lost_to_saves") said.push(text)
      },
    })
    const store = { isAway: false }
    const swap = desk.store.compareAndSwap.bind(desk.store)
    desk.store.compareAndSwap = (name, body, expected) =>
      store.isAway && name.endsWith("/state.json")
        ? Promise.reject(new Error("timeout"))
        : swap(name, body, expected)
    await desk.arm(rule)
    await pass(20)
    return { desk, pass, run, store, swap, said }
  }

  it("is counted as lost to the saves once they work again, for each turn", async () => {
    const { desk, pass, run, store, said } = await refusing(TURNS)
    store.isAway = true
    await pass(120)
    expect(desk.sends).toEqual([])
    expect((await desk.status())?.problem).toContain("timeout")
    store.isAway = false
    await pass(5)
    const lost = { bought: 2, ordered: 2, not_sent: 2, lost_to_saves: 2 }
    expect(await run()).toEqual(lost)
    expect(said).toHaveLength(1)
    // The next turn buys, and nothing is counted again.
    await pass(60)
    expect(await run()).toEqual({
      ...{ ...lost, bought: 3, ordered: 3, filled: 1, markets: 1 },
    })
  })

  it("is counted once when the save that would count it fails too", async () => {
    const { pass, run, store } = await refusing(TURNS)
    store.isAway = true
    await pass(40)
    store.isAway = false
    await pass(1)
    store.isAway = true
    await pass(5)
    store.isAway = false
    await pass(5)
    expect(await run()).toMatchObject({ ordered: 1, lost_to_saves: 1 })
  })

  it("is not lost when the next look still buys in the same turn", async () => {
    const { desk, pass, run, store } = await refusing(TURNS)
    await pass(9)
    store.isAway = true
    await pass(2)
    store.isAway = false
    await pass(20)
    expect(desk.sends).toHaveLength(1)
    expect(await run()).toEqual({
      ...{ bought: 1, ordered: 1, filled: 1, markets: 1 },
    })
  })

  it("is counted for a rule without turns too, once for the order that it tries again and again", async () => {
    const { pass, run, store } = await refusing(
      ruleWith({
        maxEntries: 1,
        filters: { secondsLeft: { min: 800, max: 840 } },
      })
    )
    store.isAway = true
    await pass(70)
    store.isAway = false
    await pass(10)
    expect(await run()).toMatchObject({
      ...{ ordered: 1, not_sent: 1, lost_to_saves: 1 },
    })
    expect(await run()).not.toHaveProperty("filled")
  })

  it("is forgotten by a process that loses the lease, also when it gets it back", async () => {
    const { desk, pass, run, store, swap } = await refusing(TURNS)
    store.isAway = true
    const other = desk.trader("b", {
      store: { ...desk.store, compareAndSwap: swap },
    })
    desk.list(market())
    await pass(120)
    expect((await desk.status())?.shift.holder).toBe("b")
    store.isAway = false
    await pass(5)
    other.leave()
    await pass(20)
    expect((await desk.status())?.shift.holder).toBe("a")
    expect(await run()).toMatchObject({ bought: 2, filled: 2 })
    expect(await run()).not.toHaveProperty("lost_to_saves")
  })
})

describe("a slow store", () => {
  it("does not keep the bot from its turn while the commands are read", async () => {
    const { desk, pass, run } = counted()
    await desk.arm(TURNS)
    await pass(20)
    const read = desk.store.read.bind(desk.store)
    desk.store.read = (name) =>
      name.endsWith("/control.json") ? new Promise(() => {}) : read(name)
    await pass(20)
    expect(await run()).toMatchObject({ bought: 1, filled: 1 })
  })

  it("does not keep the bot from its turn while the status is written", async () => {
    const { desk, trader, pass } = counted()
    await desk.arm(TURNS)
    await pass(20)
    const put = desk.store.write.bind(desk.store)
    desk.store.write = (name, body) =>
      name.endsWith("/status.json") ? new Promise(() => {}) : put(name, body)
    await pass(80)
    expect(trader.state?.counts?.run?.tally).toMatchObject({
      bought: 2,
      filled: 2,
    })
    expect(desk.sends).toHaveLength(2)
  })
})
