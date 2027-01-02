/**
 * What a run over half a day, a late start or a fault must not change: every number that is not
 * null is the table's, and one asset's or one market's trouble stays its own. Made-up markets only.
 */
import { canonicalModelText, modelHash } from "@ktrader/core/models/model"
import type { VariableModel } from "@ktrader/core/models/model"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { countValue, DAY_MS } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpMarket,
  madeUpMinutes,
  MORE_SETTINGS,
  NOON,
  TICKER,
} from "@ktrader/core/variables/testing"
import { describe, expect, it } from "vitest"

import {
  ALL_ASSETS,
  broken,
  dayBefore,
  emptyTallies,
  events,
  feeder,
  input,
  keptStore,
  MIDNIGHT,
  modelWith,
  OTHER,
  PAST,
  rig,
  save,
  SECOND,
  SERIES,
  STREAMS_MODEL,
  wanting,
  tableHas,
} from "./testing/variables-hour"

const EARLY = MIDNIGHT + DAY_MS + 5 * 60 * SECOND
const BOUNDARY = MIDNIGHT + DAY_MS + 10 * 60 * SECOND
/** They close at one in the night (UTC), after the boundary. */
const NIGHT = "KXTEST15M-30JAN022000-00"
const ASIDE_NIGHT = "KXASIDE15M-30JAN022000-00"

type Rig = ReturnType<typeof rig>

const inputsOf = (one: Rig, hash: string, ticker = TICKER) =>
  one.variables.oddsOf(hash, ticker, one.clock.now(), 0.5)

describe("a day that lacks one asset's tallies", () => {
  it("leaves the others alone, and what comes back takes nothing with it", async () => {
    /** With a usual spread of its own for the first hour of each day. */
    const spreads = (
      days: readonly number[],
      assets: readonly string[],
      usual: number
    ) => {
      const tallies = emptyTallies(days, assets)
      for (const tally of tallies) countValue(tally, 0, "spread_v1", usual)
      return tallies
    }
    const store = await keptStore(spreads(PAST, ALL_ASSETS, 100), {
      assets: ALL_ASSETS,
    })
    await keptStore(spreads([dayBefore(0)], [SERIES, "TESTI", "TESTJ"], 100), {
      store,
      assets: ALL_ASSETS,
    })
    const all = inOrder([
      ...events(EARLY, NIGHT),
      ...madeUpMarket({
        seed: 8,
        from: EARLY,
        seconds: 900,
        ticker: ASIDE_NIGHT,
        index: "TESTJ",
      }),
    ])
    const hash = await save(store, STREAMS_MODEL)
    const other = await save(
      store,
      modelWith([input("spread_v1"), input("spread_v1", "market", "value")], {
        asset: "KXASIDE15M",
      })
    )
    const one = rig(store, EARLY - SECOND)
    one.variables.want(hash, SERIES, "TESTI")
    one.variables.want(other, "KXASIDE15M", "TESTJ")
    await one.settle(1)
    const feed = feeder(one, all)
    feed(BOUNDARY + 90 * SECOND)
    await one.settle(1)
    expect(inputsOf(one, hash, NIGHT).odds).toBeGreaterThan(0)
    expect(inputsOf(one, other, ASIDE_NIGHT).problem).toBe(
      "The tallies of KXASIDE15M are not there for 2030-01-02."
    )
    await keptStore(spreads([dayBefore(0)], ["KXASIDE15M"], 400), {
      store,
      assets: ALL_ASSETS,
    })
    feed(BOUNDARY + 160 * SECOND)
    await one.variables.settled()
    feed(BOUNDARY + 170 * SECOND)
    expect(one.runners).toHaveLength(1)
    expect(inputsOf(one, hash, NIGHT).odds).toBeGreaterThan(0)
    const later = "KXASIDE15M-30JAN022015-15"
    feeder(
      one,
      madeUpMarket({
        seed: 9,
        from: one.clock.now() + SECOND,
        seconds: 100,
        ticker: later,
        index: "TESTJ",
      })
    )(one.clock.now() + 90 * SECOND)
    const [raw, value] = inputsOf(one, other, later).reading?.inputs ?? []
    // All three days of its past: 100, 100 and the one that came late.
    expect(value).toBeCloseTo((raw ?? 0) / 200, 12)
    expect(value).toBeGreaterThan(0)
  })
})

describe("a market that the runner cannot read", () => {
  it("does not start it anew, and starves no other", async () => {
    const one = await wanting()
    const feed = feeder(one)
    feed(NOON + 30 * SECOND)
    const complete = (ticker: string): MarketEvent => ({
      type: "complete",
      tickers: [ticker],
      seenTs: one.clock.now(),
    })
    const quiet = "KXTEST15M-30JAN021330-30"
    one.variables.hear(complete(quiet))
    const [first, second] = [
      "KXTEST15M-30JAN021300-00",
      "KXTEST15M-30JAN021315-15",
    ]
    for (const ticker of [first, first, first])
      one.variables.hear(broken(ticker, one.clock.now()))
    expect(one.runners).toHaveLength(1)
    // Another one starts a new runner, and that fails too.
    for (const ticker of [second, first, second, first])
      one.variables.hear(broken(ticker, one.clock.now()))
    one.variables.hear(complete(quiet))
    expect(one.runners).toHaveLength(2)
    const next = "KXTEST15M-30JAN021245-45"
    const later = madeUpMarket({
      seed: 5,
      from: one.clock.now() + SECOND,
      seconds: 200,
      ticker: next,
    })
    const more = feeder(one, later)
    more(one.clock.now() + 60 * SECOND)
    one.variables.hear(broken(first, one.clock.now()))
    one.variables.hear(broken(second, one.clock.now()))
    more(one.clock.now() + 30 * SECOND)
    expect(one.runners).toHaveLength(3)
    expect(inputsOf(one, one.hash, next).odds).toBeGreaterThan(0)
  })
})

describe("a model that is not there at first", () => {
  it.each(["missing", "damaged"])(
    "is read again when it was %s",
    async (what) => {
      const store = await keptStore(emptyTallies(PAST))
      const hash = modelHash(STREAMS_MODEL)
      if (what === "damaged")
        await store.write(`variables/models/${hash}.json`, "{}")
      const one = rig(store, NOON - SECOND)
      one.variables.want(hash, SERIES, "TESTI")
      await one.settle(1)
      expect(inputsOf(one, hash).problem).toMatch(new RegExp(hash))
      if (what === "damaged")
        await store.write(
          `variables/models/${hash}.json`,
          canonicalModelText(STREAMS_MODEL)
        )
      else await save(store, STREAMS_MODEL)
      // The second market opens after the model was read.
      const feed = feeder(one)
      feed(NOON + 70 * SECOND)
      await one.variables.settled()
      feed(NOON + 80 * SECOND)
      await one.variables.settled()
      feed(NOON + 200 * SECOND)
      expect(inputsOf(one, hash, OTHER).odds).toBeGreaterThan(0)
    }
  )
})

describe("a clock that is set back", () => {
  const HOUR = 3_600 * SECOND

  it("does not make a read wait as long", async () => {
    const store = await keptStore(emptyTallies(PAST))
    const hash = modelHash(STREAMS_MODEL)
    const one = rig(store, NOON + HOUR)
    one.variables.want(hash, SERIES, "TESTI")
    await one.settle(1)
    await save(store, STREAMS_MODEL)
    one.variables.advance(NOON)
    await one.variables.settled()
    expect(one.variables.pricingOf(hash)).toBe("nightly")
  })

  it("does not make a read of tallies wait as long", async () => {
    const store = await keptStore(emptyTallies(PAST))
    const hash = await save(store, STREAMS_MODEL)
    let asked = 0
    const one = rig(
      {
        ...store,
        // The first time the settings of the tallies are asked for, the store is away.
        read: (name) =>
          name.startsWith("variables/settings") && asked++ === 0
            ? Promise.reject(new Error("The store is away"))
            : store.read(name),
      },
      NOON + HOUR
    )
    one.variables.want(hash, SERIES, "TESTI")
    await one.variables.settled()
    one.variables.advance(NOON + HOUR)
    await one.variables.settled()
    const before = asked
    one.variables.advance(NOON)
    await one.variables.settled()
    expect(asked).toBeGreaterThan(before)
  })

  /** Two registries, so two runners. */
  const OTHER_SETTINGS = createRegistry({ ...MORE_SETTINGS, pastDays: 2 })

  it("fails every runner once, and they start again", async () => {
    const store = await keptStore(emptyTallies(PAST))
    await keptStore(emptyTallies(PAST, [SERIES, "TESTI"], OTHER_SETTINGS), {
      of: OTHER_SETTINGS,
      store,
    })
    const first = await save(store, STREAMS_MODEL)
    const second = await save(
      store,
      modelWith(STREAMS_MODEL.form.inputs, { of: OTHER_SETTINGS })
    )
    const one = rig(store, NOON - SECOND)
    one.variables.want(first, SERIES, "TESTI")
    one.variables.want(second, SERIES, "TESTI")
    await one.settle(1)
    feeder(one)(NOON + 100 * SECOND)
    expect(one.runners).toHaveLength(2)
    expect(inputsOf(one, second).odds).toBeGreaterThan(0)
    one.clock.runUntil(NOON + 101 * SECOND)
    one.variables.advance(NOON - HOUR)
    for (const hash of [first, second])
      expect(inputsOf(one, hash).problem).toMatch(/The clock was set back/)
    // Events of an hour ago, each after the reads that the one before it asked for.
    const next = "KXTEST15M-30JAN021245-45"
    const back = madeUpMarket({
      seed: 5,
      from: NOON - HOUR + SECOND,
      seconds: 100,
      ticker: next,
    })
    for (const event of back) {
      one.variables.hear(event)
      await one.variables.settled()
    }
    const now = (back.at(-1)?.seenTs ?? 0) + SECOND
    for (const hash of [first, second])
      expect(one.variables.oddsOf(hash, next, now, 0.5).odds).toBeGreaterThan(0)
  })
})

describe("a look", () => {
  it("that is older than what was heard since drops nothing", async () => {
    const one = await wanting()
    feeder(one)(NOON + 100 * SECOND)
    const old = one.variables.oddsOf(one.hash, TICKER, NOON + 50 * SECOND, 0.5)
    expect(old.problem).toBe("The look is older than what was heard since.")
    expect(one.at().odds).toBeGreaterThan(0)
    expect(one.runners).toHaveLength(1)
  })

  it("keeps the base of a column and the second of each row", async () => {
    const all = createRegistry(ALL_SETTINGS)
    const model: VariableModel = {
      ...modelWith([input("index_move_per_s_5s_v1", "index")], { of: all }),
      base: { column: "minute_log_odds_v1" },
    }
    const stream = inOrder([
      ...madeUpMarket({ seed: 3, seconds: 600 }),
      ...madeUpMinutes(9, NOON, undefined, TICKER),
    ])
    const store = await keptStore(emptyTallies(PAST, ALL_ASSETS, all), {
      of: all,
    })
    const one = await wanting({ store }, model)
    feeder(one, stream)(NOON + 200 * SECOND + 500)
    const { reading } = one.at()
    const now = one.clock.now()
    const column = "minute_log_odds_v1"
    expect(reading?.base).toBe(
      tableHas(stream, now, column, "market", TICKER, all)
    )
    expect(reading?.base).not.toBeNull()
    expect(reading).toMatchObject({
      marketSecond: NOON + 200 * SECOND,
      indexSecond: NOON + 200 * SECOND,
    })
  })

  it("has no second of an index that nobody named", async () => {
    const store = await keptStore(emptyTallies(PAST))
    const hash = await save(store, modelWith([input("spread_v1")]))
    const one = rig(store, NOON - SECOND)
    one.variables.want(hash, SERIES, null)
    await one.settle(1)
    feeder(one)(NOON + 100 * SECOND + 500)
    expect(inputsOf(one, hash).reading).toMatchObject({
      marketSecond: NOON + 100 * SECOND,
      indexSecond: null,
    })
  })

  it("refuses a second index for the same model and series, in words", async () => {
    const one = await wanting()
    expect(one.variables.want(one.hash, SERIES, "TESTJ")).toBe(
      `Model ${one.hash} is wanted for ${SERIES} with the index TESTI already: drop that before TESTJ.`
    )
    expect(one.variables.want(one.hash, SERIES, "TESTI")).toBeNull()
    one.variables.drop(one.hash, SERIES)
    one.variables.drop(one.hash, SERIES)
    expect(one.timers.stopped).toBe(1)
  })
})

describe("the past days", () => {
  it("are all there to the end of the day, the oldest too", async () => {
    const days = [7, 6, 5, 4, 3, 2, 1, 0].map(dayBefore)
    const tallies = emptyTallies(days)
    for (const tally of tallies)
      for (let n = 0; n < 60; n++)
        countValue(tally, 0, "spread_v1", 100 * (1 + tally.day - dayBefore(7)))
    const store = await keptStore(tallies, { since: dayBefore(7) * DAY_MS })
    const model = modelWith([input("spread_v1", "market", "value")])
    const plain = modelWith([input("spread_v1")])
    const one = await wanting({ store, start: EARLY }, model)
    const raw = await save(store, plain)
    one.variables.want(raw, SERIES, "TESTI")
    await one.settle(1)
    feeder(one, events(EARLY, NIGHT))(EARLY + 60 * SECOND)
    // The seven days before the day of the look: 100 to 700.
    const usual = 400
    expect(one.at(NIGHT).reading?.inputs[0]).toBe(
      (inputsOf(one, raw, NIGHT).reading?.inputs[0] ?? 0) / usual
    )
    expect(one.at(NIGHT).reading?.inputs[0]).toBeGreaterThan(0)
  })
})
