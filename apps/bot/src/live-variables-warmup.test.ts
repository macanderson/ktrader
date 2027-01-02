/** A runner that began late answers only what it heard all of: every number is the table's. Made-up markets only. */
import type { VariableModel } from "@ktrader/core/models/model"
import { createRegistry } from "@ktrader/core/variables/registry"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  NOON,
  TICKER,
} from "@ktrader/core/variables/testing"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import { lookBackOf } from "./live-variables-warmup"
import {
  ALL_ASSETS,
  ASIDE,
  broken,
  emptyTallies,
  events,
  feeder,
  input,
  keptStore,
  modelWith,
  PAST,
  rig,
  save,
  SECOND,
  SERIES,
  STREAMS_MODEL,
  tableHas,
  wanting,
} from "./testing/variables-hour"

const inputsOf = (one: ReturnType<typeof rig>, hash: string, ticker = TICKER) =>
  one.variables.oddsOf(hash, ticker, one.clock.now(), 0.5)

const LONG = modelWith([input("index_swing_30s_v1", "index")])
const SHORT = modelWith([input("index_move_per_s_5s_v1", "index")])

async function lateAt(models: readonly VariableModel[], all = events()) {
  const store = await keptStore(emptyTallies(PAST))
  const hashes = await Promise.all(models.map((model) => save(store, model)))
  const one = rig(store, NOON - SECOND)
  const feed = feeder(one, all)
  feed(NOON + 100 * SECOND)
  for (const hash of hashes) one.variables.want(hash, SERIES, "TESTI")
  await one.settle(1)
  return { ...one, hashes, feed }
}

describe("an index that has not been heard for long enough", () => {
  it("gives no odds to a model over a long span, and odds to one over a short span", async () => {
    const one = await lateAt([LONG, SHORT])
    const [long = "", short = ""] = one.hashes
    one.feed(NOON + 130 * SECOND)
    expect(inputsOf(one, short).odds).toBeGreaterThan(0)
    expect(inputsOf(one, long)).toMatchObject({
      odds: null,
      problem:
        "The index TESTI has not been heard for the 30 s that index_swing_30s_v1 reads.",
    })
    one.feed(NOON + 135 * SECOND)
    const got = inputsOf(one, long)
    expect(got.reading?.inputs[0]).toBe(
      tableHas(
        events(),
        one.clock.now(),
        "index_swing_30s_v1",
        "index",
        "TESTI"
      )
    )
    expect(got.odds).toBeGreaterThan(0)
  })

  it("waits again after a failure", async () => {
    const one = await lateAt([LONG])
    const [long = ""] = one.hashes
    one.feed(NOON + 200 * SECOND)
    expect(inputsOf(one, long).odds).toBeGreaterThan(0)
    one.variables.hear(broken(TICKER, one.clock.now()))
    const next = "KXTEST15M-30JAN021245-45"
    feeder(
      one,
      madeUpMarket({
        seed: 5,
        from: one.clock.now() + SECOND,
        seconds: 100,
        ticker: next,
      })
    )(one.clock.now() + 20 * SECOND)
    expect(inputsOf(one, long, next).problem).toMatch(/has not been heard/)
  })

  /** A market that a runner meets when its average, here of 60 readings, has begun. */
  it("gives no average of which readings went by before it began", async () => {
    const all = createRegistry(ALL_SETTINGS)
    const model = modelWith([input("average_missing_v1")], { of: all })
    const close = closeOf(TICKER) ?? 0
    const start = close - 40 * SECOND
    const facts = madeUpFacts(
      start + SECOND,
      { openTs: NOON, closeTs: close, index: "TESTI" },
      TICKER
    )
    const stream = inOrder([
      ...madeUpMarket({ seed: 3, from: start, seconds: 30 }),
      facts,
    ])
    const store = await keptStore(emptyTallies(PAST, ALL_ASSETS, all), {
      of: all,
    })
    const one = await wanting({ store, start }, model)
    feeder(one, stream)(start + 20 * SECOND)
    expect(one.at()).toMatchObject({
      odds: null,
      problem:
        "The index TESTI was not heard from the start of the average that average_missing_v1 reads.",
    })
  })

  it("knows how far back every variable of a registry reads the index", () => {
    const made = createRegistry(ALL_SETTINGS)
    const unknown = made.variables.filter(
      (one) =>
        one.inputs.index !== undefined &&
        !lookBackOf(one, made.settings).isKnown
    )
    expect(unknown.map(({ name }) => name)).toEqual([])
    expect(
      lookBackOf({ name: "index_move_per_s_change_60s" }, made.settings)
    ).toMatchObject({ seconds: 120 })
    expect(lookBackOf({ name: "something_new" }, made.settings)).toMatchObject({
      seconds: 120,
      isKnown: false,
    })
  })
})

describe("a series that is let in after the runner began", () => {
  it("counts no trades of the time before", async () => {
    const store = await keptStore(emptyTallies(PAST, ALL_ASSETS), {
      assets: ALL_ASSETS,
    })
    const model = modelWith([input("buy_orders_per_s_60s_v1")], {
      asset: "KXASIDE15M",
    })
    const first = await save(store, STREAMS_MODEL)
    const other = await save(store, model)
    const all = inOrder([
      // All trades of the connection are complete from here.
      { type: "complete", tickers: null, seenTs: NOON },
      ...madeUpMarket({ seed: 3, seconds: 600 }),
      ...madeUpMarket({ seed: 4, seconds: 600, ticker: ASIDE, index: null }),
    ])
    const one = rig(store, NOON - SECOND)
    one.variables.want(first, SERIES, "TESTI")
    await one.settle(1)
    const feed = feeder(one, all)
    feed(NOON + 100 * SECOND)
    one.variables.want(other, "KXASIDE15M", "TESTI")
    await one.settle(1)
    feed(NOON + 130 * SECOND)
    expect(inputsOf(one, other, ASIDE).reading?.inputs[0]).toBeNull()
    // A minute after it was let in, all that the span reads went in.
    feed(NOON + 200 * SECOND)
    const got = inputsOf(one, other, ASIDE).reading?.inputs[0]
    expect(got).toBe(
      tableHas(all, one.clock.now(), "buy_orders_per_s_60s_v1", "market", ASIDE)
    )
    expect(got).toBeGreaterThan(0)
  })
})
