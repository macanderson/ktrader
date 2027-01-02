/**
 * How far back each column reads is what its entry says: no further, and not a second less. Every column of the registry is
 * tried, also one that is added later. When it fails, mend `readsFrom` of the entry.
 */
import { describe, expect, it } from "vitest"

import { LiveBook } from "../flow/orderbook"
import { createRandom } from "../testing/random"
import type { MarketEvent, MarketFacts, Stream } from "./events"
import { countsAfter, looksBack } from "./look-back"
import type { LookBack } from "./look-back"
import { columnOf, createRegistry } from "./registry"
import { createSeconds } from "./seconds"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  madeUpMinutes,
  neverCloses,
  NOON,
  pastDay,
  TICKER,
  timeOf,
  withLargeSizes,
} from "./testing"
import { trade } from "./testing.by-hand"

const SECOND = 1_000
const DAY = 86_400_000
/** A span of the index that is long enough to be known with a hole in it, and a reach that made-up minutes can fill. */
const registry = createRegistry({
  ...ALL_SETTINGS,
  barReachSeconds: 150,
  indexSpansSeconds: [30, 60, 300, 600],
})
const { variables } = registry
/**
 * The contract is open for three minutes, from half a second before a whole minute: so a bar, a reading and a trade lie
 * within a second of each of its moments.
 */
const OPEN = NOON + 239_500
const CLOSE = OPEN + 180_000
const facts = madeUpFacts(NOON, { openTs: OPEN, closeTs: CLOSE })
if (facts.type !== "facts") throw new Error("These are no facts.")
const FACTS: MarketFacts = facts.facts

const worldOf = (seed: number, from = NOON): MarketEvent[] =>
  inOrder([
    ...madeUpMinutes(7, from),
    ...withLargeSizes(madeUpMarket({ seed, seconds: 430, from })),
  ])
/** It rises, so the first reading of a span is mostly its lowest, and not so fast that the last is always the highest. */
const random = createRandom(4)
const index = Array.from({ length: 731 }, (_, i): MarketEvent => {
  const ts = NOON + (i - 300) * SECOND
  const value = 50_000 + i + 60 * random.uniform()
  return { type: "index", index: "TESTI", ts, value, seenTs: ts + 100 }
})
const ordinary = inOrder([
  facts,
  // No market trades before its open. After it somebody does five times a second.
  ...worldOf(1).filter(
    (one) =>
      one.type !== "index" && (one.type !== "print" || one.print.ts > OPEN)
  ),
  ...index,
  ...Array.from({ length: 950 }, (_, i) =>
    trade(239.6 + i / 5, i % 2 === 0 ? "yes" : "no", 4_700, 100 * (1 + (i % 7)))
  ),
])
const twoAgo = pastDay(registry, worldOf(3, NOON - 2 * DAY))
const tallies = [
  ...twoAgo,
  ...pastDay(registry, worldOf(2, NOON - DAY), twoAgo),
]

/** The last one is a second after a whole minute, when the newest bar is nearly as old as it gets. */
const MOMENTS = [372, 385, 401, 421].map((at) => NOON + at * SECOND)

type Row = Map<string, number | null>
/** The raw numbers of every column at second `t`, or of these, for who heard these events. */
function at(
  events: readonly MarketEvent[],
  t: number,
  only?: readonly string[]
): Row {
  const seconds = createSeconds({
    registry,
    tallies: (asset) => tallies.filter((one) => one.asset === asset),
    closeOf: neverCloses,
    makesTallies: false,
    only,
    startTs: t,
  })
  for (const event of events) if (event.seenTs <= t) seconds.hear(event)
  seconds.advance(t + 1)
  return new Map(
    (["market", "index"] as const).flatMap((kind) => {
      const raw = seconds.latest(kind === "market" ? TICKER : "TESTI")?.raw
      return seconds.columns[kind].map((column, i) => [
        column,
        raw?.[i] ?? null,
      ])
    })
  )
}
const truth = new Map(MOMENTS.map((t) => [t, at(ordinary, t)]))

/** When an event of a stream happened. Null for one of another stream. */
function timeIn(stream: Stream, event: MarketEvent): number | null {
  const time = timeOf(event)
  return time?.[0] === stream ? time[1] : null
}

/** A loud event of the stream, at this moment. */
function loud(stream: Stream, ts: number): MarketEvent[] {
  switch (stream) {
    case "trades":
      // A block trade, and an order of each side that sweeps three prices.
      return (["block", "yes", "no"] as const).flatMap((what) =>
        [9_700, 9_800, 9_900].map((price): MarketEvent => ({
          type: "print",
          print: {
            ...{ id: `loud-${ts}-${what}-${price}`, ticker: TICKER, ts, price },
            taker: what === "block" ? "yes" : what,
            ...{ qty: 7_777_700, block: what === "block" },
          },
          seenTs: ts,
        }))
      )
    case "index":
      return [{ type: "index", index: "TESTI", ts, value: 7, seenTs: ts }]
    case "minutes":
      return madeUpMinutes(1, ts - 60_000, () => ({
        ...{ bid: 100, ask: 9_900, qty: 7_777_700, openInterest: 7_777_700 },
        price: { high: 9_900, low: 100, close: 100 },
      }))
    case "facts":
      return [madeUpFacts(ts, { closeTs: ts + 7, index: "LIEI" })]
    case "book":
      return [
        {
          ...{ type: "book", ticker: TICKER, ts, seenTs: ts },
          ...{ bids: [[100, 7]], asks: [[9_900, 7]] },
        },
      ]
  }
}

/**
 * The world with another past up to `edge`: every event of the stream up to then, that one too, is another one. A book and
 * the facts only came about in another way: as they stood at `edge` they are the same.
 */
function withOtherPast(
  stream: Stream,
  edge: number,
  world = ordinary
): MarketEvent[] {
  const isOld = (event: MarketEvent) =>
    (timeIn(stream, event) ?? Infinity) <= edge
  const old = world.filter(isOld)
  const rest = world.filter((event) => !isOld(event))
  if (stream === "facts")
    return inOrder([
      ...loud("facts", NOON),
      { type: "facts", ticker: TICKER, ts: edge, facts: FACTS, seenTs: edge },
      ...rest,
    ])
  if (stream === "book") {
    const book = new LiveBook(TICKER, [], [], edge)
    for (const event of old) {
      if (event.type === "change")
        book.change(event.side, event.price, event.delta, event.ts)
      if (event.type === "book")
        for (const side of ["bid", "ask"] as const)
          for (const [price, qty] of event[`${side}s`])
            book.change(side, price, qty, edge)
    }
    const levels = ({ bids, asks } = book.read()) => ({
      bids: bids.map(({ price, qty }) => [price, qty] as const),
      asks: asks.map(({ price, qty }) => [price, qty] as const),
    })
    const whole = { type: "book", ticker: TICKER, ts: edge } as const
    return inOrder([
      ...loud("book", edge - 5 * SECOND),
      { ...whole, ...levels(), seenTs: edge },
      ...rest,
    ])
  }
  const others = [...new Set([...old.map((one) => timeIn(stream, one)), edge])]
  return inOrder([
    ...others.flatMap((ts) => (ts === null ? [] : loud(stream, ts))),
    ...rest,
  ])
}

const without = (stream: Stream, isGone: (ts: number) => boolean) =>
  ordinary.filter((event) => {
    const ts = timeIn(stream, event)
    return ts === null || !isGone(ts)
  })

/** One order of each side half a second after `edge`, with a trade at every whole cent, the best prices too. */
const everyPrice = (ts: number): MarketEvent[] =>
  (["yes", "no"] as const).flatMap((taker) =>
    Array.from({ length: 99 }, (_, i): MarketEvent => ({
      type: "print",
      print: {
        ...{ id: `every-${ts}-${taker}-${i}`, ticker: TICKER, ts, taker },
        ...{ price: 100 * (i + 1), qty: 7_777_700, block: false },
      },
      seenTs: ts,
    }))
  )

/** Much that comes to both sides and goes again a millisecond later: the book is the same as before it. */
const comesAndGoes = (ts: number): MarketEvent[] =>
  ([7_777_700, -7_777_700] as const).flatMap((delta, i) =>
    (
      [
        ["bid", 200],
        ["ask", 9_800],
      ] as const
    ).map(([side, price]): MarketEvent => ({
      ...{ type: "change", ticker: TICKER, side, price, delta },
      ...{ ts: ts + i, seenTs: ts + i },
    }))
  )

/**
 * Pairs of worlds with nothing of the stream, and with one loud event half a second after `edge`: what looks for the
 * newest one finds it. What a book says stays true until it changes, so the event of a book leaves it as it was: only
 * who reads back to that moment can tell the two apart.
 */
const withOneLeft = (stream: Stream, edge: number): MarketEvent[][][] => {
  const others = without(stream, () => true)
  const [ts, before] = [edge + 500, edge - SECOND]
  const pair = (one: MarketEvent[], both: MarketEvent[] = []) => [
    inOrder([...both, ...others]),
    inOrder([...both, ...others, ...one]),
  ]
  if (stream === "book") return [pair(comesAndGoes(ts), loud("book", before))]
  return [
    pair(loud(stream, ts)),
    ...(stream === "trades" ? [pair(everyPrice(ts))] : []),
  ]
}

/** The columns that read a stream as far back as each other: they can share the runs. */
const groups = new Map<
  string,
  { stream: Stream; back: LookBack; of: string[] }
>()
for (const variable of variables)
  for (const [stream, back] of Object.entries(looksBack(variable)) as [
    Stream,
    LookBack,
  ][]) {
    const key = `${stream} ${back.seconds} s${back.since ? ` and since ${back.since}` : ""}`
    const group = groups.get(key) ?? { stream, back, of: [] }
    groups.set(key, { ...group, of: [...group.of, columnOf(variable)] })
  }
const edgeOf = (back: LookBack, t: number): number =>
  countsAfter(back, t, FACTS) ?? NaN

describe("a column that reads", () => {
  it.each([...groups])(
    "%s: older changes nothing, and it is no less",
    (_, group) => {
      const { stream, back, of } = group
      const differing = (one: Row, other: Row | undefined) =>
        of.filter((column) => one.get(column) !== other?.get(column))
      const found = new Set<string>()
      for (const t of MOMENTS) {
        const edge = edgeOf(back, t)
        // Before its open a market has no trade, so there is none to be another one.
        if (stream !== "trades" || back.since !== "open")
          expect([
            t - NOON,
            differing(at(withOtherPast(stream, edge), t), truth.get(t)),
          ]).toEqual([t - NOON, []])
        // A second less would miss something: another past, or none at all, makes another number.
        const shorter = [
          withOtherPast(stream, edge + SECOND),
          without(stream, (ts) => ts <= edge + SECOND),
        ].flatMap((some) => differing(at(some, t), truth.get(t)))
        const alone = withOneLeft(stream, edge).flatMap((pair) => {
          const [none, one] = pair.map((some) => at(some, t))
          return differing(one ?? new Map<string, null>(), none)
        })
        for (const column of [...shorter, ...alone]) found.add(column)
        if (stream !== "book") continue
        // What asks for the book at an order reads it as far back as it can only when no order came since.
        const quiet = inOrder([
          ...without("trades", () => true),
          ...loud("trades", edge + 500),
        ])
        const [then, older, other] = [
          quiet,
          withOtherPast(stream, edge, quiet),
          withOtherPast(stream, edge + SECOND, quiet),
        ].map((some) => at(some, t))
        expect(differing(older ?? new Map<string, null>(), then)).toEqual([])
        for (const column of differing(other ?? new Map<string, null>(), then))
          found.add(column)
      }
      expect(of.filter((column) => !found.has(column))).toEqual([])
    }
  )

  it("is one of the registry, and each of them is tried with all that it reads", () => {
    for (const variable of variables) {
      const { clock: _, ...streams } = variable.inputs
      const back = looksBack(variable)
      expect(Object.keys(back)).toEqual(Object.keys(streams))
      // A name that is not an input would be passed over.
      expect(Object.keys(streams)).toEqual(
        expect.arrayContaining(Object.keys(variable.readsFrom ?? {}))
      )
    }
    const column = (name: string) =>
      looksBack(
        variables.find((one) => one.name === name) ?? { inputs: { clock: 0 } }
      )
    // An index is a second old and its reading counts for one. A trade is half a second old.
    expect(column("index_swing_300s").index).toEqual({
      ...{ seconds: 302, withHoles: true },
    })
    expect(column("edge_distance_moves_30s").index).toEqual({
      ...{ seconds: 32, since: "average", withHoles: true },
    })
    expect(column("buy_orders_per_s_change_60s")).toEqual({
      trades: { seconds: 120.5, withHoles: false },
    })
  })
})

/** This is why a bot has to know it: nothing else tells such a number from a right one. */
it("gives a number although readings are missing only where its entry says so, and there it can", () => {
  const reading = variables.filter(({ inputs }) => inputs.index !== undefined)
  const columns = reading.map(columnOf)
  /** One reading after the other is missing. What is neither the same nor null is wrong. */
  const wrong = new Set<string>()
  for (const t of MOMENTS.slice(1, 3))
    for (const missing of index) {
      const some = [facts, ...index.filter((one) => one !== missing)]
      for (const [column, value] of at(some, t, columns))
        if (value !== null && value !== truth.get(t)?.get(column))
          wrong.add(column)
    }
  expect([...wrong].toSorted()).toEqual(
    reading
      .filter((one) => looksBack(one).index?.withHoles)
      .map(columnOf)
      .toSorted()
  )
  expect(wrong.size).toBeGreaterThan(5)
})

it("says nothing of a moment of a contract that nobody has described", () => {
  const back = { seconds: 2, withHoles: false }
  expect(countsAfter(back, 9_000, null)).toBe(7_000)
  expect(countsAfter({ ...back, since: "open" }, 9_000, null)).toBeNull()
})
