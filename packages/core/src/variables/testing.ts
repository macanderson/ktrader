/** Made-up markets for the tests of the variables, here and in packages/live. No row of a real one is ever used. */
import { LiveBook } from "../flow/orderbook"
import { createRandom } from "../testing/random"
import type { BookSide } from "../orders"
import { WHOLE_CENTS } from "../ticks"
import type { Price } from "../units"
import type { MarketEvent, MarketFacts, MinuteBar, Stream } from "./events"
import type { DayTally } from "./past"
import { columnOf, registryOf } from "./registry"
import type { Registry, Variable } from "./registry"
import { createSeconds } from "./seconds"
import { SOURCED_SETTINGS } from "./settings"
import type { VariableSettings } from "./settings"
import type { Inputs } from "./view"

/** Half a second for books and trades is made up: no source says how old they are for a bot. */
export const TEST_SETTINGS: VariableSettings = {
  ...SOURCED_SETTINGS,
  ageSeconds: { book: 0.5, trades: 0.5, index: 1 },
  pastAgeSeconds: 600,
  barReachSeconds: 600,
}

/** The same with what was added later. Spans that two hundred seconds can fill. */
export const MORE_SETTINGS: VariableSettings = {
  ...TEST_SETTINGS,
  indexSpansSeconds: [30, 60],
  leadingIndexes: ["TESTI"],
}

/** The same with what a contract says of itself and the clock. */
export const ALL_SETTINGS: VariableSettings = {
  ...MORE_SETTINGS,
  ageSeconds: { ...MORE_SETTINGS.ageSeconds, facts: 1, minutes: 2 },
  minuteSpans: [1, 2],
  stockHours: {
    week: [[], ...Array.from({ length: 5 }, () => [[570, 960]] as const), []],
    days: { "2030-01-01": [], "2030-01-03": [[570, 780]] },
  },
}

export const NOON = Date.UTC(2030, 0, 2, 12)
export const TICKER = "KXTEST15M-30JAN021215-15"

/** For tests that end no market. */
export const neverCloses = (): null => null

/** A busy market and its index, in the order of arrival. Some trades are of one order, and some arrive too late. */
export function madeUpMarket({
  seed,
  from = NOON,
  seconds,
  ticker = TICKER,
  index = "TESTI",
}: {
  seed: number
  from?: number
  seconds: number
  ticker?: string
  /** Null leaves the index out: another market of the same one has it. */
  index?: string | null
}): MarketEvent[] {
  const random = createRandom(seed)
  const below = (n: number): number => Math.floor(random.uniform() * n)
  const events: MarketEvent[] = []
  /** Mostly some hundredths of a second. One in 200 is later than any age of `TEST_SETTINGS`. */
  const arrival = (ts: number): number =>
    ts + (below(200) === 0 ? 1_200 : 20 + below(80))

  const bids = [4_400, 4_500, 4_600].map((price) => [price, 5_000] as const)
  const asks = [4_800, 4_900, 5_000].map((price) => [price, 5_000] as const)
  const book = new LiveBook(ticker, bids, asks, from)
  events.push({ type: "complete", tickers: [ticker], seenTs: from })
  events.push({ type: "book", ticker, ts: from, bids, asks, seenTs: from })

  /** A book's messages are numbered: none overtakes another. */
  let bookTs = from
  const change = (side: BookSide, price: Price, delta: number, ts: number) => {
    if (delta === 0 || !book.change(side, price, delta, ts)) return
    bookTs = Math.max(bookTs, ts + 20 + below(80))
    events.push({
      type: "change",
      ticker,
      ts,
      side,
      price,
      delta,
      seenTs: bookTs,
    })
  }
  let id = 0
  for (let ts = from + 50; ts < from + seconds * 1_000; ts += 20 + below(400)) {
    const side = below(2) === 0 ? "bid" : "ask"
    const top = book.top(side)
    const other = book.top(side === "bid" ? "ask" : "bid")
    const kind = below(10)
    if (kind < 3 && top) {
      // One order that eats up to three prices, and leaves a trade at each.
      let left = 100 * Math.ceil(random.uniform() ** -0.8 * 5)
      for (let i = 0; i < 3 && left > 0; i++) {
        const level = book.top(side)
        if (!level) break
        const qty = Math.min(left, level.qty)
        left -= qty
        const print = {
          id: `${ticker}-${seed}-${String(++id).padStart(6, "0")}`,
          ticker,
          ts,
          price: level.price,
          qty,
          taker: side === "ask" ? "yes" : "no",
          block: false,
        } as const
        events.push({ type: "print", print, seenTs: arrival(ts) })
        change(side, level.price, -qty, ts)
      }
      if (below(20) === 0)
        events.push({
          type: "print",
          print: {
            id: `${ticker}-${seed}-block-${id}`,
            ticker,
            ts,
            price: 5_000,
            qty: 1_000_000,
            taker: "yes",
            block: true,
          },
          seenTs: arrival(ts),
        })
    } else if (kind < 5 && top) {
      change(side, top.price, -100 * (1 + below(top.qty / 100)), ts)
    } else {
      // At, behind or before the best price, and never across the other side.
      const best =
        top?.price ?? (other?.price ?? 4_700) + (side === "bid" ? -200 : 200)
      const step = 100 * (below(4) - 2)
      const price = side === "bid" ? best + step : best - step
      const isFree =
        !other || (side === "bid" ? price < other.price : price > other.price)
      if (isFree && price > 0 && price < 10_000)
        change(side, price, 100 * (1 + below(60)), ts)
    }
  }
  if (index !== null) {
    let value = 50_000
    for (let ts = from; ts < from + seconds * 1_000; ts += 1_000) {
      value *= 1 + (random.uniform() - 0.5) * 2e-4
      events.push({ type: "index", index, ts, value, seenTs: arrival(ts) })
    }
  }
  return inOrder(events)
}

/**
 * The same market, in which once in `every` seconds a thousand contracts come to each side near its best price, and are
 * gone with the next change of the book. Trades and everything else stay as they are.
 */
export function withLargeSizes(
  events: readonly MarketEvent[],
  every = 20
): MarketEvent[] {
  const next = { bid: -Infinity, ask: -Infinity }
  let open: Extract<MarketEvent, { type: "change" }> | null = null
  return events.flatMap((event) => {
    if (event.type !== "change") return [event]
    const made: MarketEvent[] = [event]
    const { ts, seenTs, side, delta } = event
    if (open) made.push({ ...open, ts, seenTs, delta: -open.delta })
    open = null
    if (delta > 0 && ts >= next[side]) {
      next[side] = ts + every * 1_000
      open = { ...event, delta: 100_000 }
      made.push(open)
    }
    return made
  })
}

/**
 * What a made-up contract says of itself. It opens a minute and a half after `from` and closes as long after that, so
 * three minutes of a made-up market hold the time before, all of it and the average that it settles on.
 */
export const madeUpFacts = (
  from = NOON,
  own: Partial<MarketFacts> = {},
  ticker = TICKER
): MarketEvent => ({
  type: "facts",
  ticker,
  ts: from,
  facts: {
    kind: "updown",
    openTs: from + 90_000,
    closeTs: from + 180_000,
    floorStrike: 50_000,
    capStrike: 50_100,
    floorInclusive: true,
    bands: WHOLE_CENTS,
    fees: { kind: "quadratic", multiplier: 1 },
    decimals: 2,
    index: "TESTI",
    averageSeconds: 60,
    listedTs: from - 3_600_000,
    seriesSinceTs: from - 86_400_000,
    eventStrikes: [49_900, 50_000, 50_100],
    before: "no",
    ...own,
  },
  seenTs: from + 100,
})

/** Bars of a made-up market: one for each whole minute after `from`, and none of what its trades really did. */
export const madeUpMinutes = (
  minutes: number,
  from = NOON,
  own: (minute: number) => Partial<MinuteBar> = () => ({}),
  ticker = TICKER
): MarketEvent[] =>
  Array.from({ length: minutes }, (_, i) => {
    const endTs = from + (i + 1) * 60_000
    const bar = {
      ...{ endTs, bid: 4_500 + 100 * i, ask: 4_700 + 200 * i },
      price: { high: 4_800 + 100 * i, low: 4_400, close: 4_600 },
      ...{ qty: 1_000 * (i + 1), openInterest: 5_000 * (i + 1) },
      ...own(i + 1),
    }
    return { type: "minute", ticker, bar, seenTs: endTs + 500 }
  })

/** By arrival. Those that arrive at once stay in the order they were in. */
export const inOrder = (events: readonly MarketEvent[]): MarketEvent[] =>
  [...events].sort((a, b) => a.seenTs - b.seenTs)

/** A past day like the given events, moved to the same hour of the day before. */
export function pastDay(
  registry: Registry,
  events: readonly MarketEvent[],
  earlier: readonly DayTally[] = []
): DayTally[] {
  const seconds = createSeconds({
    registry,
    tallies: (asset) => earlier.filter((one) => one.asset === asset),
    closeOf: neverCloses,
  })
  for (const event of events) seconds.hear(event)
  seconds.advance((events.at(-1)?.seenTs ?? 0) + 1)
  return seconds.tallies()
}

/** The time that decides whether a second may use an event: when it happened, for the stream it is of. */
export function timeOf(event: MarketEvent): [keyof Inputs, number] | null {
  switch (event.type) {
    case "book":
      return ["book", event.ts ?? event.seenTs]
    case "change":
      return ["book", event.ts]
    case "print":
      return ["trades", event.print.ts]
    case "index":
      return ["index", event.ts]
    case "facts":
      return ["facts", event.ts]
    case "minute":
      return ["minutes", event.bar.endTs]
    case "gap":
    case "complete":
    case "end":
      return null
  }
}

/**
 * The columns whose number at second `t` is another one when everything is changed that a bot
 * could not have at `t`: what happened after `t` less the age that the variable states, and
 * what had not arrived. Empty for an honest set. This is the proof of "no look-ahead".
 */
export function laterReads(
  { settings, variables }: Registry,
  events: readonly MarketEvent[],
  tallies: (registry: Registry) => readonly DayTally[],
  t: number,
  /** What each says of itself, unless the test of this check says otherwise. */
  stated: (variable: Variable) => Inputs = ({ inputs }) => inputs
): string[] {
  // Those with the same ages can share the two runs.
  const groups = new Map<string, typeof variables>()
  for (const variable of variables) {
    const key = JSON.stringify(stated(variable))
    groups.set(key, [...(groups.get(key) ?? []), variable])
  }
  return [...groups.values()].flatMap((group) => {
    const inputs = group[0] ? stated(group[0]) : {}
    const registry = registryOf(settings, group)
    const known = tallies(registry)
    const rowsAt = (some: readonly MarketEvent[]) => {
      const seconds = createSeconds({
        registry,
        tallies: (asset) => known.filter((one) => one.asset === asset),
        closeOf: neverCloses,
      })
      for (const event of some) seconds.hear(event)
      seconds.advance(t + 1)
      return (["market", "index"] as const).flatMap((kind) => {
        const of = kind === "market" ? TICKER : "TESTI"
        const row = seconds.latest(of)
        return seconds.columns[kind].map((column, i) => ({
          column,
          is: `${row?.raw[i] ?? null} ${row?.value[i] ?? null}`,
        }))
      })
    }
    const isKnowable = (event: MarketEvent): boolean => {
      const time = timeOf(event)
      if (time === null) return true
      const [stream, ts] = time
      // What the group does not read may change as it likes.
      return ts <= t - (inputs[stream] ?? Infinity) * 1_000
    }
    const past = events.filter(({ seenTs }) => seenTs <= t)
    const before = rowsAt(past)
    const after = rowsAt([...past.filter(isKnowable), ...lies(t, inputs)])
    return before.flatMap(({ column, is }, i) =>
      is === after[i]?.is ? [] : [column]
    )
  })
}

/** Loud events, each one millisecond too fresh for the stated age. */
function lies(t: number, inputs: Inputs): MarketEvent[] {
  const tooFresh = (stream: Stream): number =>
    Math.min(t, t - (inputs[stream] ?? 0) * 1_000 + 1)
  const seenTs = t
  return [
    {
      type: "minute",
      ticker: TICKER,
      bar: {
        endTs: tooFresh("minutes"),
        ...{ bid: 100, ask: 9_900, qty: 7_777_700, openInterest: 7_777_700 },
        price: { high: 9_900, low: 100, close: 100 },
      },
      seenTs,
    },
    {
      ...madeUpFacts(NOON, {
        kind: "range",
        closeTs: NOON + 7_777_000,
        floorStrike: 7,
        floorInclusive: false,
        decimals: 7,
        index: "LIEI",
        averageSeconds: 7,
        listedTs: NOON - 7_000,
        seriesSinceTs: NOON - 7_000,
        eventStrikes: [7],
        before: "yes",
      }),
      ...{ ts: tooFresh("facts"), seenTs },
    },
    // A large size near each best price, which is gone at once.
    ...[7_777_700, -7_777_700].flatMap((delta) =>
      (
        [
          ["bid", 4_200],
          ["ask", 5_200],
        ] as const
      ).map(([side, price]): MarketEvent => ({
        ...{ type: "change", ticker: TICKER, ts: tooFresh("book") },
        ...{ side, price, delta, seenTs },
      }))
    ),
    {
      type: "change",
      ticker: TICKER,
      ts: tooFresh("book"),
      side: "bid",
      price: 9_900,
      delta: 7_777_700,
      seenTs,
    },
    // An order of each side that takes three prices.
    ...(["yes", "no"] as const).flatMap((taker) =>
      [9_600, 9_700, 9_800].map((price): MarketEvent => ({
        type: "print",
        print: {
          ...{ id: `zz-lie-${taker}-${price}`, ticker: TICKER, price, taker },
          ...{ ts: tooFresh("trades"), qty: 100, block: false },
        },
        seenTs,
      }))
    ),
    {
      type: "print",
      print: {
        id: "zz-lie",
        ticker: TICKER,
        ts: tooFresh("trades"),
        price: 9_900,
        qty: 7_777_700,
        taker: "yes",
        block: false,
      },
      seenTs,
    },
    {
      type: "print",
      print: {
        id: "zz-lie-block",
        ticker: TICKER,
        ts: tooFresh("trades"),
        price: 9_900,
        qty: 7_777_700,
        taker: "yes",
        block: true,
      },
      seenTs,
    },
    {
      type: "index",
      index: "TESTI",
      ts: tooFresh("index"),
      value: 1,
      seenTs,
    },
  ]
}

export const columnsOf = ({ variables }: Registry): string[] =>
  variables.map(columnOf)
