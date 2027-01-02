/** Every message here is made up, in the form of Kalshi's documentation. */
import { WHOLE_CENTS } from "@ktrader/core/ticks"
import { describe, expect, it } from "vitest"

import { createFactsFeed } from "./facts-feed"
import type { FactsEvent } from "./facts-feed"
import { marketFacts } from "./market-facts"
import { readFrame } from "./wire"

const OPEN = 1_893_456_000
const CLOSE = OPEN + 900
const A = "KXETH15M-MADEUP-A"
const B = "KXETH15M-MADEUP-B"
const EVENT = "KXETH15M-MADEUP"
const SEEN = 7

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

  it("gives every market of an event the strikes of all of them", () => {
    const feed = createFactsFeed()
    const rung = (ticker: string, floor: number, sentTs: number) =>
      created(ticker, {
        ...{ event: "KXBTCD-MADEUP", sentTs },
        strike: { strike_type: "greater", floor_strike: floor },
      })
    const strikes = (events: FactsEvent[]) =>
      events.map(({ ticker, facts }) => [ticker, facts.eventStrikes])
    const [low, high] = ["KXBTCD-MADEUP-LOW", "KXBTCD-MADEUP-HIGH"]
    expect(strikes(feed.hear(rung(high, 200, 1), SEEN))).toEqual([
      [high, [200]],
    ])
    expect(strikes(feed.hear(rung(low, 100, 2), SEEN))).toEqual([
      [low, [100, 200]],
      [high, [100, 200]],
    ])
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
    expect(feed.size).toBe(1)
  })

  it("passes over what cannot be read", () => {
    const feed = createFactsFeed()
    for (const msg of [null, "words", {}, { event_type: "created" }])
      expect(feed.hear({ ...created(A), msg }, SEEN)).toEqual([])
    const broken = created(A, { strike: { floor_strike: "much" } })
    expect(feed.hear(broken, SEEN)).toEqual([])
    const odd = message(
      { event_ticker: EVENT, fee_type_override: "unheard_of" },
      AT_OPEN,
      "event_fee_update"
    )
    expect(feed.hear(odd, SEEN)).toEqual([])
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
      expect(feed.size).toBeLessThanOrEqual(6)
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
