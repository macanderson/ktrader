import { describe, expect, it } from "vitest"

import type { AgeRecord } from "@ktrader/core/records/event-ages"
import type { MarketEvent } from "@ktrader/core/variables/events"

import { EventAges } from "./event-ages"

const HOUR = 3_600_000
const T = Date.UTC(2030, 0, 2)
const TICKER = "KXS-30JAN020100-00"

const change = (seenMs: number, ageMs: number): MarketEvent => ({
  type: "change",
  ticker: TICKER,
  ts: T + seenMs - ageMs,
  side: "bid",
  price: 5_000,
  delta: 100,
  seenTs: T + seenMs,
})

const print = (seenMs: number, block: boolean): MarketEvent => ({
  type: "print",
  print: {
    id: `p${seenMs}`,
    ticker: TICKER,
    ts: T + seenMs - 2_000,
    price: 5_000,
    qty: 100,
    taker: "yes",
    block,
  },
  seenTs: T + seenMs,
})

function heard(events: MarketEvent[], stopMs: number): AgeRecord[] {
  const records: AgeRecord[] = []
  const ages = new EventAges("w", (record) => records.push(record))
  for (const event of events) ages.hear(event)
  ages.stop(T + stopMs)
  return records
}

const rows = (record: AgeRecord | undefined) =>
  record?.rows.map(({ series, stream, events, gap, spoiled }) => ({
    series,
    stream,
    events,
    gap,
    spoiled: spoiled[0],
  }))

describe("the ages of the events that the bot hears", () => {
  it("counts changes, trades and the index, each by its series", () => {
    const records = heard(
      [
        // Both series are watched from the first second.
        change(1, 0),
        { type: "index", index: "IDX", ts: T, value: 1, seenTs: T + 2 },
        change(10_100, 400),
        print(20_100, false),
        print(30_100, true),
        {
          type: "index",
          index: "IDX",
          ts: T + 39_000,
          value: 1,
          seenTs: T + 40_100,
        },
      ],
      HOUR
    )
    expect(records).toHaveLength(1)
    expect(rows(records[0])).toEqual([
      { series: "KXS", stream: "book", events: 2, gap: false, spoiled: 1 },
      { series: "KXS", stream: "trades", events: 1, gap: false, spoiled: 2 },
      { series: "IDX", stream: "index", events: 2, gap: false, spoiled: 1 },
    ])
  })

  it("gives one record an hour", () => {
    const records = heard(
      [change(10, 0), change(HOUR + 10, 0), change(2 * HOUR + 10, 0)],
      2 * HOUR + 5_000
    )
    expect(records.map(({ hourTs }) => hourTs)).toEqual([
      T,
      T + HOUR,
      T + 2 * HOUR,
    ])
  })

  it("marks a gap until a whole book and until the trades are complete", () => {
    const at = (seenMs: number) => ({ seenTs: T + seenMs })
    const gaps = (closing: MarketEvent[]) =>
      heard(
        [
          change(10, 0),
          { type: "gap", stream: "book", tickers: null, ...at(20) },
          { type: "gap", stream: "trades", tickers: [TICKER], ...at(20) },
          ...closing,
        ],
        HOUR + 5_000
      ).map((record) => rows(record)?.map(({ gap }) => gap))
    expect(gaps([])).toEqual([
      [true, true],
      [true, true],
    ])
    expect(
      gaps([
        {
          type: "book",
          ticker: TICKER,
          ts: null,
          bids: [],
          asks: [],
          ...at(30),
        },
        { type: "complete", tickers: null, ...at(30) },
      ])
    ).toEqual([
      [true, true],
      [false, false],
    ])
  })

  it("forgets a market that ended", () => {
    const records = heard(
      [change(10, 0), { type: "end", ticker: TICKER, seenTs: T + 20 }],
      3 * HOUR
    )
    expect(records.map(({ hourTs }) => hourTs)).toEqual([T])
  })
})
