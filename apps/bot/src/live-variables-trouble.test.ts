/** Every kind of trouble gives no odds and a reason, and nothing here throws. Made-up markets only. */
import { createHash } from "node:crypto"

import { canonicalModelText } from "@ktrader/core/models/model"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { DAY_MS } from "@ktrader/core/variables/past"
import { createSeconds } from "@ktrader/core/variables/seconds"
import {
  inOrder,
  madeUpMarket,
  NOON,
  TICKER,
} from "@ktrader/core/variables/testing"
import type { DocumentStore } from "@ktrader/db/blob"
import { describe, expect, it } from "vitest"

import {
  dayBefore,
  emptyTallies,
  input,
  keptStore,
  MIDNIGHT,
  modelWith,
  OTHER,
  rig,
  save,
  SERIES,
  STREAMS_MODEL,
} from "./testing/variables-hour"

const SECOND = 1_000
const ASIDE = "KXASIDE15M-30JAN021215-15"
const PAST = [dayBefore(2), dayBefore(1)]
const ALL_ASSETS = [SERIES, "KXASIDE15M", "TESTI", "TESTJ"]

/** A market and its index, and a second market that opens after 90 s. */
const events = (from = NOON, ticker = TICKER): MarketEvent[] =>
  inOrder([
    ...madeUpMarket({ seed: 3, from, seconds: 900, ticker }),
    ...madeUpMarket({
      seed: 4,
      from: from + 90 * SECOND,
      seconds: 600,
      ticker: OTHER,
      index: null,
    }),
  ])

/** Made-up time runs through the events, with the timer of `LiveVariables` on it. */
function feeder(
  one: ReturnType<typeof rig>,
  all: readonly MarketEvent[] = events()
) {
  let next = 0
  return (until: number): void => {
    for (; next < all.length; next++) {
      const event = all[next]
      if (!event || event.seenTs > until) break
      one.clock.runUntil(event.seenTs)
      one.variables.hear(event)
    }
    one.clock.runUntil(until)
  }
}

async function wanting(
  {
    store,
    start = NOON,
    create,
  }: {
    store?: DocumentStore
    start?: number
    create?: typeof createSeconds
  } = {},
  model = STREAMS_MODEL
) {
  const kept = store ?? (await keptStore(emptyTallies(PAST)))
  const hash = await save(kept, model)
  const one = rig(kept, start - SECOND, create)
  one.variables.want(hash, SERIES, "TESTI")
  await one.settle(1)
  const at = (ticker = TICKER) =>
    one.variables.oddsOf(hash, ticker, one.clock.now(), 0.5)
  return { ...one, hash, store: kept, at }
}

const missingColumn = (answer: { missing: unknown }): string | null =>
  (answer.missing as { column?: string } | null)?.column ?? null

/** A whole book that the runner cannot read: it throws. */
const broken = (ticker: string, seenTs: number): MarketEvent =>
  ({ type: "book", ticker, ts: seenTs, seenTs }) as unknown as MarketEvent

describe("started late", () => {
  it("has no number of a market whose whole book it missed, and numbers of the next one", async () => {
    const store = await keptStore(emptyTallies(PAST))
    const hash = await save(store, STREAMS_MODEL)
    const one = rig(store, NOON - SECOND)
    const feed = feeder(one)
    feed(NOON + 60 * SECOND)
    one.variables.want(hash, SERIES, "TESTI")
    await one.settle(1)
    feed(NOON + 200 * SECOND)
    const late = one.variables.oddsOf(hash, TICKER, one.clock.now(), 0.5)
    expect([late.odds, missingColumn(late)]).toEqual([null, "spread_v1"])
    expect(late.problem).toBe("No number for spread_v1 (market).")
    expect(late.reading?.inputs[0]).toBeNull()
    const next = one.variables.oddsOf(hash, OTHER, one.clock.now(), 0.5)
    expect(next.odds).toBeGreaterThan(0)
    expect(next.reading?.inputs).toHaveLength(3)
    expect(next.reading).toMatchObject({ model: hash, base: 0.5 })
  })
})

describe("a gap in a stream", () => {
  it.each([
    ["book", "spread_v1"],
    ["trades", "buy_orders_per_s_60s_v1"],
  ] as const)("gives no odds after one of the %s", async (stream, column) => {
    const one = await wanting()
    const feed = feeder(one)
    feed(NOON + 100 * SECOND)
    expect(one.at().odds).toBeGreaterThan(0)
    const seenTs = one.clock.now()
    // Of all markets, or of these alone: both reach the runner.
    one.variables.hear({ type: "gap", stream, tickers: null, seenTs })
    one.clock.runUntil(seenTs + 2 * SECOND)
    expect([one.at().odds, missingColumn(one.at())]).toEqual([null, column])
  })
})

describe("a day of tallies missing", () => {
  it("gives no odds and names the day, and makes the runner once it is there", async () => {
    const store = await keptStore(emptyTallies([dayBefore(2)]))
    const one = await wanting({ store })
    const feed = feeder(one)
    feed(NOON + 100 * SECOND)
    expect(one.at()).toMatchObject({
      odds: null,
      problem: `The tallies of ${SERIES} are not there for 2030-01-01.`,
    })
    expect(one.runners).toHaveLength(0)
    await keptStore(emptyTallies([dayBefore(1)]), { store })
    feed(NOON + 130 * SECOND)
    await one.settle()
    expect(one.runners).toHaveLength(1)
    // Both markets had opened before it: they are as for a bot that started late.
    expect(missingColumn(one.at(OTHER))).toBe("spread_v1")
    const later = "KXTEST15M-30JAN021245-45"
    feeder(
      one,
      madeUpMarket({
        seed: 5,
        from: one.clock.now() + SECOND,
        seconds: 100,
        ticker: later,
      })
    )(one.clock.now() + 90 * SECOND)
    expect(one.at(later).odds).toBeGreaterThan(0)
  })

  /** A few minutes after midnight, before yesterday's tallies are needed. */
  const EARLY = MIDNIGHT + DAY_MS + 5 * 60 * SECOND
  const BOUNDARY = MIDNIGHT + DAY_MS + 10 * 60 * SECOND
  /** It closes at one in the night (UTC), after the boundary. */
  const NIGHT = "KXTEST15M-30JAN022000-00"

  it("reads the next day's before they are needed, so the runner goes on", async () => {
    const store = await keptStore(emptyTallies([...PAST, dayBefore(0)]))
    const one = await wanting({ store, start: EARLY })
    feeder(one, events(EARLY, NIGHT))(BOUNDARY + 100 * SECOND)
    expect(one.at(NIGHT)).toMatchObject({ problem: null })
    expect(one.runners).toHaveLength(1)
  })

  it("gives none from the day on that lacks one, and makes the runner anew when it comes", async () => {
    const one = await wanting({ start: EARLY })
    const feed = feeder(one, events(EARLY, NIGHT))
    feed(BOUNDARY - 5 * SECOND)
    expect(one.at(NIGHT).odds).toBeGreaterThan(0)
    feed(BOUNDARY + 5 * SECOND)
    expect(one.at(NIGHT)).toMatchObject({
      odds: null,
      problem: `The tallies of ${SERIES} are not there for 2030-01-02.`,
    })
    await keptStore(emptyTallies([dayBefore(0)]), { store: one.store })
    feed(BOUNDARY + 70 * SECOND)
    await one.settle()
    expect(one.runners).toHaveLength(2)
  })

  it("says what is in the way when no tallies are made at all", async () => {
    const store = await keptStore(emptyTallies(PAST), { assets: ["TESTI"] })
    const one = await wanting({ store })
    expect(one.at().problem).toBe(
      `No tallies are made for ${SERIES}: variables/settings.json does not name it.`
    )
  })
})

describe("the runner fails", () => {
  it("does not throw, says it once an hour and starts anew with the next market", async () => {
    const one = await wanting()
    const feed = feeder(one)
    feed(NOON + 80 * SECOND)
    one.variables.hear(broken(TICKER, one.clock.now()))
    expect(one.lines).toHaveLength(1)
    expect(one.lines[0]).toMatch(/^The variables: /)
    expect(one.at().problem).toMatch(/start again with the next market/)
    // The market of before starts nothing.
    one.variables.hear(broken(TICKER, one.clock.now()))
    expect(one.runners).toHaveLength(1)
    feed(NOON + 200 * SECOND)
    expect(one.runners).toHaveLength(2)
    expect(one.at(OTHER).odds).toBeGreaterThan(0)
    one.variables.hear(broken(ASIDE.replace("ASIDE", "TEST"), one.clock.now()))
    expect(one.lines).toHaveLength(1)
    one.clock.runUntil(NOON + 3_700 * SECOND)
    one.variables.hear(broken(`${SERIES}-30JAN021315-15`, one.clock.now()))
    expect(one.lines).toHaveLength(2)
  })

  it("does the same when it throws by the timer", async () => {
    const one = await wanting({
      create: (of) => {
        const made = createSeconds(of)
        let calls = 0
        return {
          ...made,
          advance: (now) => {
            if (++calls > 5) throw new Error("no more")
            return made.advance(now)
          },
        }
      },
    })
    expect(() => one.clock.runUntil(NOON + 10 * SECOND)).not.toThrow()
    expect(one.lines).toEqual(["The variables: no more."])
    expect(one.at().odds).toBeNull()
  })
})

describe("a look", () => {
  it("reads no second that had not ended by its own time", async () => {
    const one = await wanting()
    feeder(one)(NOON + 100 * SECOND + 1)
    const look = one.clock.now() - 1_500
    const answer = one.variables.oddsOf(one.hash, TICKER, look, 0.5)
    expect([answer.odds, answer.reading?.second]).toEqual([null, null])
  })

  it("does not throw when the runner cannot be asked", async () => {
    const one = await wanting({
      create: (of) => ({
        ...createSeconds(of),
        latest: () => {
          throw new Error("no rows")
        },
      }),
    })
    feeder(one)(NOON + 10 * SECOND)
    expect(one.at()).toMatchObject({ odds: null, problem: "no rows." })
    expect(one.lines).toEqual(["The variables: no rows."])
  })
})

describe("the clock is set back", () => {
  it("goes on over two seconds and starts anew over more", async () => {
    const one = await wanting()
    const feed = feeder(one)
    feed(NOON + 100 * SECOND)
    const ts = one.clock.now()
    one.variables.advance(ts - 2 * SECOND)
    expect(one.lines).toEqual([])
    one.variables.advance(ts - 3 * SECOND)
    expect(one.lines).toEqual(["The variables: The clock was set back."])
    expect(one.at().odds).toBeNull()
  })

  it("is seen by an event too", async () => {
    const one = await wanting()
    feeder(one)(NOON + 100 * SECOND)
    const seenTs = one.clock.now() - 3 * SECOND
    one.variables.hear({ type: "complete", tickers: [TICKER], seenTs })
    expect(one.lines).toEqual(["The variables: The clock was set back."])
  })
})

describe("a model that cannot be scored", () => {
  const HASH = "a".repeat(64)
  const nameOf = (hash: string) => `variables/models/${hash}.json`

  async function problemOf(
    hash: string,
    store: DocumentStore
  ): Promise<string | null> {
    const one = rig(store, NOON)
    one.variables.want(hash, SERIES, "TESTI")
    await one.settle(1)
    expect(one.runners).toHaveLength(0)
    return one.variables.oddsOf(hash, TICKER, one.clock.now(), 0.5).problem
  }

  it("is missing", async () => {
    expect(await problemOf(HASH, await keptStore([]))).toBe(
      `There is no model saved with the hash ${HASH}.`
    )
  })

  it("is damaged", async () => {
    const store = await keptStore([])
    await store.write(nameOf(HASH), "{}")
    expect(await problemOf(HASH, store)).toMatch(/is damaged/)
  })

  it("names a registry that this code does not make", async () => {
    const store = await keptStore([])
    const other = {
      ...STREAMS_MODEL,
      registry: { ...STREAMS_MODEL.registry, id: "of other code" },
    }
    const text = canonicalModelText(other)
    const hash = createHash("sha256").update(text).digest("hex")
    await store.write(nameOf(hash), text)
    expect(await problemOf(hash, store)).toMatch(
      /can no longer read it: registry\.id/
    )
  })

  it("was fitted on another series", async () => {
    const store = await keptStore([])
    const hash = await save(store, { ...STREAMS_MODEL, asset: "KXASIDE15M" })
    expect(await problemOf(hash, store)).toBe(
      "The model was fitted on KXASIDE15M, not on KXTEST15M."
    )
  })

  /** A store whose first reads of these names fail. */
  function failing(store: DocumentStore, part: string): DocumentStore {
    let left = 1
    return {
      ...store,
      read: (name) =>
        name.includes(part) && left-- > 0
          ? Promise.reject(new Error("The store is away"))
          : store.read(name),
    }
  }

  it.each([
    ["variables/models/", /^The model \w+ cannot be read from the store/],
    ["variables/settings", /^The tallies of KXTEST15M cannot be read/],
  ])(
    "is read again after a while when the store fails at %s",
    async (part, said) => {
      const store = await keptStore(emptyTallies(PAST))
      const one = await wanting({ store: failing(store, part) })
      const feed = feeder(one)
      feed(NOON + 30 * SECOND)
      await one.variables.settled()
      expect(one.at().problem).toMatch(said)
      expect(one.lines).toHaveLength(1)
      for (let ts = 40; ts <= 200; ts += 10) {
        feed(NOON + ts * SECOND)
        await one.variables.settled()
      }
      expect(one.runners).toHaveLength(1)
      expect(one.at(OTHER).odds).toBeGreaterThan(0)
    }
  )

  it("tells which of our own odds it reads", async () => {
    const one = await wanting()
    expect(one.variables.pricingOf(one.hash)).toBe("nightly")
    expect(one.variables.pricingOf(HASH)).toBeNull()
  })
})

describe("what reaches the runner", () => {
  /** A runner with two series, the second on an index of its own. */
  async function two(model = STREAMS_MODEL) {
    const store = await keptStore(emptyTallies(PAST, ALL_ASSETS), {
      assets: ALL_ASSETS,
    })
    const other = await save(store, { ...model, asset: "KXASIDE15M" })
    const one = await wanting({ store })
    one.variables.want(other, "KXASIDE15M", "TESTJ")
    await one.settle(1)
    const aside = () => one.variables.oddsOf(other, ASIDE, one.clock.now(), 0.5)
    return { ...one, other, aside }
  }

  it("is only what is of a wanted series or index", async () => {
    const one = await two()
    const seenTs = one.clock.now()
    one.variables.hear({
      type: "gap",
      stream: "book",
      tickers: ["KXNOISE15M-1", TICKER],
      seenTs,
    })
    one.variables.hear({ type: "complete", tickers: ["KXNOISE15M-1"], seenTs })
    one.variables.hear({ type: "end", ticker: "KXNOISE15M-1", seenTs })
    one.variables.hear({
      type: "index",
      index: "NOISE",
      ts: seenTs,
      value: 1,
      seenTs,
    })
    expect(one.heard).toEqual([
      { type: "gap", stream: "book", tickers: [TICKER], seenTs },
    ])
  })

  it("forgets a series that is dropped, so that none of it goes on stale", async () => {
    const one = await two()
    const feed = feeder(one)
    feed(NOON + 100 * SECOND)
    expect(one.at().odds).toBeGreaterThan(0)
    one.variables.drop(one.hash, SERIES)
    expect(one.heard.filter(({ type }) => type === "end")).toEqual([
      { type: "end", ticker: TICKER, seenTs: 0 },
      { type: "end", ticker: OTHER, seenTs: 0 },
      // TESTI stays: this registry reads it beside every other index.
    ])
    feed(NOON + 130 * SECOND)
    one.variables.want(one.hash, SERIES, "TESTI")
    await one.settle(1)
    expect(one.runners).toHaveLength(1)
    // A change of the book that went by must not leave the old book standing.
    feed(NOON + 200 * SECOND)
    expect([one.at().odds, missingColumn(one.at())]).toEqual([
      null,
      "spread_v1",
    ])
  })

  it("forgets an index that nobody reads any more", async () => {
    const one = await two()
    one.variables.drop(one.other, "KXASIDE15M")
    expect(one.heard).toEqual([{ type: "end", ticker: "TESTJ", seenTs: 0 }])
  })

  it("has the leading index of the registry too, and starts anew when it is wanted itself", async () => {
    const leading = modelWith([input("move_of_testi_5s_v1", "index")], {
      asset: "KXASIDE15M",
    })
    const store = await keptStore(emptyTallies(PAST, ALL_ASSETS), {
      assets: ALL_ASSETS,
    })
    const hash = await save(store, leading)
    const own = await save(store, STREAMS_MODEL)
    const one = rig(store, NOON - SECOND)
    one.variables.want(hash, "KXASIDE15M", "TESTJ")
    await one.settle(1)
    const index = (id: string): MarketEvent[] =>
      madeUpMarket({ seed: 6, seconds: 60, index: id }).filter(
        ({ type }) => type === "index"
      )
    feeder(
      one,
      inOrder([...index("TESTI"), ...index("TESTJ")])
    )(NOON + 30 * SECOND)
    const answer = one.variables.oddsOf(hash, ASIDE, one.clock.now(), 0.5)
    expect(answer.odds).toBeGreaterThan(0)
    one.variables.want(own, SERIES, "TESTI")
    await one.settle()
    expect(one.runners).toHaveLength(2)
  })
})
