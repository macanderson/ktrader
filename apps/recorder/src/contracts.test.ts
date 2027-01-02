import type { Frame } from "@ktrader/kalshi/wire"
import { describe, expect, it } from "vitest"

import { ContractRecorder, NEWS } from "./contracts"
import type { ContractLink } from "./contracts"
import { HOUR, MINUTE, SECOND } from "./format"
import type { Line, LineOf } from "./format"
import { restartGapId } from "./journal"
import { bookAt, replayBooks } from "./replay"
import { only } from "./testing/files"

const T = Date.parse("2027-01-05T17:00:00Z")
const A = "KXBTC15M-A"
const B = "KXBTC15M-B"

function setup(verifyMs = 0) {
  let now = T
  /** What goes into the file of KXBTC15M, and what into that of KXBTCD, which has no markets here. */
  const lines: Line[] = []
  const others: Line[] = []
  const logs: string[] = []
  const link = {
    open: true,
    books: new Set<string>(),
    trades: new Set<string>(),
    refreshed: [] as string[][],
    restarts: 0,
  }
  const fake: ContractLink = {
    isOpen: () => link.open,
    hasBook: (ticker) => link.books.has(ticker),
    hasTrades: (ticker) => link.trades.has(ticker),
    refresh: (tickers) => link.refreshed.push([...tickers].sort()),
    restart: () => {
      link.restarts += 1
    },
  }
  const recorder = new ContractRecorder({
    families: ["KXBTC15M", "KXBTCD"],
    write: (stream, line) => {
      ;(stream === "KXBTC15M" ? lines : others).push(line)
    },
    now: () => now,
    link: fake,
    log: (_, message) => logs.push(message),
    verifyMs,
  })
  let seq = 0
  const frame = (type: string, msg: Record<string, unknown>): Frame => ({
    type,
    id: null,
    sid: 1,
    seq: ++seq,
    sentTs: now - 2,
    msg,
  })
  return {
    recorder,
    lines,
    others,
    logs,
    link,
    tick(ms: number): void {
      now += ms
    },
    now: () => now,
    follow(...tickers: string[]): void {
      recorder.follow(
        tickers.map((ticker) => ({
          ticker,
          openTs: T,
          closeTs: T + 15 * MINUTE,
        }))
      )
      for (const ticker of tickers) {
        link.books.add(ticker)
        link.trades.add(ticker)
      }
    },
    /** `clock` is Kalshi's own on the message. Without it nothing says which moment a book is from. */
    snapshot(
      ticker: string,
      yes: string[][] = [],
      no: string[][] = [],
      clock?: number
    ): void {
      recorder.onBook(
        frame("orderbook_snapshot", {
          market_ticker: ticker,
          ...(yes.length > 0 && { yes_dollars_fp: yes }),
          ...(no.length > 0 && { no_dollars_fp: no }),
          ...(clock !== undefined && { clock }),
        })
      )
    },
    delta(
      ticker: string,
      side: "yes" | "no",
      price: string,
      by: string,
      clock?: number
    ): void {
      recorder.onBook(
        frame("orderbook_delta", {
          market_ticker: ticker,
          price_dollars: price,
          delta_fp: by,
          side,
          ts_ms: now - 4,
          ...(clock !== undefined && { clock }),
        })
      )
    },
    frame,
    /** Everything is whole: started, listed, books in. */
    whole(...tickers: string[]): void {
      recorder.start(() => null)
      this.follow(...tickers)
      recorder.listed("KXBTC15M")
      recorder.listed("KXBTCD")
      for (const ticker of tickers)
        this.snapshot(ticker, [["0.4000", "10.00"]], [["0.6000", "5.00"]])
      recorder.tick()
      lines.length = others.length = 0
    },
  }
}

const gapsOf = (lines: readonly Line[]): LineOf<"gap">[] => only(lines, "gap")

describe("recording the contracts", () => {
  it("writes every whole book and every change as Kalshi sent it, with both times", () => {
    const test = setup()
    test.whole(A)
    test.tick(50)
    test.delta(A, "yes", "0.4100", "3.00")
    expect(test.lines).toEqual([
      {
        t: "delta",
        ts: T + 46,
        seenTs: T + 50,
        sentTs: T + 48,
        seq: 2,
        msg: {
          market_ticker: A,
          price_dollars: "0.4100",
          delta_fp: "3.00",
          side: "yes",
          ts_ms: T + 46,
        },
      },
    ])
    test.snapshot(
      A,
      [
        ["0.4100", "3.00"],
        ["0.4000", "10.00"],
      ],
      [["0.6000", "5.00"]]
    )
    expect(test.lines[1]).toMatchObject({
      t: "snapshot",
      src: "kalshi",
      ts: T + 48,
      seenTs: T + 50,
      seq: 3,
      msg: { market_ticker: A },
    })
    // The fresh book is the one we already had, so nothing was in doubt.
    expect(gapsOf(test.lines)).toEqual([])
  })

  it("writes every trade with Kalshi's time and the arrival time", () => {
    const test = setup()
    test.whole(A)
    test.tick(120)
    const msg = {
      trade_id: "t1",
      market_ticker: A,
      count_fp: "2.00",
      ts_ms: T + 90,
    }
    test.recorder.onTrade(test.frame("trade", msg))
    expect(test.lines).toEqual([
      { t: "trade", ts: T + 90, seenTs: T + 120, sentTs: T + 118, seq: 2, msg },
    ])
  })

  it("falls back to the time Kalshi sent a message when it carries none of its own", () => {
    const test = setup()
    test.whole(A)
    test.recorder.onTrade(
      test.frame("trade", { trade_id: "t1", market_ticker: A, count_fp: "1" })
    )
    expect(test.lines[0]).toMatchObject({ ts: T - 2, seenTs: T })
  })

  it("ignores trades and books of markets that are not ours", () => {
    const test = setup()
    test.whole(A)
    test.recorder.onTrade(
      test.frame("trade", { trade_id: "x", market_ticker: "KXDOGE-A" })
    )
    test.snapshot("KXDOGE-A")
    test.snapshot("KXBTC15M-UNKNOWN")
    test.recorder.onBook(test.frame("ticker", { market_ticker: A }))
    expect(test.lines).toEqual([])
  })

  it("announces a market when it starts recording it and when it stops", () => {
    const test = setup()
    test.recorder.start(() => null)
    test.lines.length = 0
    test.follow(A)
    test.tick(1_000)
    test.follow(A, B)
    test.tick(1_000)
    test.follow(B)
    expect(test.lines).toEqual([
      {
        t: "follow",
        ts: null,
        seenTs: T,
        ticker: A,
        openTs: T,
        closeTs: T + 15 * MINUTE,
      },
      {
        t: "follow",
        ts: null,
        seenTs: T + 1_000,
        ticker: B,
        openTs: T,
        closeTs: T + 15 * MINUTE,
      },
      { t: "unfollow", ts: null, seenTs: T + 2_000, ticker: A },
    ])
    expect(test.recorder.followed).toEqual([B])
  })

  it("records news about a market and hands it on", () => {
    const test = setup()
    test.whole(A)
    const msg = { event_type: "determined", market_ticker: A, result: "yes" }
    expect(
      test.recorder.onNews(test.frame("market_lifecycle_v2", msg))
    ).toEqual(msg)
    expect(test.lines).toEqual([
      {
        t: "market",
        ts: T - 2,
        seenTs: T,
        sentTs: T - 2,
        seq: 2,
        msg,
        type: "market_lifecycle_v2",
      },
    ])
    expect(
      test.recorder.onNews(
        test.frame("market_lifecycle_v2", { market_ticker: "KXDOGE-A" })
      )
    ).toBeNull()
  })

  it("records news about an event of one of our families", () => {
    const test = setup()
    test.whole(A)
    const msg = { event_ticker: "KXBTCD-27JAN0517", title: "Bitcoin price" }
    expect(test.recorder.onNews(test.frame("event_lifecycle", msg))).toEqual(
      msg
    )
    expect(test.others[0]).toMatchObject({
      t: "market",
      type: "event_lifecycle",
    })
  })
})

describe("gaps", () => {
  it("marks the time since the last run as a gap, with the same name in both files", () => {
    const test = setup()
    test.recorder.start((family) => (family === "KXBTC15M" ? T - 90_000 : null))
    expect(test.lines).toEqual([
      {
        t: "gap",
        ts: null,
        seenTs: T,
        id: restartGapId(T - 90_000),
        cause: "restart",
        fromTs: T - 90_000,
      },
    ])
    expect(test.others).toEqual([
      {
        t: "gap",
        ts: null,
        seenTs: T,
        id: restartGapId(null),
        cause: "restart",
        fromTs: null,
      },
    ])
    expect(test.recorder.hasGap).toBe(true)
  })

  it("ends a gap only when the list was read, every book is fresh and the trades are flowing", () => {
    const test = setup()
    test.recorder.start(() => null)
    test.recorder.follow([
      { ticker: A, openTs: T, closeTs: T + 15 * MINUTE },
      { ticker: B, openTs: T, closeTs: T + 15 * MINUTE },
    ])
    test.link.books.add(A).add(B)
    const resumed = (): number => only(test.lines, "resume").length

    test.snapshot(A, [["0.4000", "1.00"]])
    test.recorder.tick()
    expect(resumed()).toBe(0)
    test.snapshot(B, [["0.4000", "1.00"]])
    test.recorder.tick()
    expect(resumed()).toBe(0)
    test.link.trades.add(A).add(B)
    test.recorder.tick()
    expect(resumed()).toBe(0)
    test.tick(700)
    test.recorder.listed("KXBTC15M")
    test.recorder.tick()
    expect(resumed()).toBe(1)
    expect(test.lines.at(-1)).toEqual({
      t: "resume",
      ts: null,
      seenTs: T + 700,
      id: restartGapId(null),
      toTs: T + 700,
    })
    // The other family has no markets, but its list was not read yet.
    expect(only(test.others, "resume")).toEqual([])
    expect(test.recorder.hasGap).toBe(true)
    test.recorder.listed("KXBTCD")
    test.recorder.tick()
    expect(only(test.others, "resume")).toHaveLength(1)
    expect(test.recorder.hasGap).toBe(false)
  })

  it.each([
    "lost connection",
    "sequence gap",
    "slow consumer",
    "maintenance",
  ] as const)("marks a %s and reads every book again", (cause) => {
    const test = setup()
    test.whole(A, B)
    test.tick(5_000)
    test.recorder.lose(cause, T + 4_200)
    expect(gapsOf(test.lines)).toEqual([
      expect.objectContaining({
        cause,
        fromTs: T + 4_200,
        seenTs: T + 5_000,
      }),
    ])
    expect(gapsOf(test.others)).toHaveLength(1)
    expect(test.lines.every((line) => !("scope" in line))).toBe(true)
    expect(test.link.refreshed).toEqual([[A, B]])

    // Changes that arrive before the fresh book are kept, but end nothing.
    test.delta(A, "yes", "0.4000", "1.00")
    test.recorder.tick()
    expect(only(test.lines, "resume")).toEqual([])
    test.tick(300)
    test.snapshot(A, [["0.4000", "11.00"]])
    test.snapshot(B, [["0.4000", "10.00"]])
    expect(only(test.lines, "resume")).toEqual([
      expect.objectContaining({ toTs: T + 5_300 }),
    ])
    expect(test.lines.at(-1)).toMatchObject({ t: "resume" })
    expect(test.lines.at(-2)).toMatchObject({ t: "snapshot", src: "kalshi" })
  })

  it("writes down both causes when a second loss comes before the first is mended", () => {
    const test = setup()
    test.whole(A)
    test.tick(5_000)
    test.recorder.lose("lost connection", T + 4_000)
    test.tick(2_000)
    test.recorder.lose("sequence gap", T + 6_000)
    const gaps = gapsOf(test.lines)
    expect(gaps).toEqual([
      expect.objectContaining({ cause: "lost connection", fromTs: T + 4_000 }),
      expect.objectContaining({ cause: "sequence gap", fromTs: T + 6_000 }),
    ])
    test.recorder.startHour("KXBTC15M")
    expect(
      gapsOf(test.lines)
        .filter(({ carried }) => carried)
        .map(({ id }) => id)
    ).toEqual(gaps.map(({ id }) => id))
    test.snapshot(A, [["0.4000", "10.00"]])
    expect(only(test.lines, "resume").map(({ id }) => id)).toEqual(
      gaps.map(({ id }) => id)
    )
    test.recorder.tick()
    expect(test.recorder.hasGap).toBe(false)
  })

  it("does not blame the second cause for what the first had already lost", () => {
    const test = setup()
    test.whole(A)
    test.tick(5_000)
    test.recorder.lose("maintenance", T + 4_000)
    test.tick(60_000)
    test.recorder.lose("lost connection", T + 4_000)
    expect(gapsOf(test.lines).map(({ fromTs }) => fromTs)).toEqual([
      T + 4_000,
      T + 5_000,
    ])
  })

  it("says the open gap again when books read since are in doubt once more, and only then", async () => {
    const test = setup()
    test.whole(A, B)
    test.tick(1_000)
    test.recorder.lose("sequence gap", T + 1_000)
    // Nobody trusts a book now, so there is nothing to take back.
    test.recorder.lose("sequence gap", T + 1_000)
    expect(gapsOf(test.lines)).toHaveLength(1)
    test.tick(1_000)
    test.snapshot(A, [["0.4000", "10.00"]])
    test.tick(1_000)
    test.recorder.lose("sequence gap", T + 2_500)
    const gaps = gapsOf(test.lines)
    expect(gaps).toEqual([
      expect.objectContaining({ fromTs: T + 1_000 }),
      expect.objectContaining({ fromTs: T + 2_500, id: gaps[0]?.id }),
    ])
    test.tick(1_000)
    expect(await bookAt(test.lines, A, T + 2_200)).not.toBeNull()
    expect(await bookAt(test.lines, A, T + 3_500)).toBeNull()
  })

  it("writes down lost news with a cause of its own while everything is in doubt", () => {
    const test = setup()
    test.whole(A)
    test.recorder.lose("lost connection", T)
    test.recorder.unlist("lost connection", T)
    test.recorder.unlist("slow consumer", T + 1)
    expect(gapsOf(test.lines)).toEqual([
      expect.objectContaining({ cause: "lost connection" }),
      expect.objectContaining({ cause: "slow consumer", scope: "news" }),
    ])
  })

  it("asks again every five seconds for a book that does not come", () => {
    const test = setup()
    test.whole(A)
    test.recorder.lose("sequence gap", T)
    expect(test.link.refreshed).toHaveLength(1)
    for (let i = 0; i < 12; i++) {
      test.tick(SECOND)
      test.recorder.tick()
    }
    expect(test.link.refreshed).toHaveLength(3)
    expect(test.link.restarts).toBe(0)
  })

  it("connects again when books stay missing for half a minute, at most once a minute", () => {
    const test = setup()
    test.whole(A)
    test.recorder.lose("sequence gap", T)
    for (let i = 0; i < 80; i++) {
      test.tick(SECOND)
      test.recorder.tick()
    }
    expect(test.link.restarts).toBe(1)
    expect(test.logs.at(-1)).toContain("Connecting again.")
    for (let i = 0; i < 30; i++) {
      test.tick(SECOND)
      test.recorder.tick()
    }
    expect(test.link.restarts).toBe(2)
  })

  it("connects again once an hour at most for a family whose book never comes while the other books arrive", () => {
    const test = setup()
    const stuck = "KXBTCD-STUCK"
    test.whole(A)
    test.recorder.follow([
      { ticker: A, openTs: T, closeTs: T + 5 * HOUR },
      { ticker: stuck, openTs: T, closeTs: T + 5 * HOUR },
    ])
    test.link.books.add(stuck)
    const pass = (seconds: number): void => {
      for (let i = 0; i < seconds; i++) {
        test.tick(SECOND)
        test.recorder.tick()
      }
    }
    pass(10 * 60)
    // A new connection did not bring it, so another one would only cost the others a gap.
    expect(test.link.restarts).toBe(1)
    // The book itself is asked for all the same.
    const asked = test.link.refreshed.length
    expect(test.link.refreshed.at(-1)).toEqual([stuck])
    pass(60)
    expect(test.link.refreshed.length).toBeGreaterThan(asked)
    pass(55 * 60)
    expect(test.link.restarts).toBe(2)

    // Once no book comes at all, the connection itself is of no use.
    test.recorder.lose("sequence gap", test.now())
    pass(2 * 60)
    expect(test.link.restarts).toBeGreaterThanOrEqual(3)
  })

  it("does not wait for the book of a market that Kalshi has not confirmed", () => {
    const test = setup()
    test.whole(A)
    test.recorder.follow([
      { ticker: A, openTs: T, closeTs: T + 15 * MINUTE },
      { ticker: B, openTs: T, closeTs: T + 15 * MINUTE },
    ])
    for (let i = 0; i < 80; i++) {
      test.tick(SECOND)
      test.recorder.tick()
    }
    expect(test.link.refreshed).toEqual([])
    expect(test.link.restarts).toBe(0)
  })

  it("marks one market when a change does not fit its book, and reads that book again", () => {
    const test = setup()
    test.whole(A, B)
    test.tick(9_000)
    // Nothing rests at 55 cents, so nothing can be taken away there.
    test.delta(A, "yes", "0.5500", "-4.00")
    expect(test.lines.map(({ t }) => t)).toEqual(["delta", "gap"])
    expect(test.lines[1]).toMatchObject({
      cause: "book mismatch",
      scope: A,
      // In doubt since the last time Kalshi sent the whole book.
      fromTs: T,
      seenTs: T + 9_000,
    })
    expect(test.link.refreshed).toEqual([[A]])
    test.tick(200)
    test.snapshot(A, [["0.4000", "6.00"]])
    expect(test.lines.at(-1)).toMatchObject({ t: "resume", toTs: T + 9_200 })
    expect(test.recorder.hasGap).toBe(false)
  })

  it("marks the time in doubt when a fresh book differs from ours", () => {
    const test = setup()
    test.whole(A)
    test.tick(60_000)
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]])
    expect(test.lines.map(({ t }) => t)).toEqual(["gap", "snapshot", "resume"])
    expect(test.lines[0]).toMatchObject({
      cause: "book mismatch",
      scope: A,
      fromTs: T,
      seenTs: T + 60_000,
    })
    expect(test.logs.at(-1)).toContain("had drifted from Kalshi's")
  })

  it("logs in counts how a book differed, a second later, without a price or a size", () => {
    const test = setup(5 * MINUTE)
    test.whole(A)
    test.tick(60_000)
    test.delta(A, "yes", "0.4100", "3.00")
    test.tick(4 * MINUTE)
    test.recorder.tick()
    expect(test.link.refreshed).toEqual([[A]])
    test.tick(20)
    test.delta(A, "yes", "0.4200", "7.00")
    // Ours: 40, 41 and 42 cents, and 60. Kalshi's: 40 with another size, 42, 60 and 61.
    test.tick(20)
    test.snapshot(
      A,
      [
        ["0.4000", "9.00"],
        ["0.4200", "7.00"],
      ],
      [
        ["0.6000", "5.00"],
        ["0.6100", "2.00"],
      ]
    )
    expect(test.logs).toHaveLength(1)
    test.tick(300)
    test.delta(A, "yes", "0.4000", "1.00")
    test.recorder.tick()
    expect(test.logs).toHaveLength(1)
    test.tick(700)
    test.recorder.tick()
    expect(test.logs.slice(1)).toEqual([
      `Counts for the order book of ${A}. ` +
        "Levels only in ours: 1, only in Kalshi's: 1, with another size: 1. " +
        "Changes since the last whole book: 2, while waiting for this one: 1. " +
        "Kalshi's number on the last change: 3, on this book: 4. " +
        "Kalshi's clock on the last change: none, on this book: none. " +
        "Changes in the 1 s after it: 1.",
    ])
    // Once is enough, and nothing stays in memory.
    test.tick(SECOND)
    test.recorder.tick()
    expect(test.logs).toHaveLength(2)
  })

  it("says so when a book that differs came without being asked for", () => {
    const test = setup()
    test.whole(A)
    test.tick(60_000)
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]])
    test.recorder.follow([])
    test.tick(SECOND)
    test.recorder.tick()
    expect(test.logs.at(-1)).toContain("while waiting for this one: not asked.")
    expect(test.logs.at(-1)).toContain("last change: none, on this book: 2.")
    expect(test.logs.at(-1)).toContain("Changes in the 1 s after it: 0.")
  })

  it("takes Kalshi's empty book at the end of a market as a goodbye, not as a loss", () => {
    const test = setup()
    test.whole(A)
    test.recorder.onNews(
      test.frame("market_lifecycle_v2", {
        event_type: "determined",
        market_ticker: A,
        result: "yes",
      })
    )
    test.snapshot(A)
    expect(gapsOf(test.lines)).toEqual([])

    const late = setup()
    late.whole(B)
    late.tick(15 * MINUTE)
    late.snapshot(B)
    expect(gapsOf(late.lines)).toEqual([])
  })

  it("does not hold a gap open for a market that no longer trades", () => {
    const test = setup()
    test.whole(A, B)
    test.recorder.onNews(
      test.frame("market_lifecycle_v2", {
        event_type: "settled",
        market_ticker: A,
      })
    )
    test.recorder.lose("lost connection", T)
    test.snapshot(B, [["0.4000", "10.00"]])
    expect(only(test.lines, "resume")).toHaveLength(1)
    test.recorder.tick()
    expect(test.recorder.hasGap).toBe(false)
    expect(test.link.refreshed).toEqual([[B]])
  })

  it("holds every gap open until the list of markets was read again after the news broke off", () => {
    const test = setup()
    test.whole(A)
    test.tick(3_000)
    test.recorder.unlist("lost connection", T + 2_000)
    expect(test.lines).toEqual([
      expect.objectContaining({
        t: "gap",
        cause: "lost connection",
        scope: NEWS,
        fromTs: T + 2_000,
      }),
    ])
    test.recorder.tick()
    expect(test.recorder.hasGap).toBe(true)
    test.tick(1_000)
    test.recorder.listed("KXBTC15M")
    expect(test.lines.at(-1)).toMatchObject({ t: "resume", toTs: T + 4_000 })
    expect(test.recorder.hasGap).toBe(true)
    test.recorder.listed("KXBTCD")
    expect(test.recorder.hasGap).toBe(false)
  })

  it("forgets the gap of a market it no longer records", () => {
    const test = setup()
    test.whole(A, B)
    test.delta(A, "yes", "0.5500", "-4.00")
    expect(test.recorder.hasGap).toBe(true)
    test.follow(B)
    expect(test.recorder.hasGap).toBe(false)
  })
})

describe("stopping and starting again", () => {
  it("drops everything while paused, marks the gap and reads the books again after", () => {
    const test = setup()
    test.whole(A)
    test.tick(1_000)
    test.recorder.pause("disk full")
    test.recorder.pause("slow consumer")
    expect(gapsOf(test.lines)).toEqual([
      expect.objectContaining({ cause: "disk full", fromTs: T + 1_000 }),
    ])
    const before = test.lines.length
    test.delta(A, "yes", "0.4000", "1.00")
    test.snapshot(A, [["0.4000", "11.00"]])
    test.recorder.onTrade(
      test.frame("trade", { trade_id: "1", market_ticker: A })
    )
    test.recorder.onNews(
      test.frame("market_lifecycle_v2", { market_ticker: A })
    )
    test.recorder.tick()
    expect(test.lines).toHaveLength(before)
    expect(test.link.refreshed).toEqual([])

    test.tick(30_000)
    test.recorder.unpause()
    expect(test.link.refreshed).toEqual([[A]])
    test.snapshot(A, [["0.4000", "11.00"]])
    expect(test.lines.at(-1)).toMatchObject({ t: "resume", toTs: T + 31_000 })
  })
})

describe("the top of every hour", () => {
  it("repeats the open gaps and writes every exact book, so one file is enough to rebuild them", () => {
    const test = setup()
    test.whole(A, B)
    test.delta(A, "yes", "0.4100", "2.00")
    test.delta(A, "no", "0.6000", "-5.00")
    test.delta(B, "yes", "0.9000", "-1.00")
    test.lines.length = 0
    test.tick(MINUTE)
    test.recorder.startHour("KXBTC15M")
    expect(test.lines).toEqual([
      expect.objectContaining({ t: "gap", scope: B, carried: true }),
      {
        t: "snapshot",
        ts: T - 4,
        seenTs: T + MINUTE,
        sentTs: null,
        seq: null,
        src: "checkpoint",
        msg: {
          market_ticker: A,
          yes_dollars_fp: [
            ["0.4100", "2.00"],
            ["0.4000", "10.00"],
          ],
          no_dollars_fp: [],
        },
      },
    ])
    // A reader that starts with this file gets the same book as one that saw it all.
    const replay = replayBooks()
    for (const line of test.lines) replay.apply(line)
    expect(replay.book(A)).toMatchObject({
      bids: [
        { price: 4_100, qty: 200 },
        { price: 4_000, qty: 1_000 },
      ],
      asks: [],
    })
    expect(replay.book(B)).toBeNull()
  })

  it("writes nothing for a family without markets or gaps", () => {
    const test = setup()
    test.whole(A)
    test.recorder.startHour("KXBTCD")
    expect(test.lines).toEqual([])
  })
})

describe("comparing books with Kalshi", () => {
  it("asks for every exact book again from time to time", () => {
    const test = setup(5 * MINUTE)
    test.whole(A, B)
    test.tick(5 * MINUTE - 1)
    test.recorder.tick()
    expect(test.link.refreshed).toEqual([])
    test.tick(1)
    test.recorder.tick()
    expect(test.link.refreshed).toEqual([[A, B]])
    test.tick(SECOND)
    test.recorder.tick()
    expect(test.link.refreshed).toHaveLength(1)
  })

  it("leaves it while a gap is open or the connection is down", () => {
    const test = setup(MINUTE)
    test.whole(A)
    test.link.open = false
    test.tick(2 * MINUTE)
    test.recorder.tick()
    expect(test.link.refreshed).toEqual([])

    // The connection is up and no book is missing. Only the news about markets has a gap.
    const other = setup(MINUTE)
    other.whole(A)
    other.recorder.unlist("slow consumer", T)
    other.tick(2 * MINUTE)
    other.recorder.tick()
    expect(other.link.refreshed).toEqual([])
    other.recorder.listed("KXBTC15M")
    other.recorder.listed("KXBTCD")
    other.recorder.tick()
    expect(other.link.refreshed).toEqual([[A]])
  })

  it("counts what it holds, so that a test can see that nothing piles up", () => {
    const test = setup()
    test.whole(A, B)
    expect(test.recorder.held).toBe(4)
    test.follow()
    expect(test.recorder.held).toBe(2)
  })
})

describe("a fresh book from another moment than ours", () => {
  /** One exact book at clock 100, and a comparison that is on its way. */
  function asked() {
    const test = setup(5 * MINUTE)
    test.whole(A)
    test.snapshot(A, [["0.4000", "10.00"]], [["0.6000", "5.00"]], 100)
    test.tick(5 * MINUTE)
    test.recorder.tick()
    expect(test.link.refreshed).toEqual([[A]])
    test.lines.length = 0
    return test
  }

  /** What a reader of the file makes of it, which has to be what Kalshi has. */
  const rebuilt = (lines: readonly Line[]) => {
    const replay = replayBooks()
    for (const line of lines) replay.apply(line)
    const book = replay.book(A)
    return (
      book && {
        bids: book.bids.map(({ price, qty }) => [price, qty]),
        asks: book.asks.map(({ price, qty }) => [price, qty]),
      }
    )
  }

  it("marks nothing for an older one that is ours without the last changes, and keeps those changes", () => {
    const test = asked()
    test.delta(A, "yes", "0.4100", "3.00", 101)
    test.delta(A, "yes", "0.4000", "-10.00", 102)
    test.tick(20)
    test.snapshot(
      A,
      [
        ["0.4000", "10.00"],
        ["0.4100", "3.00"],
      ],
      [["0.6000", "5.00"]],
      101
    )
    // Taken from the older book alone, 41 cents would hold too, but 40 cents would be back.
    test.delta(A, "yes", "0.4100", "-1.00", 103)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toEqual([])
    expect(test.recorder.hasGap).toBe(false)
    expect(only(test.lines, "snapshot").map(({ src }) => src)).toEqual([
      "kalshi",
      "checkpoint",
    ])
    expect(rebuilt(test.lines)).toEqual({
      bids: [[4_100, 200]],
      asks: [[6_000, 500]],
    })
    test.tick(5 * MINUTE)
    test.recorder.tick()
    expect(test.logs).toEqual([
      expect.stringContaining("1 fresh order books were from another moment"),
    ])
  })

  it("marks nothing for a newer one once the changes that it holds have come, and counts none of them twice", () => {
    const test = asked()
    test.tick(20)
    test.snapshot(A, [["0.4100", "3.00"]], [["0.6000", "5.00"]], 102)
    expect(gapsOf(test.lines)).toEqual([])
    test.delta(A, "yes", "0.4100", "3.00", 101)
    test.delta(A, "yes", "0.4000", "-10.00", 102)
    test.delta(A, "no", "0.6000", "-2.00", 103)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toEqual([])
    expect(rebuilt(test.lines)).toEqual({
      bids: [[4_100, 300]],
      asks: [[6_000, 300]],
    })
    // Our own copy at the top of an hour is the same.
    test.lines.length = 0
    test.recorder.startHour("KXBTC15M")
    expect(rebuilt(test.lines)).toEqual({
      bids: [[4_100, 300]],
      asks: [[6_000, 300]],
    })
  })

  it("says in our own copy which changes it holds, when an hour begins before they have come", () => {
    const test = asked()
    test.snapshot(A, [["0.4100", "3.00"]], [["0.6000", "5.00"]], 102)
    test.lines.length = 0
    test.recorder.startHour("KXBTC15M")
    test.delta(A, "yes", "0.4100", "3.00", 101)
    test.delta(A, "yes", "0.4000", "-10.00", 102)
    test.delta(A, "yes", "0.4100", "1.00", 103)
    expect(rebuilt(test.lines)).toEqual({
      bids: [[4_100, 400]],
      asks: [[6_000, 500]],
    })
  })

  it("marks the time a second later when both have the same clock and no other change with it comes", () => {
    const test = asked()
    test.tick(20)
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]], 100)
    expect(gapsOf(test.lines)).toEqual([])
    test.tick(SECOND)
    test.recorder.tick()
    expect(test.lines.map(({ t }) => t)).toEqual([
      "snapshot",
      "gap",
      "snapshot",
      "resume",
    ])
    expect(test.lines[1]).toMatchObject({ cause: "book mismatch", fromTs: T })
  })

  it("marks nothing when the book comes between two changes with the same clock", () => {
    const test = asked()
    test.delta(A, "yes", "0.4000", "1.00", 101)
    test.snapshot(
      A,
      [
        ["0.4000", "11.00"],
        ["0.4100", "2.00"],
      ],
      [["0.6000", "5.00"]],
      101
    )
    test.delta(A, "yes", "0.4100", "2.00", 101)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toEqual([])
    test.lines.splice(0, 1)
    expect(rebuilt(test.lines)).toEqual({
      bids: [
        [4_100, 200],
        [4_000, 1_100],
      ],
      asks: [[6_000, 500]],
    })
  })

  it("counts every change after Kalshi's clock went down while the connection stayed open", () => {
    const test = setup(5 * MINUTE)
    test.whole(A)
    test.snapshot(A, [["0.4000", "10.00"]], [["0.6000", "5.00"]], 5_000)
    test.tick(2 * MINUTE)
    test.delta(A, "yes", "0.4000", "5.00", 10)
    const now = { bids: [[4_000, 1_500]], asks: [[6_000, 500]] }
    expect(rebuilt(test.lines)).toEqual(now)
    const before = test.lines.length
    test.recorder.startHour("KXBTC15M")
    expect(rebuilt(test.lines.slice(before))).toEqual(now)
    // The next comparison goes by the new clock.
    test.tick(3 * MINUTE)
    test.recorder.tick()
    expect(test.link.refreshed).toEqual([[A]])
    test.snapshot(A, [["0.4000", "15.00"]], [["0.6000", "5.00"]], 10)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines.slice(before))).toEqual([])
    expect(test.logs).toEqual([])
  })

  it("marks the time when an older one differs in more than the changes since", () => {
    const test = asked()
    test.delta(A, "yes", "0.4100", "3.00", 101)
    test.tick(20)
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]], 100)
    expect(test.lines.map(({ t }) => t)).toEqual([
      "delta",
      "gap",
      "snapshot",
      "snapshot",
      "resume",
    ])
    expect(rebuilt(test.lines)).toEqual({
      bids: [
        [4_100, 300],
        [4_000, 900],
      ],
      asks: [[6_000, 500]],
    })
  })

  it.each([
    ["a second later when nothing explains one with the same clock", "tick"],
    ["with the next change after it", "delta"],
    ["when the connection is lost meanwhile", "lose"],
    ["when the recorder stops meanwhile", "stop"],
    ["when the market is dropped meanwhile", "drop"],
  ] as const)("marks the time %s", (_, then) => {
    const test = asked()
    test.tick(20)
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]], 100)
    expect(gapsOf(test.lines)).toEqual([])
    if (then === "tick") {
      test.tick(SECOND - 1)
      test.recorder.tick()
      expect(gapsOf(test.lines)).toEqual([])
      test.tick(1)
      test.recorder.tick()
    } else if (then === "delta") test.delta(A, "yes", "0.4000", "1.00", 106)
    else if (then === "lose") test.recorder.lose("lost connection", test.now())
    else if (then === "stop") test.recorder.stop()
    else test.recorder.follow([])
    expect(gapsOf(test.lines)[0]).toMatchObject({
      cause: "book mismatch",
      scope: A,
      fromTs: T,
      seenTs: test.now(),
    })
    expect(only(test.lines, "resume")[0]).toMatchObject({ toTs: test.now() })
    expect(test.logs[0]).toContain("had drifted from Kalshi's")
    if (then !== "delta" && then !== "tick") return
    // After the gap the file holds the book again, and the next change goes on from there.
    if (then === "tick") test.delta(A, "yes", "0.4000", "1.00", 106)
    expect(rebuilt(test.lines)).toEqual({
      bids: [[4_000, 1_000]],
      asks: [[6_000, 500]],
    })
    test.tick(SECOND)
    test.recorder.tick()
    expect(test.logs[1]).toContain(
      "Kalshi's clock on the last change: 100, on this book: 100."
    )
  })

  it("marks nothing for a newer one with one more change that Kalshi never sends by itself, and says how many there were", () => {
    const test = asked()
    test.delta(A, "yes", "0.4000", "1.00", 101)
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]], 105)
    test.delta(A, "yes", "0.4000", "1.00", 106)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toEqual([])
    expect(rebuilt(test.lines)).toEqual({
      bids: [[4_000, 1_000]],
      asks: [[6_000, 500]],
    })
    test.tick(5 * MINUTE)
    test.recorder.tick()
    expect(test.logs).toEqual([
      expect.stringContaining("1 fresh order books held the newest change"),
    ])
    // The next one is explained too: changes came in between.
    test.snapshot(A, [["0.4000", "4.00"]], [["0.6000", "5.00"]], 107)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toEqual([])
  })

  it("marks the time since the first when a second newer one differs and no change came in between", () => {
    const test = asked()
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]], 105)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toEqual([])
    test.tick(5 * MINUTE)
    test.recorder.tick()
    test.snapshot(A, [["0.4000", "8.00"]], [["0.6000", "5.00"]], 109)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toMatchObject([
      { cause: "book mismatch", scope: A, fromTs: T },
    ])
  })

  it("marks the time when a newer one differs in more levels than one action changes", () => {
    const test = asked()
    const many = Array.from({ length: 21 }, (_, i) => [
      `0.${String(1_000 + 100 * i)}`,
      "1.00",
    ])
    test.snapshot(
      A,
      [...many, ["0.4000", "10.00"]],
      [["0.6000", "5.00"]],
      105
    )
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toHaveLength(1)
  })

  it("marks the time when a change that a newer one holds does not fit ours", () => {
    const test = asked()
    test.snapshot(A, [["0.4000", "10.00"]], [["0.6000", "5.00"]], 102)
    expect(gapsOf(test.lines)).toEqual([])
    test.snapshot(A, [["0.4000", "9.00"]], [["0.6000", "5.00"]], 105)
    test.delta(A, "yes", "0.5500", "-1.00", 104)
    test.tick(SECOND)
    test.recorder.tick()
    expect(gapsOf(test.lines)).toHaveLength(1)
  })

  it("reads a book again after a change that did not fit, without losing what came while it was on its way", () => {
    const test = setup()
    test.whole(A)
    test.snapshot(A, [["0.4000", "10.00"]], [["0.6000", "5.00"]], 100)
    test.delta(A, "yes", "0.5500", "-4.00", 101)
    test.delta(A, "yes", "0.4000", "2.00", 102)
    test.tick(50)
    test.snapshot(
      A,
      [
        ["0.4000", "10.00"],
        ["0.5500", "6.00"],
      ],
      [["0.6000", "5.00"]],
      100
    )
    expect(rebuilt(test.lines)).toEqual({
      bids: [
        [5_500, 200],
        [4_000, 1_200],
      ],
      asks: [[6_000, 500]],
    })
    expect(test.recorder.hasGap).toBe(false)
    expect(test.recorder.held).toBe(3)
  })
})
