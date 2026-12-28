/**
 * The long run: several days on a clock that only moves when the test says so.
 * It drives everything in the recorder that keeps something in memory (the
 * write-ahead files, the copying, the order books, the list of markets and the
 * gaps) the way the feeds drive it, with markets that open and close every
 * quarter of an hour, lost connections and results, and proves that nothing
 * piles up: what is held after the last day is what was held after the first.
 */
import { readdirSync } from "node:fs"
import { join } from "node:path"

import type { Frame } from "@ktrader/kalshi/wire"
import { afterEach, describe, expect, it } from "vitest"

import { Archive } from "./archive"
import { ContractRecorder } from "./contracts"
import { Following } from "./following"
import { DAY, HOUR, hourOf, MINUTE, SECOND } from "./format"
import type { Line } from "./format"
import { Gaps } from "./gaps"
import { Journal } from "./journal"
import { fileChecksum, sha256 } from "./stores"
import type { FileStore } from "./stores"
import { cleanFolders, tempFolder } from "./testing/files"
import { ManualClock } from "./testing/manual-clock"

afterEach(cleanFolders)

const START = Date.parse("2027-01-04T00:00:00Z")
const FAMILIES = ["KXBTC15M", "KXBTCD"]
const STREAMS = [...FAMILIES, "INDEX", "SPOT"]
const WINDOW = 15 * MINUTE

/** A store that checks what it is given and keeps only checksums, so that the test's own memory stays flat. */
function sink(label: string): FileStore & { files: number } {
  const sums = new Map<string, string>()
  const keep = (name: string, sum: string): void => {
    sums.delete(name)
    sums.set(name, sum)
    store.files += 1
    for (const old of sums.keys()) {
      if (sums.size <= 400) break
      sums.delete(old)
    }
  }
  const store = {
    kind: "memory" as const,
    label,
    files: 0,
    putFile: async (name: string, path: string) => {
      keep(name, await fileChecksum(path))
    },
    put: (name: string, body: Uint8Array) => {
      keep(name, sha256(body))
      return Promise.resolve()
    },
    read: () => Promise.resolve(null),
    checksum: (name: string) => Promise.resolve(sums.get(name) ?? null),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
  }
  return store
}

/** The markets Kalshi lists at a moment: the running window and the next one, and an hour's ladder of five. */
function listedAt(family: string, now: number) {
  if (family === "KXBTC15M") {
    const open = Math.floor(now / WINDOW) * WINDOW
    return [open - WINDOW, open, open + WINDOW].map((openTs) => ({
      ticker: `KXBTC15M-${openTs / WINDOW}`,
      openTs,
      closeTs: openTs + WINDOW,
      ended: openTs + WINDOW <= now - MINUTE,
    }))
  }
  const open = Math.floor(now / HOUR) * HOUR
  return [open, open + HOUR].flatMap((openTs) =>
    [0, 1, 2, 3, 4].map((strike) => ({
      ticker: `KXBTCD-${openTs / HOUR}-T${strike}`,
      openTs: openTs - HOUR,
      closeTs: openTs + HOUR,
      ended: false,
    }))
  )
}

describe("memory over days", () => {
  it("stays flat: after four days the recorder holds what it held after one day", async () => {
    const root = tempFolder()
    const clock = new ManualClock(START)
    const now = (): number => clock.now()
    const [primary, second] = [sink("primary store"), sink("second copy")]
    const logs: string[] = []
    const archive = await Archive.open({
      dir: join(root, "spool"),
      primary,
      second,
      clock,
      random: () => 0.5,
      log: (level, message) => {
        if (level !== "info") logs.push(message)
      },
    })
    const { journal } = await Journal.open(
      {
        dir: join(root, "wal"),
        onClosed: (closed) => {
          archive.add(closed)
        },
        onError: (error) => {
          throw error
        },
      },
      now()
    )
    let written = 0
    const write = (stream: string, line: Line): void => {
      written += 1
      journal.write(stream, line)
    }

    // The connection to Kalshi: it answers a request for books at the next step.
    const asked = new Set<string>()
    const contracts = new ContractRecorder({
      families: FAMILIES,
      write,
      now,
      link: {
        isOpen: () => true,
        hasBook: () => true,
        hasTrades: () => true,
        refresh: (tickers) => {
          for (const ticker of tickers) asked.add(ticker)
        },
        restart: () => {
          throw new Error("the books never came")
        },
      },
      log: (level, message) => {
        if (level !== "info") logs.push(message)
      },
      verifyMs: 5 * MINUTE,
    })
    const following = new Following(FAMILIES)
    const index = new Gaps("INDEX", (line) => {
      write("INDEX", line)
    })
    const spot = new Gaps("SPOT", (line) => {
      write("SPOT", line)
    })
    for (const family of FAMILIES)
      journal.add(family, () => {
        contracts.startHour(family)
      })
    journal.add("INDEX", () => {
      index.carry(now())
    })
    journal.add("SPOT", () => {
      spot.carry(now())
    })
    journal.roll(now())
    contracts.start(() => null)

    let seq = 0
    const frame = (type: string, msg: Record<string, unknown>): Frame => ({
      type,
      id: null,
      sid: 1,
      seq: ++seq,
      sentTs: now() - 2,
      msg,
    })
    /** The true size at the one price each book has, by market. */
    const truth = new Map<string, number>()
    const snapshot = (ticker: string): void => {
      const qty = truth.get(ticker) ?? 0
      contracts.onBook(
        frame("orderbook_snapshot", {
          market_ticker: ticker,
          ...(qty > 0 && {
            yes_dollars_fp: [["0.5000", (qty / 100).toFixed(2)]],
          }),
        })
      )
    }
    const relist = (): void => {
      for (const family of FAMILIES) {
        following.list(family, listedAt(family, now()), now())
        contracts.listed(family)
      }
      const wanted = following.wanted(now())
      const before = new Set(contracts.followed)
      contracts.follow(wanted)
      // Kalshi sends the book of a market that was just added.
      for (const { ticker } of wanted) if (!before.has(ticker)) snapshot(ticker)
      for (const ticker of truth.keys())
        if (!contracts.followed.includes(ticker)) truth.delete(ticker)
    }

    /** One second of a day like any other. */
    const second_ = async (i: number): Promise<void> => {
      clock.advance(SECOND)
      const ts = now()
      journal.roll(ts)
      for (const ticker of asked) snapshot(ticker)
      asked.clear()
      if (i % 60 === 0) relist()
      contracts.tick()

      const followed = contracts.followed
      const ticker = followed[i % followed.length]
      if (ticker !== undefined && !contracts.hasGap) {
        // Sizes go up and down, never below nothing.
        const have = truth.get(ticker) ?? 0
        const by = have >= 300 && i % 3 === 0 ? -300 : 100
        truth.set(ticker, have + by)
        contracts.onBook(
          frame("orderbook_delta", {
            market_ticker: ticker,
            price_dollars: "0.5000",
            delta_fp: (by / 100).toFixed(2),
            side: "yes",
            ts_ms: ts - 5,
          })
        )
        if (i % 20 === 0)
          contracts.onTrade(
            frame("trade", {
              market_ticker: ticker,
              trade_id: `t${i}`,
              count_fp: "1.00",
              yes_price_dollars: "0.5000",
              ts_ms: ts - 5,
            })
          )
      }
      // A result for the window that just closed.
      if (i % 900 === 30)
        contracts.onNews(
          frame("market_lifecycle_v2", {
            event_type: "determined",
            market_ticker: `KXBTC15M-${Math.floor(ts / WINDOW) - 1}`,
            result: "yes",
          })
        )
      // Every two hours the connection is lost, and now and then a book is found wrong.
      if (i % 7_200 === 3_000) contracts.lose("lost connection", ts - 500)
      if (i % 5_000 === 4_000 && ticker !== undefined)
        contracts.onBook(
          frame("orderbook_delta", {
            market_ticker: ticker,
            price_dollars: "0.9000",
            delta_fp: "-1.00",
            side: "yes",
            ts_ms: ts,
          })
        )

      write("INDEX", {
        t: "index",
        ts: ts - 300,
        seenTs: ts,
        sentTs: ts - 20,
        seq: i,
        msg: { index_id: "BRTI" },
        coin: "BTC",
      })
      write("SPOT", {
        t: "spot",
        ts: ts - 30,
        seenTs: ts,
        venue: i % 2 === 0 ? "kraken" : "bitstamp",
        coin: "BTC",
        bid: 64_000 + (i % 100),
        ask: 64_001 + (i % 100),
        last: null,
      })
      // The index goes quiet for a while every six hours.
      if (i % 21_600 === 10_000) index.begin("BTC", "quiet", ts, ts)
      if (i % 21_600 === 10_090) index.end("BTC", ts)
      if (i % 3_600 === 1_800)
        spot.begin("kraken:BTC", "lost connection", ts, ts)
      if (i % 3_600 === 1_830) spot.end("kraken:BTC", ts)

      // The real flush timer is far shorter. Here it only costs time.
      if (i % 60 === 0) await journal.flush()
    }

    interface Held {
      contracts: number
      following: number
      gaps: number
      openFiles: number
      archive: number
      timers: number
      walFiles: number
      heap: number
    }
    const collect = (globalThis as { gc?: () => void }).gc
    const measure = async (): Promise<Held> => {
      await journal.flush()
      await archive.settled()
      collect?.()
      return {
        contracts: contracts.held,
        following: following.size,
        gaps: index.size + spot.size,
        openFiles: journal.openFiles,
        archive: archive.held,
        timers: clock.waiting,
        walFiles: readdirSync(join(root, "wal")).length,
        heap: process.memoryUsage().heapUsed,
      }
    }

    const perDay = DAY / SECOND
    const days = 4
    const held: Held[] = []
    for (let i = 1; i <= days * perDay + 600; i++) {
      await second_(i)
      // Measured at the same time of each day, ten minutes after midnight, from the second day on.
      if (i > perDay && i % perDay === 600) held.push(await measure())
    }
    expect(held).toHaveLength(days)

    // The garbage collector must be at hand, or the heap numbers say nothing.
    expect(collect).toBeTypeOf("function")
    const [first, ...later] = held.map(({ heap: _heap, ...counts }) => counts)
    expect(first).toEqual({
      // Two or three windows, ten strikes of the ladder, and both families listed.
      contracts: expect.any(Number) as number,
      following: expect.any(Number) as number,
      gaps: 0,
      openFiles: STREAMS.length,
      archive: expect.any(Number) as number,
      timers: 0,
      walFiles: STREAMS.length,
    })
    expect(first?.contracts).toBeLessThanOrEqual(16)
    expect(first?.following).toBeLessThanOrEqual(16)
    expect(first?.archive).toBeLessThanOrEqual(2)
    for (const counts of later) expect(counts).toEqual(first)

    // The heap after the first day against the heap after the last: a few megabytes of noise at most.
    const heaps = held.map(({ heap }) => heap)
    const grown = (heaps.at(-1) ?? 0) - (heaps[0] ?? 0)
    expect(grown).toBeLessThan(12 * 1024 * 1024)

    // And it really did the work of four days.
    expect(written).toBeGreaterThan(days * perDay * 3)
    // Every hour of every stream went to both stores, and the manifests with them.
    for (const store of [primary, second])
      expect(store.files).toBeGreaterThanOrEqual(days * 24 * STREAMS.length)
    const stored = await archive.manifest("2027-01-06")
    expect(stored?.files).toHaveLength(24 * STREAMS.length)
    expect(
      stored?.files.every(({ copies }) => copies.primary && copies.second)
    ).toBe(true)
    const causes = new Set(
      stored?.files.flatMap(({ stats }) => stats?.gaps.map((gap) => gap.cause))
    )
    expect(causes).toEqual(
      new Set(["lost connection", "book mismatch", "quiet"])
    )
    // Only manifests are left on this machine, one for each day.
    const spool = join(root, "spool", "recordings")
    expect(readdirSync(spool)).toHaveLength(days)
    for (const day of readdirSync(spool))
      expect(readdirSync(join(spool, day))).toEqual(["manifest.json"])
    expect(hourOf(now())).toBe("2027-01-08T00")
    expect(logs).toEqual([])
  }, 300_000)
})
