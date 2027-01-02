import { describe, expect, it } from "vitest"

import type { MarketEvent } from "./events"
import { COUNTING, DAY_MS, dayOf, newTally, pastOf } from "./past"
import { createRegistry } from "./registry"
import { createSeconds } from "./seconds"
import type { SecondRow } from "./seconds"
import {
  inOrder,
  madeUpMarket,
  MORE_SETTINGS,
  neverCloses,
  NOON,
  pastDay,
  TEST_SETTINGS,
  TICKER,
} from "./testing"

const registry = createRegistry(MORE_SETTINGS)

function run(events: readonly MarketEvent[], untilS: number) {
  const seconds = createSeconds({
    registry,
    tallies: () => [],
    closeOf: neverCloses,
  })
  const rows: SecondRow[] = []
  for (const event of events) rows.push(...seconds.hear(event))
  rows.push(...seconds.advance(NOON + untilS * 1_000 + 1))
  const column = (name: string): number =>
    seconds.columns.market.indexOf(`${name}_v1`)
  const at = (s: number, name: string) =>
    rows.findLast(({ of, ts }) => of === TICKER && ts <= NOON + s * 1_000)?.raw[
      column(name)
    ]
  return { seconds, rows, at }
}

describe("the seconds", () => {
  const events = madeUpMarket({ seed: 5, seconds: 120 })

  it("come once each, in order, and only when a number changed", () => {
    // Nothing happens any more after 120 seconds. The spans run empty, and then there are no rows.
    const { rows, seconds } = run(events, 3_000)
    const own = rows.filter(({ of }) => of === TICKER)
    own.slice(1).forEach((row, i) => {
      expect(row.ts).toBeGreaterThan(own[i]?.ts ?? 0)
      expect([row.raw, row.value]).not.toEqual([own[i]?.raw, own[i]?.value])
    })
    // The orders themselves are looked back on for as long as `barReachSeconds`, and no longer.
    const { barReachSeconds } = MORE_SETTINGS
    expect(own.at(-1)?.ts).toBeLessThan(
      NOON + (120 + barReachSeconds + 2) * 1_000
    )
    // What looks back over spans alone is still long before that.
    const isSpan = seconds.columns.market.map((column) =>
      /_\d+s_v1$/.test(column)
    )
    const spans = ({ raw }: SecondRow) => raw.filter((_, i) => isSpan[i])
    const last = own.findLast(
      (row, i) =>
        JSON.stringify(spans(row)) !==
        JSON.stringify(own[i - 1] && spans(own[i - 1] as SecondRow))
    )
    expect(last?.ts).toBeLessThan(NOON + 300_000)
  })

  it("are the same however the time between two events is cut", () => {
    const seconds = createSeconds({
      registry,
      tallies: () => [],
      closeOf: neverCloses,
    })
    const rows: SecondRow[] = []
    let before = NOON
    for (const event of events) {
      // The bot's timer looks in between, at any moment.
      rows.push(...seconds.advance((before + event.seenTs) / 2))
      rows.push(...seconds.hear(event))
      before = event.seenTs
    }
    rows.push(...seconds.advance(NOON + 120_001))
    expect(rows).toEqual(run(events, 120).rows)
  })

  it("a reader that begins later says the same or that it does not know", () => {
    const whole = run(events, 120)
    const from = NOON + 40_000
    // It gets the book as it stands, and the trades from then on.
    const known = events.filter(({ seenTs }) => seenTs <= from)
    const book = bookAfter(known, from)
    const late = run(
      [
        { type: "complete", tickers: [TICKER], seenTs: from },
        book,
        ...events.filter(({ seenTs }) => seenTs > from),
      ],
      120
    )
    let same = 0
    for (let s = 41; s <= 120; s++)
      late.seconds.columns.market.forEach((column) => {
        const name = column.replace(/_v1$/, "")
        const mine = late.at(s, name) ?? null
        if (mine === null) return
        expect([s, name, mine]).toEqual([s, name, whole.at(s, name)])
        same += 1
      })
    expect(same).toBeGreaterThan(3_000)
  })

  it("count what arrived later than the settings say", () => {
    const { seconds } = run(events, 120)
    const { index, trades } = seconds.arrivals()
    const late = (kind: MarketEvent["type"], age: number): number =>
      events.filter(
        (event) =>
          event.type === kind &&
          (event.type === "index"
            ? event.seenTs - event.ts > age
            : event.type === "print" &&
              !event.print.block &&
              event.seenTs - event.print.ts > age)
      ).length
    expect(index).toEqual({ all: 120, late: late("index", 1_000) })
    expect(trades.late).toBe(late("print", 500))
    expect(trades.late).toBeGreaterThan(0)
  })

  it("know nothing across a gap", () => {
    const at = NOON + 60_500
    const gap = (stream: "book" | "trades"): MarketEvent => ({
      type: "gap",
      stream,
      tickers: null,
      seenTs: at,
    })
    const lost = run(inOrder([...events, gap("book")]), 120)
    expect(lost.at(60, "spread")).toEqual(expect.any(Number))
    expect(lost.at(61, "spread")).toBeNull()
    expect(lost.at(61, "buy_orders_per_s_15s")).toEqual(expect.any(Number))
    // The changes that go on arriving are of a book that nobody knows.
    expect(lost.at(120, "bid_volume")).toBeNull()

    const again = run(
      inOrder([
        ...events,
        gap("trades"),
        { type: "complete", tickers: null, seenTs: at + 2_000 },
      ]),
      120
    )
    expect(again.at(61, "buy_orders_per_s_1s")).toBeNull()
    // Second 78 looks back to 62.5, and only from then on is every trade there.
    expect(again.at(77, "buy_orders_per_s_15s")).toBeNull()
    expect(again.at(78, "buy_orders_per_s_15s")).toEqual(expect.any(Number))
    expect(again.at(78, "bid_volume_pulled_per_s_15s")).toEqual(
      expect.any(Number)
    )
  })

  it("lose nothing with a whole book that says what is known", () => {
    const at = NOON + 60_000
    const known = events.filter(({ seenTs }) => seenTs <= at)
    const again = run(inOrder([...events, bookAfter(known, at)]), 120)
    expect(again.rows).toEqual(run(events, 120).rows)
  })

  it("forget a market that nobody follows", () => {
    const { seconds } = run(
      [...events, { type: "end", ticker: TICKER, seenTs: NOON + 130_000 }],
      140
    )
    expect(seconds.latest(TICKER)).toBeNull()
    expect(seconds.latest("TESTI")).not.toBeNull()
  })
})

/** The book as Kalshi would send it whole at that moment. */
function bookAfter(
  events: readonly MarketEvent[],
  seenTs: number
): MarketEvent {
  const levels = {
    bid: new Map<number, number>(),
    ask: new Map<number, number>(),
  }
  for (const event of events)
    if (event.type === "book")
      for (const [side, some] of [
        ["bid", event.bids],
        ["ask", event.asks],
      ] as const)
        for (const [price, qty] of some) levels[side].set(price, qty)
    else if (event.type === "change")
      levels[event.side].set(
        event.price,
        (levels[event.side].get(event.price) ?? 0) + event.delta
      )
  return {
    type: "book",
    ticker: TICKER,
    ts: seenTs,
    bids: levels.bid,
    asks: levels.ask,
    seenTs,
  }
}

describe("a market that closes", () => {
  const CLOSE = NOON + 60_000
  const events = madeUpMarket({ seed: 7, seconds: 120 })
  const end = NOON + 7_300_000
  /** Two hours, so that an hour and its "usual" change while nobody trades. */
  function runTo(closeTs: number | null) {
    const seconds = createSeconds({
      registry,
      tallies: () => [],
      closeOf: () => closeTs,
    })
    const late: MarketEvent[] = [
      // A new line and the hourly request for every book.
      { type: "gap", stream: "trades", tickers: [TICKER], seenTs: end - 4_000 },
      { type: "complete", tickers: [TICKER], seenTs: end - 3_000 },
      {
        ...{ type: "book", ticker: TICKER, ts: null, bids: [], asks: [] },
        seenTs: end - 2_000,
      },
    ]
    const rows = [...events, ...late].flatMap((event) => seconds.hear(event))
    rows.push(...seconds.advance(end))
    return { seconds, rows: rows.filter(({ of }) => of === TICKER) }
  }

  it("has its last row in the second in which it closes, and is forgotten", () => {
    const { seconds, rows } = runTo(CLOSE)
    expect(rows.at(-1)?.ts).toBe(CLOSE)
    expect(seconds.latest(TICKER)).toBeNull()
    expect(seconds.latest("TESTI")).not.toBeNull()
    // Until then it is the same market.
    const open = runTo(null).rows
    expect(rows).toEqual(open.filter(({ ts }) => ts <= CLOSE))
    expect(open.length).toBeGreaterThan(rows.length)
  })

  it("counts nothing of what comes after its close, neither for usual nor as late", () => {
    const { seconds } = runTo(CLOSE)
    const before = createSeconds({
      registry,
      tallies: () => [],
      closeOf: () => CLOSE,
    })
    for (const event of events) if (event.seenTs <= CLOSE) before.hear(event)
    before.advance(CLOSE + 1)
    expect(seconds.tallies("KXTEST15M")).toEqual(before.tallies("KXTEST15M"))
    expect(seconds.arrivals().trades).toEqual(before.arrivals().trades)
  })
})

describe("a second counts for usual", () => {
  // As short as the spans allow, so that hundreds of markets fall quiet soon.
  const short = createRegistry({ ...TEST_SETTINGS, barReachSeconds: 120 })
  const busy = madeUpMarket({ seed: 5, seconds: 300 })
  const LATER = 1_200

  /** The hours of the series after `untilS` seconds: what "usual" is made of. */
  function hoursOf(events: readonly MarketEvent[], untilS = LATER) {
    const seconds = createSeconds({
      registry: short,
      tallies: () => [],
      closeOf: neverCloses,
    })
    for (const event of inOrder(events)) seconds.hear(event)
    seconds.advance(NOON + untilS * 1_000 + 1)
    return seconds.tallies("KXTEST15M").map(({ hours }) => hours)
  }
  const counted = (events: readonly MarketEvent[], name: string) =>
    hoursOf(events)[0]?.[12]?.[`${name}_v1`]?.seconds ?? 0

  /** Books of windows that open a day later: whole, empty and silent. */
  const waiting = (fromS: number): MarketEvent[] =>
    Array.from({ length: 100 }, (_, i): MarketEvent[] => {
      const ticker = `KXTEST15M-30JAN03${1_000 + i}-15`
      const ts = NOON + fromS * 1_000 + i
      return [
        { type: "complete", tickers: [ticker], seenTs: ts },
        { type: "book", ticker, ts, bids: [], asks: [], seenTs: ts },
      ]
    }).flat()

  /** The line is down for two seconds. Then every book comes whole again, changed or not. */
  const connection = (atS: number): MarketEvent[] => {
    const [down, up] = [NOON + atS * 1_000, NOON + (atS + 2) * 1_000]
    return [
      { type: "gap", stream: "book", tickers: null, seenTs: down },
      { type: "gap", stream: "trades", tickers: null, seenTs: down },
      { type: "complete", tickers: null, seenTs: up },
      bookAfter(
        busy.filter(({ seenTs }) => seenTs <= up),
        up
      ),
    ]
  }

  // Much to work out: a busy machine needs longer than the usual five seconds.
  it("not while an empty book waits for its opening: a hundred of them change nothing", () => {
    const alone = hoursOf(busy)
    expect(alone[0]?.[12]?.ask_volume_v1?.seconds).toBeGreaterThan(290)
    expect(hoursOf([...busy, ...waiting(1)])).toEqual(alone)
  }, 60_000)

  // Much to work out: a busy machine needs longer than the usual five seconds.
  it("the same after a new connection in the middle of a busy hour, less what it did not hear", () => {
    const again = [...busy, ...connection(150.5)]
    expect(hoursOf([...again, ...waiting(1), ...waiting(153)])).toEqual(
      hoursOf(again)
    )
    // Seconds 151 and 152 have no book, and 153 has the new one. Nothing else is lost.
    expect(counted(again, "ask_volume")).toBe(counted(busy, "ask_volume") - 2)
  }, 60_000)

  it("not in the silence after the last change or trade, nor when a dead book comes again", () => {
    const end = busy.findLast(
      ({ type }) => type === "change" || type === "print"
    )
    const atEnd = hoursOf(busy, ((end?.seenTs ?? 0) - NOON) / 1_000)
    expect(hoursOf(busy)).toEqual(atEnd)
    expect(hoursOf([...busy, ...connection(400.5)])).toEqual(atEnd)
  })

  /** One order on each side from the start, and then only these changes, each of five contracts. */
  const thin = (
    changes: readonly { s: number; side: "bid" | "ask"; delta: number }[],
    from = NOON
  ): MarketEvent[] => [
    { type: "complete", tickers: [TICKER], seenTs: from },
    {
      ...{ type: "book", ticker: TICKER, ts: from, seenTs: from },
      ...{ bids: [[4_500, 500]], asks: [[4_700, 500]] },
    },
    ...changes.map(({ s, side, delta }): MarketEvent => {
      const ts = from + s * 1_000
      const price = side === "bid" ? 4_500 : 4_700
      return {
        ...{ type: "change", ticker: TICKER, ts, seenTs: ts },
        ...{ side, price, delta },
      }
    }),
  ]

  it("in a quiet stretch between two changes", () => {
    const events = thin([
      { s: 2, side: "bid", delta: 500 },
      { s: 92, side: "bid", delta: 500 },
    ])
    for (const name of ["ask_volume", "buy_orders_per_s_1s"])
      expect(counted(events, name)).toBe(90)
  })

  it("while one side of the book is empty and the other still changes", () => {
    const events = thin([
      { s: 1, side: "ask", delta: -500 },
      { s: 31, side: "bid", delta: 500 },
      { s: 61, side: "bid", delta: 500 },
    ])
    for (const name of ["ask_volume", "bid_volume"])
      expect(counted(events, name)).toBe(60)
  })

  it("on the day it ends in, and a day that is finished never changes", () => {
    const midnight = (dayOf(NOON) + 1) * DAY_MS
    const events = madeUpMarket({
      seed: 6,
      from: midnight - 60_000,
      seconds: 120,
    })
    const until = (end: number) => {
      const seconds = createSeconds({
        registry: short,
        tallies: () => [],
        closeOf: neverCloses,
      })
      for (const event of events) if (event.seenTs <= end) seconds.hear(event)
      seconds.advance(end + 1)
      return seconds.tallies("KXTEST15M")
    }
    const whole = until(midnight + 200_000)
    expect(whole.map(({ day }) => day)).toEqual([dayOf(NOON), dayOf(NOON) + 1])
    expect(whole.map(({ hours }) => Object.keys(hours))).toEqual([
      ["23"],
      ["0"],
    ])
    expect(until(midnight)).toEqual(whole.slice(0, 1))
  })

  it("from midnight on when a market was quiet across it, and up to a change at midnight itself", () => {
    const midnight = (dayOf(NOON) + 1) * DAY_MS
    /** Changes at these seconds after midnight. What each day then counts, hour by hour. */
    const around = (...changes: readonly number[]) => {
      const from = midnight - 60_000
      const seconds = createSeconds({
        registry: short,
        tallies: () => [],
        closeOf: neverCloses,
      })
      const events = thin(
        changes.map((s) => ({ s: s + 60, side: "bid", delta: 500 })),
        from
      )
      for (const event of events) seconds.hear(event)
      seconds.advance(midnight + 400_000)
      return seconds
        .tallies("KXTEST15M")
        .flatMap(({ day, hours }) =>
          Object.entries(hours).map(([hour, means]) => [
            day - dayOf(NOON),
            Number(hour),
            means.ask_volume_v1?.seconds,
          ])
        )
    }
    // Seconds 1 to 29. The second that ends at midnight is the last of the day before.
    expect(around(-40, 30)).toEqual([[1, 0, 29]])
    expect(around(-40, 0)).toEqual([[0, 23, 40]])
  })

  it("not up to a change that the book refuses, because a gap made it unknown", () => {
    const events = thin([
      { s: 2, side: "bid", delta: 500 },
      { s: 60, side: "bid", delta: 500 },
    ])
    const lost: MarketEvent = {
      ...{ type: "gap", stream: "book", tickers: null, seenTs: NOON + 40_000 },
    }
    expect(counted(events, "ask_volume")).toBe(58)
    expect(counted([...events, lost], "ask_volume")).toBe(0)
  })
})

describe("the asset's own past", () => {
  const today = dayOf(NOON)
  const of = {
    asset: "KXTEST15M",
    registry: registry.id,
    pastDays: 7,
    bigAbove: 0.95,
    smallBelow: 0.5,
  }
  const tally = (day: number, sum: number) => ({
    ...newTally("KXTEST15M", day, registry.id),
    hours: { 12: { spread_v1: { sum, seconds: 10 } } },
  })

  it("is the seven days before, and neither the day itself nor a later one", () => {
    const days = Array.from({ length: 12 }, (_, i) =>
      tally(today - 9 + i, i >= 2 && i < 9 ? 100 : 1e9)
    )
    const past = pastOf(days, { ...of, day: today })
    expect(past.usual("spread_v1", 12)).toBe(10)
    expect(past.usual("spread_v1", 13)).toBeNull()
  })

  it("refuses days that other settings made, and one day twice", () => {
    const other = { ...tally(today - 1, 1), registry: "other" }
    expect(() => pastOf([other], { ...of, day: today })).toThrow(
      "was made by other variables or settings"
    )
    expect(() =>
      pastOf([tally(today - 1, 1), tally(today - 1, 2)], { ...of, day: today })
    ).toThrow("two tallies")
  })

  it("refuses days that counted every second, also those of silence and of empty books", () => {
    const before = registry.id.replace(`; counts ${COUNTING}`, "")
    expect(before).not.toBe(registry.id)
    const old = { ...tally(today - 1, 1), registry: before }
    expect(() => pastOf([old], { ...of, day: today })).toThrow("Make it again")
  })

  it("is read only once it is ready: ten minutes after midnight here", () => {
    const midnight = (today + 1) * DAY_MS
    const events = madeUpMarket({
      seed: 8,
      from: midnight + 540_000,
      seconds: 120,
    })
    const tallies = pastDay(
      registry,
      madeUpMarket({ seed: 9, from: midnight - DAY_MS + 60_000, seconds: 300 })
    )
    const seconds = createSeconds({
      registry,
      tallies: (asset) => tallies.filter((one) => one.asset === asset),
      closeOf: neverCloses,
    })
    const rows = events.flatMap((event) => seconds.hear(event))
    const at = seconds.columns.market.indexOf("bid_volume_v1")
    const known = rows.filter(
      ({ of, value }) => of === TICKER && value[at] !== null
    )
    expect(known[0]?.ts).toBe(midnight + 601_000)
  })
})
