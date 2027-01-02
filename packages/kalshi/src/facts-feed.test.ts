/** Every message here is made up, in the form of Kalshi's documentation. */
import { WHOLE_CENTS } from "@ktrader/core/ticks"
import { describe, expect, it } from "vitest"

import { createFactsFeed } from "./facts-feed"
import { marketFacts } from "./market-facts"
import { readFrame } from "./wire"

const OPEN = 1_893_456_000
const CLOSE = OPEN + 900
const A = "KXETH15M-MADEUP-A"
const B = "KXETH15M-MADEUP-B"
const EVENT = "KXETH15M-MADEUP"
/** When the messages arrived: after all that they say. A time far ahead of it would count as no time. */
const SEEN = (OPEN + 10_000_000) * 1_000

const message = (
  msg: object,
  sentTs: number | null = OPEN * 1_000,
  type = "market_lifecycle_v2"
) => ({ type, msg, sentTs })

const created = (
  ticker: string,
  {
    openTs = OPEN,
    closeTs = CLOSE,
    event = EVENT,
    strike = {},
    sentTs = OPEN * 1_000,
  }: {
    openTs?: number
    closeTs?: number
    event?: string
    strike?: object
    sentTs?: number | null
  } = {}
) =>
  message(
    {
      event_type: "created",
      market_ticker: ticker,
      open_ts: openTs,
      close_ts: closeTs,
      price_level_structure: "linear_cent",
      additional_metadata: {
        event_ticker: event,
        yes_sub_title: "Target Price: TBD",
        strike_type: "greater_or_equal",
        ...strike,
      },
    },
    sentTs
  )

const strikeOf = (ticker: string, strike: number, sentTs: number) =>
  message(
    {
      event_type: "metadata_updated",
      market_ticker: ticker,
      floor_strike: strike,
    },
    sentTs
  )

const determined = (ticker: string, result: string, sentTs: number) =>
  message({ event_type: "determined", market_ticker: ticker, result }, sentTs)

const AT_OPEN = OPEN * 1_000 + 500

const update = (ticker: string, fields: object, sentTs: number) =>
  message(
    { event_type: "metadata_updated", market_ticker: ticker, ...fields },
    sentTs
  )

const feesOf = (
  event: string,
  kind: string,
  multiplier: number,
  sentTs: number
) =>
  message(
    {
      event_ticker: event,
      fee_type_override: kind,
      fee_multiplier_override: multiplier,
    },
    sentTs,
    "event_fee_update"
  )

/** The facts of A after all of these. Null while there are none. */
const lastOfA = (news: readonly ReturnType<typeof message>[]) => {
  const feed = createFactsFeed()
  const heard = news.flatMap((one) => feed.hear(one, SEEN))
  return heard.findLast(({ ticker }) => ticker === A)?.facts ?? null
}

/** The contract that opens when A closes. */
const NEXT = created(B, {
  openTs: CLOSE,
  closeTs: CLOSE + 900,
  event: "KXETH15M-MADEUP2",
})

describe("the facts of a market from its lifecycle messages", () => {
  it("gives them when the market is listed, and again when the strike comes at the open", () => {
    const feed = createFactsFeed()
    const listedTs = OPEN * 1_000 - 60_000
    const listed = {
      ...{ ticker: A, kind: "updown" as const, openTs: OPEN * 1_000 },
      ...{ closeTs: CLOSE * 1_000, floorStrike: null, capStrike: null },
      ...{ floorInclusive: true, bands: WHOLE_CENTS },
      fees: { kind: "quadratic", multiplier: 1 },
    } as const
    expect(feed.hear(created(A, { sentTs: listedTs }), SEEN)).toEqual([
      {
        ...{ type: "facts", ticker: A, ts: listedTs, seenTs: SEEN },
        facts: marketFacts(listed, { listedTs }),
      },
    ])
    expect(feed.hear(strikeOf(A, 3_000.5, AT_OPEN), SEEN)).toEqual([
      {
        ...{ type: "facts", ticker: A, ts: AT_OPEN, seenTs: SEEN },
        facts: marketFacts(
          { ...listed, floorStrike: 3_000.5 },
          { listedTs, event: [{ floorStrike: 3_000.5, capStrike: null }] }
        ),
      },
    ])
  })

  it("takes Kalshi's `ts_ms` before the time of sending", () => {
    const news = created(A)
    const [event] = createFactsFeed().hear(
      { ...news, msg: { ...news.msg, ts_ms: 5 } },
      SEEN
    )
    expect(event?.ts).toBe(5)
  })

  it("gives no event for a message without a time of Kalshi's, and never dates one by its arrival", () => {
    const feed = createFactsFeed()
    expect(feed.hear(created(A, { sentTs: null }), SEEN)).toEqual([])
    // What it said is kept, and comes with the next message that has a time.
    const [event] = feed.hear(strikeOf(A, 3_000, AT_OPEN), SEEN)
    expect(event).toMatchObject({
      ts: AT_OPEN,
      facts: { openTs: OPEN * 1_000, floorStrike: 3_000, listedTs: null },
    })
  })

  it("says nothing twice, and takes what came late for what it was", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    feed.hear(strikeOf(A, 3_000, AT_OPEN), SEEN)
    expect(feed.hear(strikeOf(A, 3_000, AT_OPEN), SEEN)).toEqual([])
    expect(feed.hear(created(A), SEEN)).toEqual([])
    // Said before the strike that is known, and come after it.
    expect(feed.hear(strikeOf(A, 2_000, AT_OPEN - 1), SEEN)).toEqual([])
    for (const kind of ["activated", "deactivated", "settled"]) {
      const news = { event_type: kind, market_ticker: A }
      expect(feed.hear(message(news, AT_OPEN + 1), SEEN)).toEqual([])
    }

    const turned = createFactsFeed()
    expect(turned.hear(strikeOf(A, 3_000, AT_OPEN), SEEN)).toEqual([])
    const [event] = turned.hear(created(A), SEEN)
    // Nobody had all of this before the later of the two.
    expect(event).toMatchObject({ ts: AT_OPEN, facts: { floorStrike: 3_000 } })
  })

  it("keeps the exact number of a strike when only the words come again", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    feed.hear(strikeOf(A, 3_000.25, AT_OPEN), SEEN)
    const words = message(
      {
        event_type: "metadata_updated",
        market_ticker: A,
        yes_sub_title: "Target Price: $3,000.25",
      },
      AT_OPEN + 1
    )
    expect(feed.hear(words, SEEN)).toEqual([])
  })

  it("moves the close when Kalshi says so", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    const moved = message(
      {
        event_type: "close_date_updated",
        market_ticker: A,
        close_ts: CLOSE + 60,
      },
      AT_OPEN
    )
    expect(feed.hear(moved, SEEN)[0]?.facts.closeTs).toBe((CLOSE + 60) * 1_000)
  })

  it("says how the contract before ended once Kalshi has said it, early or late", () => {
    const next = created(B, {
      openTs: CLOSE,
      closeTs: CLOSE + 900,
      event: "KXETH15M-MADEUP2",
    })
    const early = createFactsFeed()
    early.hear(created(A), SEEN)
    early.hear(determined(A, "no", CLOSE * 1_000 + 5_000), SEEN)
    expect(early.hear(next, SEEN)[0]?.facts.before).toBe("no")

    const late = createFactsFeed()
    late.hear(created(A), SEEN)
    expect(late.hear(next, SEEN)[0]?.facts.before).toBeNull()
    const events = late.hear(determined(A, "yes", CLOSE * 1_000 + 5_000), SEEN)
    expect(events).toMatchObject([
      { ticker: B, ts: CLOSE * 1_000 + 5_000, facts: { before: "yes" } },
    ])
    // A result between yes and no is the result of neither side.
    const between = createFactsFeed()
    between.hear(created(A), SEEN)
    between.hear(determined(A, "scalar", CLOSE * 1_000), SEEN)
    expect(between.hear(next, SEEN)[0]?.facts.before).toBeNull()
  })

  it("takes the fees of an event while it has its own", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    const fees = (kind: string | null, multiplier: number | null, ts: number) =>
      message(
        {
          event_ticker: EVENT,
          fee_type_override: kind,
          fee_multiplier_override: multiplier,
        },
        ts,
        "event_fee_update"
      )
    const heard = (news: ReturnType<typeof fees>) =>
      feed.hear(news, SEEN).map(({ facts }) => facts.fees)
    const own = { kind: "quadratic_with_maker_fees", multiplier: 0.5 } as const
    expect(heard(fees(own.kind, own.multiplier, AT_OPEN))).toEqual([own])
    expect(heard(fees(null, null, AT_OPEN - 1))).toEqual([])
    expect(heard(fees(null, null, AT_OPEN + 1))).toEqual([
      { kind: "quadratic", multiplier: 1 },
    ])
  })

  it("has none of a market that was not listed here, or of a series that is not ours", () => {
    const feed = createFactsFeed()
    expect(feed.hear(strikeOf(A, 3_000, AT_OPEN), SEEN)).toEqual([])
    expect(feed.hear(created("KXNOBODY-MADEUP-A"), SEEN)).toEqual([])
    expect(feed.held.markets).toBe(1)
  })

  it("passes over what cannot be read", () => {
    const feed = createFactsFeed()
    for (const msg of [null, "words", {}, { event_type: "created" }])
      expect(feed.hear({ ...created(A), msg }, SEEN)).toEqual([])
    const broken = created(A, { strike: { floor_strike: "much" } })
    expect(feed.hear(broken, SEEN)).toEqual([])
    expect(feed.hear(strikeOf(A, 3_000, AT_OPEN), SEEN)).toHaveLength(1)
  })

  it("forgets closed markets, after the next contract has its result", () => {
    const feed = createFactsFeed()
    for (let i = 0; i < 200; i++) {
      const openTs = OPEN + i * 900
      const sentTs = openTs * 1_000
      const [event] = feed.hear(
        created(`KXETH15M-MADEUP-${i}`, {
          openTs,
          closeTs: openTs + 900,
          event: `KXETH15M-MADEUP${i}`,
          sentTs,
        }),
        SEEN
      )
      if (i > 0) expect(event?.facts.before).toBe("yes")
      feed.hear(
        determined(`KXETH15M-MADEUP-${i}`, "yes", sentTs + 900_000),
        SEEN
      )
      expect(feed.held.markets).toBeLessThanOrEqual(6)
    }
  })

  it("reads a message as the lake keeps it, byte for byte", () => {
    const body = JSON.stringify({
      type: "market_lifecycle_v2",
      sid: 1,
      seq: 2,
      sending_ts_ms: AT_OPEN,
      msg: created(A).msg,
    })
    expect(createFactsFeed().hear(readFrame(body), SEEN)).toEqual(
      createFactsFeed().hear(created(A, { sentTs: AT_OPEN }), SEEN)
    )
  })
})

describe("what a review found", () => {
  it.each([
    ["its words", { yes_sub_title: "Target Price: $3,000.50" }],
    ["a strike in full", { custom_strike: { floor_strike: "3000.5" } }],
  ])("takes a new number over %s of before", (_, before) => {
    const facts = lastOfA([
      created(A),
      update(A, { floor_strike: 3_000.5, ...before }, AT_OPEN),
      update(A, { floor_strike: 3_010.5 }, AT_OPEN + 1),
    ])
    expect(facts?.floorStrike).toBe(3_010.5)
  })

  it.each([
    ["its words", { yes_sub_title: "Target Price: $3,000.50" }],
    ["a strike in full", { custom_strike: { floor_strike: "3000.5" } }],
  ])("takes %s over a wrong number of the same message", (_, rest) => {
    const both = update(A, { floor_strike: 0.300_05, ...rest }, AT_OPEN)
    expect(lastOfA([created(A), both])?.floorStrike).toBe(3_000.5)
  })

  it("keeps the words of a contract that gets a cap later", () => {
    const facts = lastOfA([
      created(A),
      update(A, { yes_sub_title: "Target Price: $3,000.25" }, AT_OPEN),
      update(A, { cap_strike: 4_000 }, AT_OPEN + 1),
    ])
    expect(facts).toMatchObject({ floorStrike: 3_000.25, capStrike: 4_000 })
  })

  describe("of a coin with more decimals than Kalshi's number holds", () => {
    const COIN = "KXDOGE15M-MADEUP-A"
    const number = { floor_strike: 0.061_234 }
    const words = { yes_sub_title: "Target Price: $0.0612349" }
    const full = { custom_strike: { floor_strike: "0.0612349" } }
    /** The strikes that were told, of these messages one after the other. */
    const strikesOf = (...said: object[]) => {
      const feed = createFactsFeed()
      return [
        created(COIN, { event: "KXDOGE15M-MADEUP" }),
        ...said.map((fields, i) => update(COIN, fields, AT_OPEN + i)),
      ].flatMap((one) =>
        feed.hear(one, SEEN).map(({ facts }) => facts.floorStrike)
      )
    }

    it.each([
      ["words", words],
      ["full strike", full],
    ])("keeps the %s beside the same number, in any order", (_, exact) => {
      for (const said of [
        [{ ...number, ...exact }],
        [exact, number],
        [number, exact],
        [exact, number, number],
      ])
        // The cap asks for the facts once more: they have to be there still.
        expect(strikesOf(...said, { cap_strike: 1 })).toEqual([
          null,
          ...[0.061_234_9, 0.061_234_9],
        ])
    })

    it("has no facts while the strike is known only cut short", () => {
      expect(strikesOf(number)).toEqual([null])
      // The words of before are of another strike.
      const moved = { floor_strike: 0.071_234 }
      expect(strikesOf(words, moved, { cap_strike: 1 })).toEqual([
        null,
        0.061_234_9,
      ])
    })
  })

  it.each([
    ["close", "close_date_updated"],
    ["prices", "price_level_structure_updated"],
  ])("has no facts after a new %s that cannot be read", (_, kind) => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    const unreadable = { event_type: kind, market_ticker: A }
    expect(feed.hear(message(unreadable, AT_OPEN), SEEN)).toEqual([])
    expect(feed.hear(strikeOf(A, 3_000, AT_OPEN + 1), SEEN)).toEqual([])
    const again = { close_ts: CLOSE, price_level_structure: "linear_cent" }
    const readable = message({ ...unreadable, ...again }, AT_OPEN + 2)
    expect(feed.hear(readable, SEEN)).toHaveLength(1)
  })

  it("gives no facts while an event's fees are of a kind that nobody knows", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    feed.hear(feesOf(EVENT, "flat", 2, AT_OPEN), SEEN)
    const odd = feesOf(EVENT, "unheard_of", 1, AT_OPEN + 1)
    expect(feed.hear(odd, SEEN)).toEqual([])
    expect(feed.hear(strikeOf(A, 3_000, AT_OPEN + 2), SEEN)).toEqual([])
    const [event] = feed.hear(feesOf(EVENT, "flat", 3, AT_OPEN + 3), SEEN)
    expect(event?.facts).toMatchObject({
      floorStrike: 3_000,
      fees: { kind: "flat", multiplier: 3 },
    })
  })

  it("does not say the strikes of an event of more than one market, which it may have heard in part", () => {
    for (const series of ["KXBTCD", "KXBTC"]) {
      const feed = createFactsFeed()
      const rung = (name: string, floor: number) =>
        created(`${series}-MADEUP-${name}`, {
          event: `${series}-MADEUP`,
          strike: { strike_type: "greater", floor_strike: floor },
        })
      const heard = [rung("A", 100), rung("B", 200)].flatMap((one) =>
        feed.hear(one, SEEN)
      )
      // Each is told of itself alone, once.
      expect(heard.map(({ facts }) => facts.eventStrikes)).toEqual([null, null])
    }
    const facts = lastOfA([created(A), strikeOf(A, 3_000, AT_OPEN)])
    expect(facts?.eventStrikes).toEqual([3_000])
  })

  const closed = CLOSE * 1_000 + 5_000
  const moved = message(
    {
      event_type: "close_date_updated",
      market_ticker: A,
      close_ts: CLOSE - 60,
    },
    closed + 1
  )
  it.each([
    ["corrected", determined(A, "no", closed + 1), "no"],
    ["turned to a value in between", determined(A, "scalar", closed + 1), null],
    ["of a market whose close has moved", moved, null],
  ])("takes back a result that is %s", (_, after, before) => {
    const [listed, result] = [created(A), determined(A, "yes", closed)]
    for (const order of [
      [listed, result, after],
      [listed, after, result],
    ]) {
      const feed = createFactsFeed()
      const heard = [NEXT, ...order].flatMap((one) => feed.hear(one, SEEN))
      const next = heard.findLast(({ ticker }) => ticker === B)
      expect(next?.facts.before).toBe(before)
    }
  })

  it("counts only the times of the series that it follows, and none that is far ahead", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    const far = SEEN + 365 * 86_400_000
    feed.hear(created("KXNOBODY-MADEUP-A", { sentTs: far }), SEEN)
    feed.hear(strikeOf(A, 3_000, far), SEEN)
    const [event] = feed.hear(update(A, { cap_strike: 4_000 }, AT_OPEN), SEEN)
    expect(event).toMatchObject({ ts: AT_OPEN })
    expect(feed.held.markets).toBe(1)
    expect(feed.untimed).toBe(1)
    feed.hear(created(B, { sentTs: null }), SEEN)
    expect(feed.untimed).toBe(2)
    // A little ahead is a clock that is a little off.
    const near = feed.hear(strikeOf(A, 3_001, AT_OPEN + 1), AT_OPEN - 59_000)
    expect(near).toHaveLength(1)
    expect(feed.untimed).toBe(2)
  })

  it("gives no facts while it does not know the prices that the market can trade at", () => {
    const deci = [{ start: "0.0000", end: "1.0000", step: "0.0010" }]
    const tenths = [{ from: 10, to: 9_990, step: 10 }]
    const structure = (fields: object, sentTs: number) =>
      message(
        {
          event_type: "price_level_structure_updated",
          market_ticker: A,
          ...fields,
        },
        sentTs
      )
    const listed = created(A)
    const tapered = {
      ...listed,
      msg: { ...listed.msg, price_level_structure: "deci_cent" },
    }
    const feed = createFactsFeed()
    expect(feed.hear(tapered, SEEN)).toEqual([])
    const both = { price_level_structure: "deci_cent", price_ranges: deci }
    const [known] = feed.hear(structure(both, AT_OPEN), SEEN)
    expect(known?.facts.bands).toEqual(tenths)
    // Another ladder, of which only the name came.
    const name = { price_level_structure: "tapered_deci_cent" }
    expect(feed.hear(structure(name, AT_OPEN + 1), SEEN)).toEqual([])
    const ranged = { ...listed, msg: { ...tapered.msg, price_ranges: deci } }
    const [event] = createFactsFeed().hear(ranged, SEEN)
    expect(event?.facts.bands).toEqual(tenths)
  })

  it("gives no facts of a market of before a break until it is listed again", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    feed.hear(created("KXBTC15M-MADEUP-A", { event: "KXBTC15M-M" }), SEEN)
    feed.hear(determined(A, "yes", CLOSE * 1_000), SEEN)
    feed.hear(feesOf("KXETH15M-MADEUP2", "flat", 2, AT_OPEN), SEEN)
    expect(feed.lose(new Set(["KXETH15M"]))).toEqual([A])
    expect(feed.held).toMatchObject({ markets: 1, results: 0 })
    expect(feed.hear(strikeOf(A, 3_000, CLOSE * 1_000), SEEN)).toEqual([])
    // A fee of before may have changed unheard: no facts until Kalshi says it again.
    expect(feed.hear(NEXT, SEEN)).toEqual([])
    const fees = feesOf("KXETH15M-MADEUP2", "flat", 2, CLOSE * 1_000)
    expect(feed.hear(fees, SEEN)[0]?.facts.before).toBeNull()
    expect(feed.hear(created(A), SEEN)).toHaveLength(1)
    expect(feed.lose()).toHaveLength(3)
    expect(feed.held.markets).toBe(0)
  })

  it("keeps a market for an hour after its close, and then nothing of it", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    feed.hear(feesOf(EVENT, "flat", 2, AT_OPEN), SEEN)
    feed.hear(determined(A, "yes", CLOSE * 1_000), SEEN)
    /** Any message of the same series moves its time on. */
    const tick = (minutes: number) => {
      const news = { event_type: "activated", market_ticker: A }
      feed.hear(message(news, (CLOSE + minutes * 60) * 1_000), SEEN)
    }
    tick(50)
    expect(feed.hear(NEXT, SEEN)[0]?.facts.before).toBe("yes")
    expect(feed.held).toEqual({ markets: 2, events: 2, results: 1, fees: 1 })
    tick(62)
    expect(feed.held).toEqual({ markets: 1, events: 1, results: 0, fees: 0 })
  })

  it("remembers the fees of only so many events that have no market", () => {
    const feed = createFactsFeed()
    feed.hear(created(A), SEEN)
    feed.hear(feesOf(EVENT, "flat", 2, AT_OPEN), SEEN)
    for (let i = 0; i < 1_100; i++)
      feed.hear(feesOf(`KXETH15M-MADEUP${i}`, "flat", 2, AT_OPEN), SEEN)
    expect(feed.held.fees).toBe(1_000)
    // The one with a market is not given up for them.
    const [event] = feed.hear(strikeOf(A, 3_000, AT_OPEN + 1), SEEN)
    expect(event?.facts.fees).toEqual({ kind: "flat", multiplier: 2 })
  })

  it("says how the contract before ended of up-or-down contracts alone", () => {
    const feed = createFactsFeed()
    const level = (name: string, openTs: number) =>
      created(`KXBTCD-MADEUP-${name}`, {
        ...{ openTs, closeTs: openTs + 900, event: `KXBTCD-${name}` },
        strike: { floor_strike: 100 },
      })
    feed.hear(level("A", OPEN), SEEN)
    feed.hear(determined("KXBTCD-MADEUP-A", "yes", CLOSE * 1_000), SEEN)
    const [event] = feed.hear(level("B", CLOSE), SEEN)
    expect(event?.facts.before).toBeNull()
  })

  it("keeps the time of the first listing, whichever comes first", () => {
    const [first, second] = [AT_OPEN - 1_000, AT_OPEN]
    for (const order of [
      [first, second],
      [second, first],
    ]) {
      const facts = lastOfA(order.map((sentTs) => created(A, { sentTs })))
      expect(facts?.listedTs).toBe(first)
    }
  })
})
