import { afterEach, describe, expect, it } from "vitest"

import { INDEX_IDS, INDEX_STREAM } from "./families"
import type { Line } from "./format"
import { IndexFeed } from "./index-feed"
import { restartGapId } from "./journal"
import { FAST, NOON, startExchange } from "./testing/exchange"
import type { TestExchange } from "./testing/exchange"
import { only, until } from "./testing/files"

/** Long waits where a test jumps the clock, so that the jump does not look like a dead connection. */
const PATIENT = { ...FAST, silenceMs: 120_000, answerMs: 60_000 }

interface Running extends TestExchange {
  feed: IndexFeed
  lines: Line[]
  logs: string[]
  subscribed(): unknown[]
}

const stop: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const one of stop.splice(0)) await one()
})

async function run(
  options: {
    ids?: Record<string, string>
    notAllowed?: string[]
    lastSeenTs?: number | null
    before?: (test: TestExchange) => void
  } = {}
): Promise<Running> {
  const test = await startExchange(NOON, { notAllowed: options.notAllowed })
  options.before?.(test)
  const lines: Line[] = []
  const logs: string[] = []
  const feed = new IndexFeed({
    credentials: test.exchange.credentials,
    url: test.exchange.hosts.socket,
    ids: options.ids ?? INDEX_IDS,
    write: (stream, line) => {
      expect(stream).toBe(INDEX_STREAM)
      lines.push(line)
    },
    now: test.clock.now,
    log: (_, message) => logs.push(message),
    timing: PATIENT,
  })
  feed.start(options.lastSeenTs ?? null)
  const timer = setInterval(() => {
    feed.tick()
  }, 10)
  stop.push(async () => {
    clearInterval(timer)
    feed.stop()
    await test.exchange.stop()
  })
  return {
    ...test,
    feed,
    lines,
    logs,
    subscribed: () =>
      test.exchange.commands
        .filter(({ cmd }) => cmd === "subscribe")
        .map(({ params }) => (params as { index_ids?: unknown }).index_ids),
  }
}

const accepted = (test: Running): Promise<void> =>
  until(() => test.exchange.commands.length > 0, "the subscription").then(
    () => new Promise((resolve) => setTimeout(resolve, 30))
  )

describe("recording the official index", () => {
  it("asks Kalshi for the index of every coin by name", async () => {
    const test = await run()
    await accepted(test)
    expect(test.subscribed()).toEqual([Object.values(INDEX_IDS)])
  })

  it("writes every reading with the time of the index, the time Kalshi sent it and the time it arrived", async () => {
    const test = await run()
    await accepted(test)
    const at = test.clock.now() - 400
    test.exchange.index(64_000.25, at)
    test.exchange.index(3_100.5, at + 1, "ETHUSD_RTI")
    test.exchange.index(64_001, at + 1_000)
    await until(() => only(test.lines, "index").length === 3, "the readings")

    const readings = only(test.lines, "index")
    expect(readings.map(({ coin, ts }) => [coin, ts])).toEqual([
      ["BTC", at],
      ["ETH", at + 1],
      ["BTC", at + 1_000],
    ])
    const [first] = readings
    // Kept as Kalshi sent it: the value is inside a string of JSON.
    expect(first?.msg.index_id).toBe("BRTI")
    expect(JSON.parse(String(first?.msg.data))).toMatchObject({
      id: "BRTI",
      time: at,
      value: "64000.25",
    })
    expect(first?.sentTs).toBeGreaterThan(at)
    expect(first?.seenTs).toBeGreaterThanOrEqual(first?.sentTs ?? Infinity)
    expect(readings.map(({ seq }) => seq)).toEqual([1, 2, 3])
  })

  it("keeps a reading whose name it does not know, under that name", async () => {
    const test = await run()
    await accepted(test)
    test.exchange.index(0.31, test.clock.now(), "TONUSD_RTI", 2, "BRTI")
    await until(() => only(test.lines, "index").length === 1, "the reading")
    expect(only(test.lines, "index")[0]?.coin).toBe("TONUSD_RTI")
  })

  it("starts with a gap for each coin, which ends at that coin's first reading", async () => {
    const lastSeenTs = NOON - 90_000
    const test = await run({ lastSeenTs })
    expect(only(test.lines, "gap")).toEqual(
      Object.keys(INDEX_IDS).map((coin): unknown =>
        expect.objectContaining({
          cause: "restart",
          fromTs: lastSeenTs,
          scope: coin,
          id: restartGapId(lastSeenTs, coin),
        })
      )
    )
    await accepted(test)
    test.exchange.index(64_000, test.clock.now())
    await until(() => only(test.lines, "resume").length > 0, "the resume")
    expect(only(test.lines, "resume").map(({ id }) => id)).toEqual([
      restartGapId(lastSeenTs, "BTC"),
    ])
    expect(test.feed.status().lastTs).toMatchObject({
      BTC: expect.any(Number) as number,
      ETH: null,
    })
  })
})

describe("when the index does not come", () => {
  async function flowing(): Promise<Running> {
    const test = await run({ ids: { BTC: "BRTI", ETH: "ETHUSD_RTI" } })
    await accepted(test)
    test.exchange.index(64_000, test.clock.now())
    test.exchange.index(3_100, test.clock.now(), "ETHUSD_RTI")
    await until(() => only(test.lines, "resume").length === 2, "both coins")
    expect(test.feed.status().problems).toEqual([])
    test.lines.length = 0
    return test
  }

  it("marks a gap for a coin that went quiet, from its last reading on", async () => {
    const test = await flowing()
    const { BTC: lastTs } = test.feed.status().lastTs
    test.clock.jump(4_000)
    test.exchange.index(3_101, test.clock.now(), "ETHUSD_RTI")
    await until(() => only(test.lines, "index").length === 1, "the reading")
    test.clock.jump(1_500)
    await until(() => only(test.lines, "gap").length > 0, "the gap")

    expect(only(test.lines, "gap")).toEqual([
      expect.objectContaining({ cause: "quiet", scope: "BTC", fromTs: lastTs }),
    ])
    expect(test.feed.status().problems).toEqual([
      "The official index of BTC is not arriving.",
    ])

    test.exchange.index(64_002, test.clock.now())
    await until(() => only(test.lines, "resume").length > 0, "the resume")
    expect(test.feed.status().problems).toEqual([])
    // One gap, not one every second.
    expect(only(test.lines, "gap")).toHaveLength(1)
  })

  it("marks a lost connection for every coin and goes on when it is back", async () => {
    const test = await flowing()
    test.exchange.disconnect()
    await until(() => only(test.lines, "gap").length === 2, "the gaps")
    expect(only(test.lines, "gap")).toEqual([
      expect.objectContaining({ cause: "lost connection", scope: "BTC" }),
      expect.objectContaining({ cause: "lost connection", scope: "ETH" }),
    ])
    await until(() => test.exchange.connections === 2, "the new connection")
    await until(() => test.subscribed().length === 2, "the subscription")
    await new Promise((resolve) => setTimeout(resolve, 30))
    test.exchange.index(64_003, test.clock.now())
    await until(() => only(test.lines, "resume").length === 1, "the resume")
  })

  it("marks a hole in Kalshi's numbering", async () => {
    const test = await flowing()
    test.exchange.skip("cfbenchmarks_value")
    test.exchange.index(64_004, test.clock.now())
    test.exchange.index(64_005, test.clock.now())
    await until(() => only(test.lines, "index").length === 1, "the reading")
    expect(only(test.lines, "gap").map(({ cause }) => cause)).toEqual([
      "sequence gap",
      "sequence gap",
    ])
    // The reading that did arrive ends the gap of its own coin.
    expect(only(test.lines, "resume")).toHaveLength(1)
  })

  it("notes a coin outside the first four that Kalshi sends nothing for, which is no problem", async () => {
    const test = await run()
    await accepted(test)
    test.clock.jump(6_000)
    for (const [coin, id] of Object.entries(INDEX_IDS))
      if (coin !== "NEAR") test.exchange.index(1, test.clock.now(), id)
    await until(() => only(test.lines, "index").length === 8, "the readings")
    expect(test.feed.status()).toMatchObject({
      problems: [],
      notes: [
        "The official index of NEAR is not arriving. The order books are recorded all the same.",
      ],
      lastTs: { NEAR: null },
    })
    // The file has it as a gap that stays open.
    expect(only(test.lines, "resume")).toHaveLength(8)
  })

  it("goes on with the first four when Kalshi does not accept all names, so that an added coin costs them nothing", async () => {
    const test = await run({
      before: ({ exchange }) => {
        exchange.refuseCommand("subscribe", null)
      },
    })
    await until(() => test.subscribed().length === 1, "the first try")
    await new Promise((resolve) => setTimeout(resolve, 30))
    test.clock.jump(21_000)
    await until(() => test.subscribed().length === 2, "the second try")
    const first = ["BRTI", "ETHUSD_RTI", "SOLUSD_RTI", "XRPUSD_RTI"]
    expect(test.subscribed()).toEqual([Object.values(INDEX_IDS), first])
    await new Promise((resolve) => setTimeout(resolve, 30))
    for (const id of first) test.exchange.index(1, test.clock.now(), id)
    await until(() => only(test.lines, "index").length === 4, "the readings")
    expect(test.feed.status()).toMatchObject({
      problems: [],
      notes: [
        "Kalshi did not accept the index names DOGEUSD_RTI, HYPEUSD_RTI, ZECUSD_RTI, BNBUSD_RTI, NEARUSD_RTI. Set RECORDER_INDEX_IDS to the right names and start again. The order books are recorded all the same.",
      ],
    })
  })

  it("goes on with Bitcoin's index alone when Kalshi does not accept the other names, and says so", async () => {
    const test = await run({
      ids: { BTC: "BRTI", ETH: "ETHUSD_RTI" },
      before: ({ exchange }) => {
        // No answer to the subscription that names both.
        exchange.refuseCommand("subscribe", null)
      },
    })
    await until(() => test.subscribed().length === 1, "the first try")
    await new Promise((resolve) => setTimeout(resolve, 30))
    test.clock.jump(21_000)
    await until(() => test.subscribed().length === 2, "the second try")
    expect(test.subscribed()).toEqual([["BRTI", "ETHUSD_RTI"], ["BRTI"]])
    expect(test.logs).toEqual([
      "Kalshi did not accept the index names BRTI, ETHUSD_RTI. Going on with BRTI alone.",
    ])
    await new Promise((resolve) => setTimeout(resolve, 30))
    test.exchange.index(64_006, test.clock.now())
    await until(() => only(test.lines, "index").length === 1, "the reading")
    expect(test.feed.status().problems).toEqual([
      "Kalshi did not accept the index names ETHUSD_RTI. Set RECORDER_INDEX_IDS to the right names and start again.",
    ])
    // The other coin stays marked as missing.
    expect(
      only(test.lines, "gap")
        .map(({ scope }) => scope)
        .sort()
    ).toEqual(["BTC", "ETH"])
    expect(only(test.lines, "resume")).toHaveLength(1)
  })

  it("goes on asking for every name once Kalshi has accepted them all", async () => {
    const test = await run()
    await accepted(test)
    for (let i = 0; i < 3; i++) test.exchange.refuseCommand("subscribe", 18)
    test.exchange.disconnect()
    await until(() => test.subscribed().length === 2, "the refused try")
    await new Promise((resolve) => setTimeout(resolve, 30))
    // Longer than the feed gives Kalshi to accept the names the first time.
    test.clock.jump(21_000)
    await until(() => test.subscribed().length === 5, "the accepted try")

    expect(test.subscribed()).toEqual(
      Array.from({ length: 5 }, () => Object.values(INDEX_IDS))
    )
    expect(test.logs).toEqual([])
  })

  it("goes on asking for the names that were left once Kalshi has accepted those", async () => {
    const test = await run({
      before: ({ exchange }) => {
        exchange.refuseCommand("subscribe", null)
      },
    })
    await until(() => test.subscribed().length === 1, "the first try")
    await new Promise((resolve) => setTimeout(resolve, 30))
    test.clock.jump(21_000)
    await until(() => test.subscribed().length === 2, "the second try")
    const first = ["BRTI", "ETHUSD_RTI", "SOLUSD_RTI", "XRPUSD_RTI"]
    await new Promise((resolve) => setTimeout(resolve, 30))
    for (const id of first) test.exchange.index(1, test.clock.now(), id)
    await until(() => only(test.lines, "index").length === 4, "the readings")

    for (let i = 0; i < 3; i++) test.exchange.refuseCommand("subscribe", 18)
    test.exchange.disconnect()
    await until(() => test.subscribed().length === 3, "the refused try")
    await new Promise((resolve) => setTimeout(resolve, 30))
    test.clock.jump(21_000)
    await until(() => test.subscribed().length === 6, "the accepted try")
    await new Promise((resolve) => setTimeout(resolve, 30))
    for (const id of first) test.exchange.index(2, test.clock.now(), id)
    await until(() => only(test.lines, "index").length === 8, "new readings")

    expect(test.subscribed()).toEqual([
      Object.values(INDEX_IDS),
      ...Array.from({ length: 5 }, () => first),
    ])
    // Only the first fall, from nine names to four.
    expect(test.logs).toHaveLength(1)
    expect(test.feed.status().problems).toEqual([])
  })

  it("says plainly when the key may not read the index", async () => {
    const test = await run({ notAllowed: ["cfbenchmarks_value"] })
    await accepted(test)
    expect(test.feed.status().problems).toEqual([
      "This API key may not read the official index. Ask Kalshi for access to it.",
    ])
  })

  it("writes nothing while recording is paused, and marks why", async () => {
    const test = await flowing()
    test.feed.pause("disk full")
    test.feed.pause("disk full")
    test.exchange.index(64_007, test.clock.now())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(only(test.lines, "index")).toEqual([])
    expect(only(test.lines, "gap").map(({ cause }) => cause)).toEqual([
      "disk full",
      "disk full",
    ])
    test.feed.unpause()
    test.exchange.index(64_008, test.clock.now())
    await until(() => only(test.lines, "resume").length === 1, "the resume")
  })

  it("repeats the gaps that are still open at the top of a new file", async () => {
    const test = await run({ ids: { BTC: "BRTI" } })
    test.lines.length = 0
    test.feed.startHour()
    expect(only(test.lines, "gap")).toEqual([
      expect.objectContaining({
        cause: "restart",
        scope: "BTC",
        carried: true,
      }),
    ])
  })

  it("holds no more in memory after many readings than after a few", async () => {
    const test = await flowing()
    const before = test.feed.held
    for (let i = 0; i < 200; i++) test.exchange.index(64_000 + i, NOON + i)
    await until(() => only(test.lines, "index").length === 200, "the readings")
    expect(test.feed.held).toBe(before)
  })
})
