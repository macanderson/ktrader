import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { fakeSockets } from "@ktrader/feeds/exchanges/fake-socket"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { parseManifest } from "../archive"
import { fileName, HOUR, manifestName, MINUTE, SECOND } from "../format"
import { folderFiles } from "../stores"
import { testClockSource, TRACKING } from "../testing/clock"
import {
  cleanFolders,
  only,
  packedLines,
  tempFolder,
  walLines,
} from "../testing/files"
import { ManualClock } from "../testing/manual-clock"
import { FAST_STREAM } from "./feed"
import { FastRecorder } from "./recorder"
import type { FastRecorderOptions } from "./recorder"
import { fastStore } from "./store"

const NOW = Date.UTC(2027, 0, 5, 17, 20)
const HOUR_17 = "2027-01-05T17"
const SPOT = "wss://ws-feed.exchange.coinbase.com"
const FUTURE = "wss://advanced-trade-ws.coinbase.com"

/** Like `until` of the test files, whose timer stands still here. */
const until = (check: () => boolean | Promise<boolean>, what: string) =>
  vi.waitFor(async () => {
    if (!(await check())) throw new Error(`Timed out: ${what}`)
  })

const running: FastRecorder[] = []
beforeEach(() => {
  // The socket's own timers. Files need the real ones.
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
    now: NOW,
  })
})
afterEach(async () => {
  vi.useRealTimers()
  for (const one of running.splice(0)) await one.stop()
  cleanFolders()
})

async function run(more: Partial<FastRecorderOptions> = {}) {
  const dir = join(tempFolder(), "fast")
  const shared = folderFiles(tempFolder())
  const clock = new ManualClock(NOW)
  const sockets = fakeSockets()
  const logs: string[] = []
  const recorder = await FastRecorder.start({
    dir,
    primary: fastStore(shared),
    second: null,
    copyFrom: null,
    minFreeBytes: 0,
    freeBytes: () => Promise.resolve(1e12),
    clock,
    random: () => 0.5,
    log: (_, message) => logs.push(message),
    WebSocket: sockets.WebSocket,
    ...more,
  })
  running.push(recorder)
  const alive = (url: string) => {
    const found = sockets.made.findLast((one) => one.url === url && !one.closed)
    if (!found) throw new Error(`no connection to ${url}`)
    return found
  }
  const book = (bid = "61000.10") => {
    alive(SPOT).emit("open")
    alive(SPOT).say({
      type: "snapshot",
      product_id: "BTC-USD",
      bids: [[bid, "1"]],
      asks: [["61000.20", "2"]],
    })
  }
  const trade = (trade_id: number) => {
    alive(SPOT).say({
      type: "match",
      product_id: "BTC-USD",
      trade_id,
      side: "buy",
      size: "0.1",
      price: "61000.10",
      time: new Date(clock.now() - 12).toISOString(),
    })
  }
  const lines = async (hour = HOUR_17) => {
    await recorder.settled()
    return walLines(join(dir, "wal", `${hour}.${FAST_STREAM}.ndjson`))
  }
  return {
    dir,
    shared,
    clock,
    sockets,
    logs,
    recorder,
    alive,
    book,
    trade,
    lines,
  }
}

describe("the recorder of the fast feeds", () => {
  it("writes our time and the exchange's time of quotes and trades", async () => {
    const test = await run()
    test.book()
    test.trade(5)
    const lines = await test.lines()
    expect(only(lines, "quote")).toEqual([
      {
        t: "quote",
        ts: null,
        seenTs: NOW,
        sentTs: null,
        venue: "coinbase",
        coin: "BTC",
        bid: 61000.1,
        bidQty: 1,
        ask: 61000.2,
        askQty: 2,
      },
    ])
    expect(only(lines, "print")).toEqual([
      {
        t: "print",
        ts: NOW - 12,
        tsUs: 0,
        seenTs: NOW,
        sentTs: null,
        venue: "coinbase",
        coin: "BTC",
        id: "5",
        price: 61000.1,
        qty: 0.1,
        taker: "sell",
      },
    ])
    expect(test.recorder.status().feeds).toEqual({
      "coinbase:BTC": NOW,
      "coinbase-derivatives:BTC": null,
    })
  })

  it("says how far the clock was off, and when each message arrived to the microsecond", async () => {
    const at = { now: () => NOW }
    const source = testClockSource(() => at.now())
    const test = await run({ clockSource: source.clockSource })
    at.now = () => test.clock.now()
    test.book()
    test.trade(5)
    const first = await test.lines()
    expect(first[1]).toMatchObject({ t: "clock", ...TRACKING, stepUs: null })
    for (const line of first)
      expect([line.t, line.seenUs]).toEqual([
        line.t,
        line.t === "quote" || line.t === "print" ? 321 : undefined,
      ])

    source.says = null
    source.stepUs = -250_000
    test.clock.advance(SECOND)
    await until(
      async () => only(await test.lines(), "clock").length === 2,
      "the line about the step"
    )
    expect(only(await test.lines(), "clock")[1]).toMatchObject({
      offsetUs: null,
      stepUs: -250_000,
    })

    test.clock.advance(HOUR)
    expect((await test.lines("2027-01-05T18"))[1]).toMatchObject({
      t: "clock",
      offsetUs: null,
      stepUs: 0,
    })
  })

  it("connects again after a loss, with a new book and a gap in between", async () => {
    const test = await run()
    test.book()
    const first = test.alive(SPOT)
    const other = test.alive(FUTURE)
    test.clock.advance(SECOND)
    first.closed = true
    first.emit("close")
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(test.alive(SPOT)).not.toBe(first)
    expect(test.alive(FUTURE)).toBe(other)
    test.book("60990.00")
    const lines = await test.lines()
    expect(only(lines, "gap").at(-1)).toMatchObject({
      cause: "lost connection",
      scope: "coinbase:BTC",
      fromTs: NOW,
    })
    expect(only(lines, "resume").at(-1)).toMatchObject({ toTs: NOW + SECOND })
    expect(only(lines, "quote").at(-1)).toMatchObject({ bid: 60990 })
  })

  it("writes nothing that waited here for long, and marks a gap", async () => {
    const test = await run()
    test.book()
    const first = test.alive(SPOT)
    first.say({
      type: "match",
      product_id: "BTC-USD",
      trade_id: 5,
      side: "buy",
      size: "0.1",
      price: "61000.10",
      time: new Date(NOW - 6 * SECOND).toISOString(),
    })
    expect(first.closed).toBe(true)
    const lines = await test.lines()
    expect(only(lines, "print")).toEqual([])
    expect(only(lines, "gap").at(-1)).toMatchObject({
      cause: "lost connection",
    })
  })

  it("marks trades that are missing", async () => {
    const test = await run()
    test.book()
    test.trade(5)
    test.trade(8)
    const lines = await test.lines()
    expect(only(lines, "gap").at(-1)).toMatchObject({ cause: "sequence gap" })
    expect(only(lines, "resume")).toHaveLength(2)
  })

  it("hangs up on a flood and comes back after a minute", async () => {
    const test = await run({ limits: { messages: 100 } })
    test.book()
    for (let id = 1; id <= 200; id++) test.trade(id)
    test.clock.advance(10 * SECOND)
    await until(
      () => test.recorder.status().paused === "flood",
      "the flood is seen"
    )
    expect(test.sockets.made.every(({ closed }) => closed)).toBe(true)
    test.clock.advance(MINUTE + SECOND)
    expect(test.recorder.status().paused).toBeNull()
    test.book()
    expect(only(await test.lines(), "gap").at(-1)).toMatchObject({
      cause: "flood",
    })
  })

  it("writes no more than its share in an hour, and goes on in the next one", async () => {
    const test = await run({ limits: { hourBytes: 5_000 } })
    test.book()
    for (let id = 1; id <= 50; id++) test.trade(id)
    test.clock.advance(SECOND)
    expect(test.recorder.status().paused).toBe("flood")
    test.clock.advance(41 * MINUTE)
    expect(test.recorder.status().paused).toBeNull()
  })

  it("stops when its folder is full, long before the recorder of Kalshi has to", async () => {
    const test = await run({ limits: { folderBytes: 2_000 } })
    test.book()
    expect(test.recorder.status().paused).toBeNull()
    writeFileSync(join(test.dir, "waits"), "x".repeat(3_000))
    test.clock.advance(10 * SECOND)
    await until(
      () => test.recorder.status().paused === "disk full",
      "the full folder is seen"
    )
    expect((await run({ minFreeBytes: 2e12 })).recorder.status().paused).toBe(
      "disk full"
    )
  })

  it("copies a finished hour into a folder and a manifest of its own", async () => {
    const test = await run()
    test.book()
    test.clock.advance(HOUR)
    await test.recorder.settled()
    const own = fastStore(test.shared)
    await until(
      async () => (await own.read(manifestName("2027-01-05"))) !== null,
      "the copy"
    )
    const name = fileName(FAST_STREAM, HOUR_17)
    expect(await test.shared.read(manifestName("2027-01-05"))).toBeNull()
    expect(await test.shared.read(name)).toBeNull()
    expect(await own.list("recordings/")).toContain(name)
    expect(
      only(packedLines((await own.read(name)) ?? new Uint8Array()), "quote")
    ).toHaveLength(1)
    const manifest = parseManifest(
      (await own.read(manifestName("2027-01-05"))) ?? ""
    )
    expect(manifest.files.map((file) => file.name)).toEqual([name])
  })

  it("has one minute's rates and no Kalshi code", async () => {
    const test = await run()
    test.book()
    test.trade(1)
    test.clock.advance(MINUTE)
    expect(test.recorder.status().lastMinute).toMatchObject({ messages: 2 })
    for (const file of ["main", "recorder", "feed"])
      expect(
        readFileSync(new URL(`./${file}.ts`, import.meta.url), "utf8")
      ).not.toContain("@ktrader/kalshi")
  })
})
