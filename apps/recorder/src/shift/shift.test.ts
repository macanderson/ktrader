import { memoryStore } from "@ktrader/db/blob"
import type { DocumentStore } from "@ktrader/db/blob"
import type { Exchange } from "@ktrader/feeds/exchanges/exchange"
import type { Dial } from "@ktrader/kalshi/connection"
import { NOON } from "@ktrader/kalshi/testing/markets"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { INDEX_STREAM, SPOT_STREAM } from "../families"
import { HOUR, hourOf, MINUTE, SECOND } from "../format"
import { replayBooks } from "../replay"
import { ForbiddenSourceError } from "../sources"
import { listParts } from "./packer"
import { PARTS, SHIFTS, statusName } from "./parts"
import type { ShiftStatus } from "./parts"
import { namesIn } from "./testing/parts"
import { FAMILY, stage, TICKERS } from "./testing/stage"

const PART = 15 * SECOND

/** No test may open a real connection. */
let dialled = 0
beforeAll(() => {
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        dialled += 1
        throw new Error("A test tried to open a real connection.")
      }
    }
  )
})
afterAll(() => {
  expect(dialled).toBe(0)
  vi.unstubAllGlobals()
})

describe("a shift", () => {
  it("records for its time, writes a part of every stream every 15 seconds and a last one at the end", async () => {
    const start = NOON + 10 * MINUTE
    const { shift, run, parts, lines, store, clock } = stage(start)
    const one = shift(2 * MINUTE)
    expect(one.startedTs).toBe(start)
    await run(start + 2 * MINUTE + SECOND)
    const report = await one.done
    expect(report).toMatchObject({
      shift: one.id,
      startedTs: start,
      endedTs: start + 2 * MINUTE,
      unwritten: 0,
      complete: true,
      problems: [],
    })
    expect(clock.now()).toBeLessThan(start + 2 * MINUTE + 2 * SECOND)

    for (const stream of [FAMILY, INDEX_STREAM, SPOT_STREAM]) {
      const stored = await parts(one.id, stream)
      // A part every 15 seconds, and one more for the last millisecond when the shift ended.
      expect(stored.map(({ meta }) => meta.n)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9,
      ])
      expect(stored.map(({ meta }) => meta.last)).toEqual([
        ...Array.from({ length: 8 }, () => false),
        true,
      ])
      expect(stored.map(({ meta }) => meta.toTs - start)).toEqual([
        PART - 1,
        2 * PART - 1,
        3 * PART - 1,
        4 * PART - 1,
        5 * PART - 1,
        6 * PART - 1,
        7 * PART - 1,
        8 * PART - 1,
        2 * MINUTE,
      ])
      // Each part goes on where the one before it stopped.
      expect(stored[0]?.meta.fromTs).toBe(start - 1)
      for (const [i, { meta }] of stored.entries()) {
        if (i > 0) expect(meta.fromTs).toBe(stored[i - 1]?.meta.toTs)
        expect(meta.startedTs).toBe(start)
      }
      expect(report.streams[stream]?.parts).toBe(9)
      expect(report.streams[stream]?.lines).toBe(
        stored.reduce((sum, part) => sum + part.lines.length, 0)
      )
    }

    // The lines are the recorder's own: a gap first, the markets, their whole books, then changes.
    const recorded = await lines(one.id)
    expect(recorded[0]).toMatchObject({
      t: "gap",
      cause: "restart",
      fromTs: null,
      seenTs: start,
    })
    expect(recorded.filter((line) => line.t === "follow")).toHaveLength(2)
    expect(recorded.some((line) => line.t === "resume")).toBe(true)
    expect(
      recorded.filter((line) => line.t === "delta").length
    ).toBeGreaterThan(100)
    expect(recorded.some((line) => line.t === "header")).toBe(false)
    expect(recorded.some((line) => line.t === "end")).toBe(false)
    const replay = replayBooks()
    for (const line of recorded) replay.apply(line)
    expect(replay.tickers().sort()).toEqual(TICKERS)
    // The official index is recorded too, once a second.
    const index = await lines(one.id, INDEX_STREAM)
    expect(index.filter((line) => line.t === "index").length).toBeGreaterThan(
      100
    )
    // Nothing else is in the store.
    expect(
      (await namesIn(store, "")).filter(
        (name) => !name.startsWith(PARTS) && !name.startsWith(SHIFTS)
      )
    ).toEqual([])
  })

  it("says in every part when it last heard an order book message", async () => {
    const start = NOON + 10 * MINUTE
    const { shift, run, parts, lines } = stage(start)
    const one = shift(MINUTE)
    await run(start + MINUTE + SECOND)
    const books = (await lines(one.id)).filter(
      (line) =>
        (line.t === "snapshot" && line.src === "kalshi") || line.t === "delta"
    )
    for (const { meta } of await parts(one.id)) {
      const last = books.filter(({ seenTs }) => seenTs <= meta.toTs).at(-1)
      expect(meta.provenTs).toBe(last?.seenTs ?? null)
    }
    // The other streams carry the same moment: it is the shift's, not the stream's.
    const [family, index] = await Promise.all([
      parts(one.id),
      parts(one.id, INDEX_STREAM),
    ])
    expect(index.map(({ meta }) => meta.provenTs)).toEqual(
      family.map(({ meta }) => meta.provenTs)
    )
  })

  it("asks for every book once more just before it ends", async () => {
    const start = NOON + 10 * MINUTE
    const { shift, run, lines } = stage(start)
    const one = shift(MINUTE)
    await run(start + MINUTE + SECOND)
    const whole = (await lines(one.id)).filter(
      (line) => line.t === "snapshot" && line.seenTs > start + 50 * SECOND
    )
    expect(whole).toHaveLength(2)
    expect(whole.every(({ seenTs }) => seenTs < start + 56 * SECOND)).toBe(true)
  })

  it("writes the doubt about a book that is still open when it ends", async () => {
    const start = NOON + 10 * MINUTE
    const { shift, run, lines, kalshi, clock } = stage(start)
    const [ticker] = TICKERS
    let clocks = 0
    /** The clock of the last message about the first market. */
    let ours = 0
    /** Kalshi's messages with a clock on them. The last whole book of the first market is another one than ours, with the same clock. */
    const dial: Dial = (events) =>
      kalshi.dial({
        ...events,
        onMessage(text) {
          const frame = JSON.parse(text) as {
            type: string
            msg?: Record<string, unknown>
          }
          if (!frame.type.startsWith("orderbook_")) {
            events.onMessage(text)
            return
          }
          const isLast =
            clock.now() > start + 55 * SECOND - 1 &&
            frame.type === "orderbook_snapshot" &&
            frame.msg?.market_ticker === ticker
          const msg = {
            ...frame.msg,
            clock: isLast ? ours : ++clocks,
            ...(isLast && { yes_dollars_fp: [["0.0100", "7.00"]] }),
          }
          if (frame.msg?.market_ticker === ticker) ours = msg.clock
          events.onMessage(JSON.stringify({ ...frame, msg }))
          if (isLast) void one.end()
        },
      })
    const one = shift(MINUTE, { dial })
    await run(start + MINUTE)
    const { endedTs } = await one.done
    const recorded = await lines(one.id)
    const end = recorded.slice(-4)
    expect(end.map(({ t }) => t)).toEqual([
      "snapshot",
      "gap",
      "snapshot",
      "resume",
    ])
    expect(end[1]).toMatchObject({
      cause: "book mismatch",
      scope: ticker,
      seenTs: endedTs,
    })
    expect(end[2]).toMatchObject({ src: "checkpoint", seenTs: endedTs })
  })

  it("starts a new hour by saying which markets it records and how every book stands", async () => {
    const start = NOON + 59 * MINUTE
    const turn = NOON + HOUR
    const { shift, run, parts, lines } = stage(start)
    const one = shift(2 * MINUTE)
    await run(start + 2 * MINUTE + SECOND)
    await one.done
    const stored = await parts(one.id)
    const before = stored.filter(({ meta }) => meta.hour === hourOf(start))
    const after = stored.filter(({ meta }) => meta.hour === hourOf(turn))
    // The old hour ends with a part that reaches its last millisecond.
    expect(before.at(-1)?.meta.toTs).toBe(turn - 1)
    expect(before.at(-1)?.meta.last).toBe(false)
    expect(after.map(({ meta }) => meta.n)).toEqual([1, 2, 3, 4, 5])
    expect(after[0]?.meta.fromTs).toBe(turn - 1)
    expect(after.at(-1)?.meta.last).toBe(true)

    const top = (await lines(one.id)).filter(({ seenTs }) => seenTs === turn)
    expect(top.slice(0, 4).map((line) => line.t)).toEqual([
      "follow",
      "follow",
      "snapshot",
      "snapshot",
    ])
    expect(
      top.flatMap((line) => (line.t === "snapshot" ? line.src : []))
    ).toEqual(["checkpoint", "checkpoint"])
    // Read alone, the new hour's lines give the same books as the whole recording.
    const [alone, whole] = [replayBooks(), replayBooks()]
    for (const part of after)
      for (const line of part.lines) alone.apply(JSON.parse(line) as never)
    for (const line of await lines(one.id)) whole.apply(line)
    for (const ticker of TICKERS)
      expect(alone.book(ticker)).toEqual(whole.book(ticker))
  })

  it("writes what the store did not take once more, in one part with what came after", async () => {
    const start = NOON + 10 * MINUTE
    const inner = memoryStore()
    let down = false
    const store: DocumentStore = {
      ...inner,
      write: (name, body) =>
        down
          ? Promise.reject(new Error("the store cannot be reached"))
          : inner.write(name, body),
    }
    const { shift, run, parts, lines, clock } = stage(start, {}, store)
    const one = shift(2 * MINUTE)
    // The store is away for the second and third part.
    clock.at(start + PART + 1, () => {
      down = true
    })
    clock.at(start + 3 * PART + 1, () => {
      down = false
    })
    await run(start + 2 * MINUTE + SECOND)
    const report = await one.done
    expect(report.complete).toBe(true)
    expect(report.problems).toEqual([
      "A part could not be written to the store: the store cannot be reached. It is kept and written again with the next one.",
    ])
    const stored = await parts(one.id)
    // No number is missing, and the second part covers the time of three.
    expect(stored.map(({ meta }) => meta.n)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(stored[1]?.meta.fromTs).toBe(start + PART - 1)
    expect(stored[1]?.meta.toTs).toBe(start + 4 * PART - 1)
    for (const [i, { meta }] of stored.entries())
      if (i > 0) expect(meta.fromTs).toBe(stored[i - 1]?.meta.toTs)
    // Not a line was lost: every change is there, in order.
    const seqs = (await lines(one.id)).flatMap((line) =>
      (line.t === "delta" || line.t === "snapshot") && line.seq !== null
        ? line.seq
        : []
    )
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
  })

  it("ends on time when the store never answers, and says what did not reach it", async () => {
    const start = NOON + 10 * MINUTE
    const inner = memoryStore()
    let hangs = false
    const store: DocumentStore = {
      ...inner,
      write: (name, body) =>
        hangs ? new Promise(() => undefined) : inner.write(name, body),
    }
    const { shift, run, parts, clock } = stage(start, {}, store)
    const one = shift(MINUTE, { lastWriteTs: start + MINUTE + 10 * SECOND })
    clock.at(start + 40 * SECOND, () => {
      hangs = true
    })
    await run(start + MINUTE + 15 * SECOND)
    const report = await one.done
    expect(report.complete).toBe(false)
    expect(report.unwritten).toBeGreaterThan(0)
    expect(report.problems.at(-1)).toBe(
      `The last ${report.unwritten} lines of the shift did not reach the store. The other shifts have that time.`
    )
    // What is in the store are whole parts, numbered without a hole, none marked as the last.
    const stored = await parts(one.id)
    expect(stored.map(({ meta }) => meta.n)).toEqual([1, 2])
    expect(stored.some(({ meta }) => meta.last)).toBe(false)
  })

  it("writes nothing after the moment it was told to stop writing", async () => {
    const start = NOON + 10 * MINUTE
    const inner = memoryStore()
    const writes: number[] = []
    let down = false
    const made = stage(
      start,
      {},
      {
        ...inner,
        write(name, body) {
          writes.push(made.clock.now())
          return down
            ? Promise.reject(new Error("the store cannot be reached"))
            : inner.write(name, body)
        },
      }
    )
    const one = made.shift(MINUTE, { lastWriteTs: start + MINUTE + 3 * SECOND })
    made.clock.at(start + 50 * SECOND, () => {
      down = true
    })
    await made.run(start + 2 * MINUTE)
    expect((await one.done).complete).toBe(false)
    expect(Math.max(...writes)).toBeLessThanOrEqual(start + MINUTE + 3 * SECOND)
  })

  it("can be ended early, and is silent afterwards", async () => {
    const start = NOON + 10 * MINUTE
    const { shift, run, parts, store } = stage(start)
    const one = shift(10 * MINUTE)
    await run(start + 20 * SECOND)
    const ending = one.end()
    await run(start + 21 * SECOND)
    const report = await ending
    expect(report.endedTs).toBe(start + 20 * SECOND)
    expect(await one.end()).toBe(report)
    const before = await namesIn(store, "")
    await run(start + 2 * MINUTE)
    expect(await namesIn(store, "")).toEqual(before)
    expect((await parts(one.id)).at(-1)?.meta.last).toBe(true)
  })

  it("says how it is doing in a note of its own, without a price or a market", async () => {
    const start = NOON + 10 * MINUTE
    const { shift, run, store } = stage(start)
    const one = shift(MINUTE)
    await run(start + 31 * SECOND)
    const read = async (): Promise<ShiftStatus> => {
      const found = await store.read(statusName(one.id))
      return JSON.parse(new TextDecoder().decode(found?.body)) as ShiftStatus
    }
    expect(await read()).toEqual({
      shift: one.id,
      startedTs: start,
      endTs: start + MINUTE,
      beatTs: start + 30 * SECOND,
      ended: false,
      connected: true,
      markets: 2,
      streams: {
        [FAMILY]: {
          parts: 1,
          lines: expect.any(Number) as number,
          partTs: start + PART - 1,
        },
        [INDEX_STREAM]: {
          parts: 1,
          lines: expect.any(Number) as number,
          partTs: start + PART - 1,
        },
        [SPOT_STREAM]: { parts: 1, lines: 0, partTs: start + PART - 1 },
      },
      failedWrites: 0,
      problems: [],
    })
    await run(start + MINUTE + SECOND)
    const last = await read()
    expect(last.ended).toBe(true)
    expect(last.streams[FAMILY]?.parts).toBe(5)
    const text = JSON.stringify(last)
    for (const ticker of TICKERS) expect(text).not.toContain(ticker)
    expect(text).not.toMatch(/dollars|price/)
  })

  it("says so when Kalshi refuses the connection, and still ends cleanly", async () => {
    const start = NOON + 10 * MINUTE
    const { shift, run, parts, lines } = stage(start, { refused: 1 })
    const one = shift(MINUTE)
    await run(start + MINUTE + SECOND)
    const report = await one.done
    expect(report.complete).toBe(true)
    expect(report.problems.length).toBeGreaterThan(0)
    expect(report.problems.join(" ")).toMatch(/Kalshi/)
    // It recorded that it has nothing: the gap it began with never ends, and no book follows.
    const recorded = await lines(one.id)
    expect(recorded.map((line) => line.t)).toEqual(["gap", "follow", "follow"])
    expect((await parts(one.id)).at(-1)?.meta).toMatchObject({
      last: true,
      provenTs: null,
    })
  })

  it("refuses to start with an exchange this project may not use", () => {
    const { shift, store } = stage(NOON)
    const forbidden = (id: string, url: string): Exchange =>
      ({ id, url, subscribe: [], silenceMs: 1_000, read: () => null }) as never
    for (const [id, url] of [
      ["gemini", "wss://api.gemini.com/v2/marketdata"],
      ["crypto.com", "wss://stream.crypto.com/exchange/v1/market"],
      ["bullish", "wss://api.exchange.bullish.com"],
      // A permitted name does not make a forbidden address acceptable.
      ["kraken", "wss://api.gemini.com/v2/marketdata"],
    ] as const)
      expect(
        () => shift(MINUTE, { spotExchanges: () => [forbidden(id, url)] }),
        id
      ).toThrow(ForbiddenSourceError)
    return expect(listParts(store)).resolves.toEqual(new Map())
  })
})
