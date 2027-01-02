/** Every row here is made up. `facts-parity.test.ts` compares a whole quarter of an hour with the bot. */
import type { MarketEvent } from "@ktrader/core/variables/events"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import { createLakeReader } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { LISTED_AHEAD_MS } from "./lake-facts"
import { ended, listed, strikeSaid } from "./made-up-news"
import type { News } from "./made-up-hour"

const [OWN, NEXT] = ["KXETH15M-30JAN021215-15", "KXETH15M-30JAN021230-30"]
const AT = (closeOf(OWN) ?? 0) - LISTED_AHEAD_MS

const rowOf = (seenTs: number, node: string, own: object): LakeRow => ({
  ...{ recv_ns: `${seenTs}000001`, node, src_line: 1 },
  src_key: `tape/v1/node=${node}/stream=life/1.tsv.zst`,
  ...{ table: "life", ts_ms: "0", sent_ms: "0", extra: "{}" },
  ...own,
})
const said = ({ kind, msg, seenTs }: News, seq: number, node = "a"): LakeRow =>
  rowOf(seenTs, node, {
    ticker: msg.market_ticker,
    body: JSON.stringify({
      ...{ type: kind, sid: 7, seq, sending_ts_ms: seenTs - 5, msg },
    }),
  })
const noted = (event: string, seenTs: number, node = "a", seq?: number) =>
  rowOf(seenTs, node, {
    ...{ table: "notes", event, stream: "life" },
    body: JSON.stringify({ type: "tape", event, sid: 7, seq }),
  })

const read = (rows: readonly LakeRow[]): MarketEvent[] => {
  const reader = createLakeReader()
  return rows.flatMap((row) => reader(row))
}
/** What the events say, in short. */
const told = (rows: readonly LakeRow[]) =>
  read(rows).map((event) =>
    event.type === "facts"
      ? `${event.ticker.slice(-2)} ${event.facts.floorStrike}`
      : event.type === "gap"
        ? `${event.stream} gone ${event.tickers?.map((one) => one.slice(-2)).join()}`
        : event.type
  )

const first = said(listed(OWN, AT), 1)
const strike = said(strikeSaid(OWN, 50_010, AT + 1_000), 2)
const next = (seq: number, at = AT + 9_000, node = "a") =>
  said(listed(NEXT, at), seq, node)

describe("the life of a contract out of the lake", () => {
  it("is dated by Kalshi and by the arrival", () => {
    expect(read([first, strike])).toMatchObject([
      { type: "facts", ticker: OWN, ts: AT - 5, seenTs: AT },
      { type: "facts", ticker: OWN, ts: AT + 995, seenTs: AT + 1_000 },
    ])
    expect(told([first, strike])).toEqual(["15 null", "15 50010"])
  })

  it.each(["disconnected", "connected", "subscribed"])(
    "is unknown after the line was %s, and only once",
    (event) => {
      const rows = [first, strike, noted(event, AT + 2_000)]
      expect(told(rows)).toEqual(["15 null", "15 50010", "facts gone 15"])
      expect(told([...rows, noted(event, AT + 3_000)])).toHaveLength(3)
      // A strike alone says nothing of a contract whose listing nobody knows any more.
      const late = said(strikeSaid(OWN, 50_020, AT + 4_000), 1)
      expect(told([...rows, late])).toHaveLength(3)
    }
  )

  it("is unknown after a hole, and what the message said that showed it is known", () => {
    const gap = noted("gap", AT + 9_001, "a", 5)
    expect(told([first, strike, next(5), gap])).toEqual([
      ...["15 null", "15 50010", "30 null"],
      "facts gone 15,30",
      "30 null",
    ])
    // Another market showed it. Its row is not among those of this series.
    expect(told([first, strike, next(3), gap]).slice(3)).toEqual([
      "facts gone 15,30",
    ])
  })

  it("is unknown once the other machine goes on, by a message or by a note", () => {
    expect(told([first, strike, next(3, AT + 9_000, "b")])).toEqual([
      ...["15 null", "15 50010", "facts gone 15", "30 null"],
    ])
    expect(told([first, noted("unreadable", AT + 9_000, "b")])).toEqual([
      ...["15 null", "facts gone 15"],
    ])
    // The books of another stream come from a machine of their own.
    const books = {
      ...noted("connected", AT + 9_000, "b"),
      stream: "books-07",
    }
    expect(told([first, books])).toEqual(["15 null"])
  })

  it("passes on what one contract says of another", () => {
    const rows = [first, next(2), said(ended(OWN, "no", AT + 10_000), 3)]
    expect(read(rows).at(-1)).toMatchObject({
      ...{ type: "facts", ticker: NEXT, facts: { before: "no" } },
    })
  })
})
