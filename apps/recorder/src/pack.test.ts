import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { HOUR, hourStart, writeLine } from "./format"
import type { Line } from "./format"
import { restartGapId } from "./journal"
import { packHour } from "./pack"
import { sha256 } from "./stores"
import { clockLine } from "./testing/clock"
import { cleanFolders, packedLines, tempFolder } from "./testing/files"

afterEach(cleanFolders)

const HOUR_NAME = "2026-12-28T23"
const T = hourStart(HOUR_NAME)
const stamp = (seenTs: number) => ({ ts: null, seenTs })
const kalshi = (seenTs: number, ts: number | null = seenTs - 3) => ({
  ts,
  seenTs,
  sentTs: ts,
  seq: 1,
})

async function pack(lines: readonly Line[], extra = "") {
  const dir = tempFolder()
  const source = join(dir, "hour.ndjson")
  const target = join(dir, "out", "hour.ndjson.gz")
  writeFileSync(source, lines.map(writeLine).join("") + extra)
  const packed = await packHour(source, target, HOUR_NAME)
  return { dir, source, target, packed, body: readFileSync(target) }
}

describe("packing an hour", () => {
  it("keeps every byte and says how big the file is and what its checksum is", async () => {
    const lines: Line[] = [
      {
        t: "follow",
        ...stamp(T + 1),
        ticker: "KXBTCD-A",
        openTs: T,
        closeTs: T + HOUR,
      },
      { t: "end", ...stamp(T + HOUR), lines: 1 },
    ]
    const { packed, body, source, dir } = await pack(lines)
    expect(packedLines(body)).toEqual(lines)
    expect(packed.bytes).toBe(body.length)
    expect(packed.sha256).toBe(sha256(body))
    // Written under another name first and then renamed: nothing half done is left.
    expect(readdirSync(join(dir, "out"))).toEqual(["hour.ndjson.gz"])
    expect(readFileSync(source, "utf8")).toBe(lines.map(writeLine).join(""))
  })

  it("counts the lines by kind and notes when the first and last arrived", async () => {
    const delta = (seenTs: number): Line => ({
      t: "delta",
      ...kalshi(seenTs),
      msg: { market_ticker: "KXBTCD-A", delta_fp: "1.00" },
    })
    const { packed } = await pack([
      {
        t: "follow",
        ...stamp(T + 1),
        ticker: "KXBTCD-A",
        openTs: T,
        closeTs: null,
      },
      {
        t: "snapshot",
        ...kalshi(T + 2),
        msg: { market_ticker: "KXBTCD-B" },
        src: "kalshi",
      },
      delta(T + 3),
      delta(T + 4),
      { t: "end", ...stamp(T + HOUR), lines: 4 },
    ])
    expect(packed.stats).toMatchObject({
      lines: 5,
      counts: { follow: 1, snapshot: 1, delta: 2, end: 1 },
      firstTs: T + 1,
      lastTs: T + HOUR,
      ended: true,
      markets: ["KXBTCD-A", "KXBTCD-B"],
    })
  })

  it("says how far the clock was off at worst, and nothing of a clock that no line speaks of", async () => {
    const { packed } = await pack([
      clockLine(T + 1),
      clockLine(T + 2, { offsetUs: -400, errorUs: 120, stepUs: 250_000 }),
      clockLine(T + 3, { offsetUs: 30, errorUs: 900 }),
      clockLine(T + 4, { offsetUs: null, errorUs: null, stepUs: null }),
    ])
    expect(packed.stats.counts.clock).toBe(4)
    expect(packed.stats.clock).toEqual({
      worstOffsetUs: -400,
      worstErrorUs: 900,
      unknown: 1,
      steps: 1,
    })
    const silent = await pack([clockLine(T + 1, { offsetUs: null })])
    expect(silent.packed.stats.clock).toEqual({
      worstOffsetUs: null,
      worstErrorUs: null,
      unknown: 1,
      steps: 0,
    })
    const old = await pack([{ t: "end", ...stamp(T + HOUR), lines: 0 }])
    expect(old.packed.stats.clock).toBeUndefined()
  })

  it("says so when an hour stops short", async () => {
    const { packed } = await pack([
      { t: "stop", ...stamp(T + 5), reason: "a test" },
    ])
    expect(packed.stats.ended).toBe(false)
  })

  it("lists every gap once, with its end when it ended", async () => {
    const { packed } = await pack([
      {
        t: "gap",
        ...stamp(T + 10),
        id: "a",
        cause: "lost connection",
        fromTs: T + 4,
      },
      {
        t: "gap",
        ...stamp(T + 11),
        id: "a",
        cause: "lost connection",
        fromTs: T + 4,
        carried: true,
      },
      { t: "resume", ...stamp(T + 900), id: "a", toTs: T + 900 },
      {
        t: "gap",
        ...stamp(T + 2_000),
        id: "b",
        cause: "book mismatch",
        fromTs: null,
        scope: "KXBTCD-A",
      },
    ])
    expect(packed.stats.gaps).toEqual([
      {
        id: "a",
        seenTs: T + 10,
        cause: "lost connection",
        fromTs: T + 4,
        toTs: T + 900,
      },
      {
        id: "b",
        seenTs: T + 2_000,
        cause: "book mismatch",
        fromTs: null,
        toTs: null,
        scope: "KXBTCD-A",
      },
    ])
  })

  it("ends a market's gap when the market is unfollowed", async () => {
    const gap = (id: string, scope: string): Line => ({
      t: "gap",
      ...stamp(T + 100),
      id,
      cause: "sequence gap",
      fromTs: T + 90,
      scope,
    })
    const { packed } = await pack([
      gap("a", "KXBTCD-A"),
      gap("b", "KXBTCD-B"),
      gap("c", "*"),
      { t: "unfollow", ...stamp(T + 500), ticker: "KXBTCD-A" },
    ])
    expect(packed.stats.gaps.map(({ id, toTs }) => [id, toTs])).toEqual([
      ["a", T + 500],
      ["b", null],
      ["c", null],
    ])
  })

  it("ends the gaps of the run before when the recorder starts again within the hour", async () => {
    const gap = (
      seenTs: number,
      id: string,
      cause: "restart" | "lost connection",
      fromTs: number,
      scope?: string
    ): Line => ({
      t: "gap",
      ...stamp(seenTs),
      id,
      cause,
      fromTs,
      ...(scope !== undefined && { scope }),
    })
    const ends = async (lines: Line[]) =>
      (await pack(lines)).packed.stats.gaps.map(({ id, toTs }) => [id, toTs])

    const from = T + 400
    expect(
      await ends([
        gap(T + 100, "a", "lost connection", T + 90),
        gap(T + 200, "b", "lost connection", T + 190, "kraken:BTC"),
        gap(T + 500, restartGapId(from), "restart", from),
        gap(T + 600, "c", "lost connection", T + 590),
        {
          t: "resume",
          ...stamp(T + 700),
          id: restartGapId(from),
          toTs: T + 700,
        },
      ])
    ).toEqual([
      ["a", T + 500],
      ["b", T + 500],
      [restartGapId(from), T + 700],
      ["c", null],
    ])
    // A stream that is made of parts restarts one part at a time.
    const id = restartGapId(from, "BTC")
    expect(
      await ends([
        gap(T + 100, "a", "lost connection", T + 90, "BTC"),
        gap(T + 100, "b", "lost connection", T + 90, "ETH"),
        gap(T + 500, id, "restart", from, "BTC"),
      ])
    ).toEqual([
      ["a", T + 500],
      ["b", null],
      [id, null],
    ])
    // A joined hour says `restart` where no shift was there. That ends no other gap.
    expect(
      await ends([
        gap(T + 100, "a", "lost connection", T + 90, "news"),
        gap(T + 500, "KXBTCD-500-all", "restart", from),
      ])
    ).toEqual([
      ["a", null],
      ["KXBTCD-500-all", null],
    ])
  })

  it("counts trades by market and by the day Kalshi stamped, each trade once", async () => {
    const trade = (id: string, ts: number, count: string): Line => ({
      t: "trade",
      ...kalshi(ts + 20, ts),
      msg: { trade_id: id, market_ticker: "KXBTCD-A", count_fp: count },
    })
    const midnight = T + HOUR
    const { packed } = await pack([
      trade("1", T + 5, "2.00"),
      trade("2", T + 6, "0.50"),
      // Sent again after a reconnect.
      trade("2", T + 6, "0.50"),
      // Stamped on the next day, though it arrived in this hour's file.
      trade("3", midnight, "1.00"),
      {
        t: "trade",
        ...kalshi(T + 9),
        msg: { trade_id: "4", market_ticker: "KXBTCD-B", count_fp: "7" },
      },
    ])
    expect(packed.stats.trades).toEqual({
      "KXBTCD-A": { "2026-12-28": [2, 250], "2026-12-29": [1, 100] },
      "KXBTCD-B": { "2026-12-28": [1, 700] },
    })
    expect(packed.stats.counts.trade).toBe(5)
  })

  it("notes the results that were announced", async () => {
    const news = (msg: Record<string, unknown>): Line => ({
      t: "market",
      ...kalshi(T + 5),
      msg,
      type: "market_lifecycle_v2",
    })
    const { packed } = await pack([
      news({
        event_type: "determined",
        market_ticker: "KXBTCD-A",
        result: "yes",
      }),
      news({ event_type: "settled", market_ticker: "KXBTCD-A", result: "yes" }),
      news({ event_type: "activated", market_ticker: "KXBTCD-B" }),
    ])
    expect(packed.stats.results).toEqual({ "KXBTCD-A": "yes" })
  })

  it("counts the seconds that have a reading of the index, by coin", async () => {
    const index = (coin: string, ts: number): Line => ({
      t: "index",
      ...kalshi(ts + 40, ts),
      msg: {},
      coin,
    })
    const { packed } = await pack([
      index("BTC", T + 1_000),
      index("BTC", T + 1_400),
      index("BTC", T + 2_000),
      index("ETH", T + 1_000),
    ])
    expect(packed.stats.indexSeconds).toEqual({ BTC: 2, ETH: 1 })
  })

  it("measures the longest silence of every exchange and coin", async () => {
    const spot = (venue: string, seenTs: number): Line => ({
      t: "spot",
      ts: seenTs - 9,
      seenTs,
      venue,
      coin: "BTC",
      bid: 1,
      ask: 2,
      last: null,
    })
    const { packed } = await pack([
      spot("kraken", T + 1_000),
      spot("kraken", T + 2_000),
      spot("kraken", T + 62_000),
      spot("bitstamp", T + 1_000),
      { t: "end", ...stamp(T + HOUR), lines: 4 },
    ])
    expect(packed.stats.spot).toEqual({
      "kraken:BTC": { lines: 3, longestQuietMs: HOUR - 62_000 },
      "bitstamp:BTC": { lines: 1, longestQuietMs: HOUR - 1_000 },
    })
  })

  it("keeps a damaged line as it is and counts it", async () => {
    const { packed, body } = await pack(
      [{ t: "stop", ...stamp(T + 5), reason: "a test" }],
      "this is not JSON\n"
    )
    expect(packed.stats.counts).toEqual({ stop: 1, unreadable: 1 })
    expect(body.length).toBe(packed.bytes)
  })

  it("leaves nothing behind when it fails", async () => {
    const dir = tempFolder()
    const target = join(dir, "out.gz")
    await expect(
      packHour(join(dir, "missing.ndjson"), target, HOUR_NAME)
    ).rejects.toThrow("ENOENT")
    expect(readdirSync(dir)).toEqual([])
  })
})
