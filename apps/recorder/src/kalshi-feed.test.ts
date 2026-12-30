import type { Book } from "@ktrader/core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { Following, TAIL } from "./following"
import { MINUTE } from "./format"
import type { GapCause, Line } from "./format"
import { breakCause, KalshiFeed } from "./kalshi-feed"
import { bookAt } from "./replay"
import { FAST, marketOf, NOON, startExchange } from "./testing/exchange"
import type { TestExchange } from "./testing/exchange"
import { only, until } from "./testing/files"

interface Running extends TestExchange {
  feed: KalshiFeed
  /** Everything written, by stream. */
  lines: Map<string, Line[]>
  of(family?: string): Line[]
  logs: string[]
  whole(): Promise<void>
  /** From now on the test calls `feed.tick` itself. */
  stopTicking(): void
}

const stop: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const one of stop.splice(0)) await one()
})

async function run(
  options: {
    families?: string[]
    start?: number
    verifyMs?: number
    booksOnAdd?: boolean
    answerDelayMs?: number
    /** Moves the feed's clock on by a millisecond each time it is read, as on a machine that is slow. */
    slow?: boolean
    before?: (test: TestExchange) => void
  } = {}
): Promise<Running> {
  const families = options.families ?? ["KXBTC15M"]
  const test = await startExchange(options.start, {
    booksOnAdd: options.booksOnAdd,
    answerDelayMs: options.answerDelayMs,
  })
  options.before?.(test)
  const lines = new Map<string, Line[]>()
  const logs: string[] = []
  const now = (): number => {
    if (options.slow) test.clock.jump(1)
    return test.clock.now()
  }
  const feed = new KalshiFeed({
    credentials: test.exchange.credentials,
    url: test.exchange.hosts.socket,
    rest: test.rest,
    families,
    write: (stream, line) => {
      lines.set(stream, [...(lines.get(stream) ?? []), line])
    },
    now,
    log: (_, message) => logs.push(message),
    verifyMs: options.verifyMs ?? 0,
    listMs: 5 * MINUTE,
    timing: FAST,
  })
  feed.start(() => null)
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
    of: (family = "KXBTC15M") => lines.get(family) ?? [],
    whole: () => until(() => !feed.contracts.hasGap, "the gaps to end", 15_000),
    stopTicking: () => {
      clearInterval(timer)
    },
  }
}

const causes = (lines: readonly Line[]): GapCause[] =>
  only(lines, "gap").map(({ cause }) => cause)

describe("recording Kalshi's contracts from its socket", () => {
  it("reads the whole book first, then every change and every trade, each with both times", async () => {
    const spec = marketOf("KXBTC15M", NOON)
    const test = await run({
      start: NOON + MINUTE,
      before: ({ exchange }) => {
        exchange.floor.addMarket(spec)
        exchange.floor.setBook(spec.ticker, {
          bid: [[4_000, 1_000]],
          ask: [[6_000, 500]],
        })
      },
    })
    await test.whole()
    const { floor } = test.exchange
    floor.setBook(spec.ticker, { bid: [[4_100, 300]], ask: [[6_000, 500]] })
    floor.trade(spec.ticker, "yes", 6_000, 200)
    await until(() => only(test.of(), "trade").length > 0, "the trade")

    const lines = test.of()
    expect(lines.map(({ t }) => t).slice(0, 4)).toEqual([
      "gap",
      "follow",
      "snapshot",
      "resume",
    ])
    expect(only(lines, "follow")[0]).toMatchObject({
      ticker: spec.ticker,
      openTs: spec.openTs,
      closeTs: spec.closeTs,
    })
    expect(only(lines, "snapshot")[0]).toMatchObject({
      src: "kalshi",
      msg: {
        market_ticker: spec.ticker,
        yes_dollars_fp: [["0.4000", "10.00"]],
        // The NO side is on the YES scale: an offer at 60 cents.
        no_dollars_fp: [["0.6000", "5.00"]],
      },
    })
    const deltas = only(lines, "delta")
    expect(
      deltas.map(({ msg }) => [msg.side, msg.price_dollars, msg.delta_fp])
    ).toEqual([
      ["yes", "0.4000", "-10.00"],
      ["yes", "0.4100", "3.00"],
      ["no", "0.6000", "-2.00"],
    ])
    const [trade] = only(lines, "trade")
    expect(trade?.msg).toMatchObject({
      market_ticker: spec.ticker,
      count_fp: "2.00",
      yes_price_dollars: "0.6000",
    })
    for (const line of [...deltas, trade]) {
      // Kalshi's own time, then the time it was sent, then the time it arrived.
      expect(line?.ts).toBe(line?.msg.ts_ms)
      expect(line?.sentTs).toBeGreaterThanOrEqual(line?.ts ?? Infinity)
      expect(line?.seenTs).toBeGreaterThanOrEqual(line?.sentTs ?? Infinity)
      expect(line?.seq).toBeGreaterThan(0)
    }
    expect(test.feed.status()).toMatchObject({
      isOpen: true,
      markets: 1,
      hasGap: false,
      problems: [],
    })
  })

  it("records every family in a file of its own", async () => {
    const families = [
      "KXBTC15M",
      "KXBTCD",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
      "KXCRYPTOLEAD15M",
    ]
    const specs = families.map((family) => marketOf(family, NOON))
    const test = await run({
      families,
      start: NOON + MINUTE,
      before: ({ exchange }) => {
        for (const spec of specs) exchange.floor.addMarket(spec)
      },
    })
    await test.whole()
    for (const spec of specs)
      test.exchange.floor.setBook(spec.ticker, { bid: [[3_000, 100]] })
    await until(
      () => families.every((family) => only(test.of(family), "delta").length),
      "a change in every family"
    )
    for (const [i, family] of families.entries()) {
      const tickers = test
        .of(family)
        .flatMap((line) => ("msg" in line ? [line.msg.market_ticker] : []))
      expect(new Set(tickers)).toEqual(new Set([specs[i]?.ticker]))
    }
    expect(test.feed.contracts.followed.sort()).toEqual(
      specs.map(({ ticker }) => ticker).sort()
    )
  })

  it("asks for the book itself when Kalshi does not send it for a market added later", async () => {
    const first = marketOf("KXBTC15M", NOON)
    const next = marketOf("KXBTC15M", NOON + 15 * MINUTE)
    const test = await run({
      start: NOON + MINUTE,
      booksOnAdd: false,
      before: ({ exchange }) => {
        exchange.floor.addMarket(first)
      },
    })
    await test.whole()
    test.exchange.floor.addMarket(next)
    test.exchange.floor.setBook(next.ticker, { bid: [[2_000, 100]] })
    test.exchange.announce({
      event_type: "created",
      market_ticker: next.ticker,
    })
    await until(
      () =>
        only(test.of(), "snapshot").some(
          ({ msg }) => msg.market_ticker === next.ticker
        ),
      "the book of the market that was added"
    )
    expect(
      test.exchange.commands.some(
        (command) =>
          (command.params as { action?: string } | undefined)?.action ===
          "get_snapshot"
      )
    ).toBe(true)
  })
})

describe("following the markets", () => {
  it("follows a new market the moment the news names it", async () => {
    const first = marketOf("KXBTC15M", NOON)
    const next = marketOf("KXBTC15M", NOON + 15 * MINUTE)
    const test = await run({
      start: NOON + 14 * MINUTE,
      before: ({ exchange }) => {
        exchange.floor.addMarket(first)
      },
    })
    await test.whole()
    const asked = test.exchange.requests.length

    test.exchange.floor.addMarket(next)
    test.exchange.announce({
      event_type: "created",
      market_ticker: next.ticker,
    })
    await until(
      () => test.feed.contracts.followed.includes(next.ticker),
      "the new market to be followed"
    )
    await until(
      () =>
        only(test.of(), "snapshot").some(
          ({ msg }) => msg.market_ticker === next.ticker
        ),
      "its first book"
    )
    // The news itself is recorded too, and the list is read to learn when it opens.
    expect(only(test.of(), "market").at(-1)?.msg).toEqual({
      event_type: "created",
      market_ticker: next.ticker,
    })
    await until(
      () => test.exchange.requests.length > asked,
      "the list to be read again"
    )
    await until(
      () =>
        only(test.of(), "follow").length === 2 &&
        test.feed.contracts.followed.length === 2,
      "both markets"
    )
  })

  it("works out what to follow once for a whole ladder that is announced one by one", async () => {
    const test = await run({ families: ["KXINXU"], start: NOON + MINUTE })
    await test.whole()
    test.stopTicking()
    const worked = vi.spyOn(Following.prototype, "wanted")
    for (let i = 0; i < 300; i++)
      test.exchange.announce({
        event_type: "created",
        market_ticker: `KXINXU-NEW-T${i}`,
        open_ts: NOON / 1_000,
        close_ts: (NOON + 60 * MINUTE) / 1_000,
      })
    await until(
      () => only(test.of("KXINXU"), "market").length === 300,
      "the news of every new market"
    )
    expect(worked).toHaveBeenCalledTimes(0)
    // The next tick follows them all, without waiting for the second to be over.
    test.feed.tick()
    expect(worked).toHaveBeenCalledTimes(1)
    expect(test.feed.contracts.followed).toHaveLength(300)
  })

  it("finds a new market in the list when the news did not name it, and drops the closed one", async () => {
    const first = marketOf("KXBTC15M", NOON)
    const next = marketOf("KXBTC15M", NOON + 15 * MINUTE)
    const test = await run({
      start: NOON + 10 * MINUTE,
      before: ({ exchange }) => {
        exchange.floor.addMarket(first)
      },
    })
    await test.whole()
    expect(test.feed.contracts.followed).toEqual([first.ticker])

    // Kalshi lists the next market without a word. A minute before the close the list is read.
    test.exchange.floor.addMarket(next)
    test.clock.jump(4 * MINUTE + 5_000)
    await until(
      () => test.feed.contracts.followed.includes(next.ticker),
      "the next market to be found"
    )
    expect(test.feed.contracts.followed.sort()).toEqual(
      [first.ticker, next.ticker].sort()
    )

    test.clock.jump(MINUTE + TAIL)
    await until(
      () => !test.feed.contracts.followed.includes(first.ticker),
      "the closed market to be dropped"
    )
    expect(only(test.of(), "unfollow").map(({ ticker }) => ticker)).toEqual([
      first.ticker,
    ])
    await test.whole()
    // Kalshi is told to stop sending it, or after a new connection is no longer asked for it.
    await until(() => {
      const last = test.exchange.commands
        .map(
          (command) =>
            command.params as { market_tickers?: string[]; action?: string }
        )
        .findLast((params) => params.market_tickers !== undefined)
      const [ticker, more] = last?.market_tickers ?? []
      return (
        more === undefined &&
        ticker === (last?.action === "delete_markets" ? first : next).ticker
      )
    }, "the closed market to be taken off the channel")
  })

  it("says so when the list cannot be read, goes on with the news and recovers", async () => {
    const first = marketOf("KXBTC15M", NOON)
    const test = await run({
      start: NOON + MINUTE,
      before: ({ exchange }) => {
        exchange.floor.addMarket(first)
        exchange.trouble(
          "GET /markets",
          { kind: "refused", status: 503, code: "service_unavailable" },
          8
        )
      },
    })
    const listProblem = (): string | undefined =>
      test.feed.status().problems.find((problem) => problem.includes("list"))
    await until(() => listProblem() !== undefined, "the problem to show")
    expect(listProblem()).toContain(
      "The list of KXBTC15M markets cannot be read"
    )
    expect(test.logs[0]).toContain(
      "Markets that open meanwhile are found through the news channel."
    )
    expect(test.feed.contracts.hasGap).toBe(true)

    test.exchange.announce({
      event_type: "created",
      market_ticker: first.ticker,
    })
    await until(
      () => test.feed.contracts.followed.includes(first.ticker),
      "the market from the news"
    )
    test.clock.jump(10_000)
    await test.whole()
    expect(test.feed.status().problems).toEqual([])
    expect(test.logs.at(-1)).toBe(
      "The list of KXBTC15M markets can be read again."
    )
  })

  it("takes a family without an open market for one that rests: no problem, no open gap, and it goes on by itself", async () => {
    const test = await run({
      families: ["KXBTC15M", "KXGOLD15M", "KXGOLDH"],
      start: NOON + MINUTE,
      before: ({ exchange }) => {
        exchange.floor.addMarket(
          marketOf("KXBTC15M", NOON, { closeTs: NOON + 30 * 60 * MINUTE })
        )
        exchange.floor.addMarket(marketOf("KXGOLD15M", NOON + 600 * MINUTE))
      },
    })
    await test.whole()
    for (const family of ["KXGOLD15M", "KXGOLDH"])
      expect(test.of(family).map(({ t }) => t)).toEqual(["gap", "resume"])
    expect(test.feed.status()).toMatchObject({ problems: [], hasGap: false })

    // Hours later it still rests, and then its first market opens.
    test.clock.jump(500 * MINUTE)
    await test.whole()
    expect(test.feed.status().problems).toEqual([])
    test.clock.jump(100 * MINUTE)
    await until(
      () => only(test.of("KXGOLD15M"), "snapshot").length > 0,
      "the first book after the rest"
    )
  })

  it("records the contract of a day in a ladder from two minutes before its last hour, with a whole book", async () => {
    const daily = marketOf("KXETHD", NOON - 23 * 60 * MINUTE, {
      closeTs: NOON + 120 * MINUTE,
    })
    const test = await run({
      families: ["KXETHD"],
      start: NOON,
      before: ({ exchange }) => {
        exchange.floor.addMarket(daily)
      },
    })
    await test.whole()
    test.clock.jump(57 * MINUTE)
    await until(
      () => test.exchange.requests.length > 1,
      "the list to be read again"
    )
    expect(only(test.of("KXETHD"), "follow")).toEqual([])
    test.clock.jump(MINUTE)
    await until(
      () => only(test.of("KXETHD"), "snapshot").length > 0,
      "the book of the last hour"
    )
    expect(only(test.of("KXETHD"), "follow")).toMatchObject([
      { ticker: daily.ticker, closeTs: NOON + 120 * MINUTE },
    ])
    await test.whole()
  })

  it("asks for a ladder's contracts three hours ahead, and for any other family's eight days", async () => {
    const start = NOON + MINUTE
    const test = await run({ families: ["KXBTC15M", "KXETHD"], start })
    await test.whole()
    const ahead = new Map(
      test.exchange.requests
        .filter(({ call }) => call === "GET /markets")
        .map(({ query }) => [
          query.series_ticker,
          Math.round((Number(query.max_close_ts) - start / 1_000) / 60) * 60,
        ])
    )
    expect(ahead.get("KXETHD")).toBe(3 * 3_600)
    expect(ahead.get("KXBTC15M")).toBe(8 * 86_400)
  })
})

describe("after every loss", () => {
  async function running(start = NOON + MINUTE) {
    const spec = marketOf("KXBTC15M", NOON, {
      closeTs: start + 60 * MINUTE,
    })
    const test = await run({
      start,
      before: ({ exchange }) => {
        exchange.floor.addMarket(spec)
        exchange.floor.setBook(spec.ticker, { bid: [[4_000, 1_000]] })
      },
    })
    await test.whole()
    const before = test.of().length
    return { test, spec, since: () => test.of().slice(before) }
  }

  it("marks a lost connection and reads the full book again", async () => {
    const { test, spec, since } = await running()
    const lostAt = test.clock.now()
    // Changed while nobody was listening: only a fresh book can show it.
    test.exchange.refuse = 503
    test.exchange.disconnect()
    await until(() => causes(since()).length > 0, "the gap to begin")
    test.exchange.floor.setBook(spec.ticker, { bid: [[4_200, 700]] })
    test.exchange.refuse = null
    await test.whole()

    const lines = since()
    expect(causes(lines)).toEqual(["lost connection"])
    const [gap] = only(lines, "gap")
    // Whole until the last thing that was heard, which is before the cut.
    expect(gap?.fromTs).toBeLessThanOrEqual(lostAt)
    expect(gap?.fromTs).toBeGreaterThan(lostAt - 1_000)
    expect(gap?.seenTs).toBeGreaterThanOrEqual(lostAt)
    const kinds = lines.map(({ t }) => t)
    expect(kinds.indexOf("snapshot")).toBeGreaterThan(kinds.indexOf("gap"))
    expect(kinds.at(-1)).toBe("resume")
    expect(only(lines, "snapshot").at(-1)).toMatchObject({
      src: "kalshi",
      msg: { yes_dollars_fp: [["0.4200", "7.00"]] },
    })
    expect(only(lines, "resume")[0]?.id).toBe(gap?.id)
    expect(test.exchange.connections).toBe(2)
    expect(test.feed.status().problems).toEqual([])
  })

  it("marks a hole in Kalshi's numbering as a sequence gap", async () => {
    const { test, spec, since } = await running()
    test.exchange.skip("orderbook_delta")
    test.exchange.floor.setBook(spec.ticker, { bid: [[4_000, 900]] })
    test.exchange.floor.setBook(spec.ticker, { bid: [[4_000, 800]] })
    await until(() => causes(since()).length > 0, "the gap to begin")
    await test.whole()
    expect(causes(since())).toEqual(["sequence gap"])
    expect(only(since(), "snapshot").at(-1)?.msg).toMatchObject({
      yes_dollars_fp: [["0.4000", "8.00"]],
    })
    expect(test.exchange.connections).toBe(1)
  })

  it("marks a channel that Kalshi closed on us as a slow consumer", async () => {
    const { test, since } = await running()
    test.exchange.endChannel("orderbook_delta")
    await until(() => causes(since()).length > 0, "the gap to begin")
    await test.whole()
    expect(causes(since())).toEqual(["slow consumer"])
    expect(only(since(), "snapshot")).toHaveLength(1)
  })

  it("marks lost trades as well, though the books were never in doubt for long", async () => {
    const { test, spec, since } = await running()
    test.exchange.floor.setBook(spec.ticker, { ask: [[6_000, 900]] })
    // Kalshi numbers from the first message on, so one trade has to get through first.
    test.exchange.floor.trade(spec.ticker, "yes", 6_000, 100)
    await until(() => only(since(), "trade").length === 1, "the first trade")
    test.exchange.skip("trade")
    test.exchange.floor.trade(spec.ticker, "yes", 6_000, 100)
    test.exchange.floor.trade(spec.ticker, "yes", 6_000, 100)
    await until(() => causes(since()).length > 0, "the gap to begin")
    await test.whole()
    expect(causes(since())).toEqual(["sequence gap"])
    expect(only(since(), "trade")).toHaveLength(2)
  })

  it("calls a loss during Kalshi's weekly maintenance by its name", async () => {
    // A Thursday, half past three in the morning in New York.
    const { test, since } = await running(Date.parse("2027-01-07T08:30:00Z"))
    test.exchange.refuse = 503
    test.exchange.disconnect()
    await until(() => causes(since()).length > 0, "the gap to begin")
    expect(causes(since())).toEqual(["maintenance"])
    // Expected, so not a problem to report.
    expect(test.feed.status()).toMatchObject({ isOpen: false, problems: [] })
    test.exchange.refuse = null
    await test.whole()
  })

  it("reports a connection that is down outside the maintenance window", async () => {
    const { test } = await running()
    test.exchange.refuse = 503
    test.exchange.disconnect()
    await until(() => !test.feed.status().isOpen, "the connection to drop")
    expect(test.feed.status().problems).toHaveLength(1)
    test.exchange.refuse = null
    await test.whole()
  })

  it("reads the lists again when news about markets was lost, and holds the gap until then", async () => {
    const { test, since } = await running()
    const asked = test.exchange.requests.length
    const [lost, heard] = [1, 2].map((i) =>
      marketOf("KXBTC15M", NOON + i * 15 * MINUTE)
    )
    for (const spec of [lost, heard]) {
      if (spec) test.exchange.floor.addMarket(spec)
    }
    // Kalshi numbers from the first message on, so one piece of news has to get through first.
    test.exchange.announce({
      event_type: "activated",
      market_ticker: "KXDOGE-A",
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    test.exchange.skip("market_lifecycle_v2")
    test.exchange.announce({
      event_type: "created",
      market_ticker: lost?.ticker,
    })
    test.exchange.announce({
      event_type: "created",
      market_ticker: heard?.ticker,
    })
    await until(() => causes(since()).length > 0, "the gap to begin")
    await test.whole()
    expect(only(since(), "gap")[0]).toMatchObject({
      cause: "sequence gap",
      scope: "news",
    })
    expect(test.exchange.requests.length).toBeGreaterThan(asked)
    // The market whose news was lost is known all the same, from the list.
    expect(
      only(test.of(), "market").some(
        ({ msg }) => msg.market_ticker === lost?.ticker
      )
    ).toBe(false)
    test.clock.jump(13 * MINUTE)
    await until(
      () => test.feed.contracts.followed.includes(lost?.ticker ?? ""),
      "the market whose news was lost"
    )
  })

  it("does not doubt the last change that was written down before the connection was lost", async () => {
    const spec = marketOf("KXBTC15M", NOON)
    const test = await run({
      start: NOON + MINUTE,
      slow: true,
      before: ({ exchange }) => {
        exchange.floor.addMarket(spec)
      },
    })
    await test.whole()
    test.exchange.floor.setBook(spec.ticker, { bid: [[4_000, 1_000]] })
    await until(() => only(test.of(), "delta").length > 0, "the change")
    const before = test.of().length
    test.exchange.disconnect()
    await until(() => causes(test.of().slice(before)).length > 0, "the gap")

    const [change] = only(test.of(), "delta")
    const [gap] = only(test.of().slice(before), "gap")
    expect(gap?.cause).toBe("lost connection")
    expect(gap?.fromTs).toBeGreaterThanOrEqual(change?.seenTs ?? Infinity)
    const book = await bookAt(test.of(), spec.ticker, change?.seenTs ?? 0)
    expect(book?.bids).toMatchObject([{ price: 4_000, qty: 1_000 }])
  })

  it("dates the loss by the last message, also when the clock was set back before it", async () => {
    const spec = marketOf("KXBTC15M", NOON)
    const test = await run({
      start: NOON + MINUTE,
      before: ({ exchange }) => {
        exchange.floor.addMarket(spec)
      },
    })
    await test.whole()
    test.clock.jump(-5_000)
    const setBackAt = test.clock.now()
    test.exchange.floor.setBook(spec.ticker, { bid: [[4_000, 1_000]] })
    await until(
      () => only(test.of(), "delta").some(({ seenTs }) => seenTs >= setBackAt),
      "the change"
    )
    const before = test.of().length
    const lostAt = test.clock.now()
    test.exchange.disconnect()
    await until(() => causes(test.of().slice(before)).length > 0, "the gap")
    const [gap] = only(test.of().slice(before), "gap")
    expect(gap?.fromTs).toBeLessThanOrEqual(lostAt)
  })

  it("finds a book that went wrong without a trace by comparing it with a fresh one", async () => {
    const spec = marketOf("KXBTC15M", NOON)
    const test = await run({
      start: NOON + MINUTE,
      verifyMs: 150,
      before: ({ exchange }) => {
        exchange.floor.addMarket(spec)
        exchange.floor.setBook(spec.ticker, { bid: [[4_000, 1_000]] })
      },
    })
    await test.whole()
    const before = test.of().length
    // Lost and not even counted: the numbering shows nothing.
    test.exchange.skip("orderbook_delta", false)
    test.exchange.floor.setBook(spec.ticker, { bid: [[4_000, 400]] })
    await until(
      () => causes(test.of().slice(before)).length > 0,
      "the difference to be found"
    )
    const lines = test.of().slice(before)
    expect(causes(lines)).toEqual(["book mismatch"])
    expect(only(lines, "gap")[0]).toMatchObject({ scope: spec.ticker })
    await test.whole()
    expect(only(test.of(), "snapshot").at(-1)?.msg).toMatchObject({
      yes_dollars_fp: [["0.4000", "4.00"]],
    })
  })
})

describe("why a channel broke", () => {
  const thursday = Date.parse("2027-01-07T08:30:00Z")
  it.each([
    [false, false, NOON, "lost connection"],
    [false, false, thursday, "maintenance"],
    [true, false, NOON, "slow consumer"],
    [true, true, NOON, "sequence gap"],
  ] as const)(
    "open %s with the channel %s at %d is a %s",
    (isOpen, hasChannel, now, cause) => {
      const connection = { isOpen, has: (): boolean => hasChannel }
      expect(breakCause(connection, "orderbook_delta", now)).toBe(cause)
    }
  )
})

describe("rebuilding the books from what was recorded", () => {
  /** A small random number generator with a seed, so that a failure can be run again. */
  function seeded(seed: number): () => number {
    let state = seed
    return () => {
      state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32
      return state / 2 ** 32
    }
  }

  const levelsOf = (book: Book | null) =>
    book && {
      bid: book.bids.map(({ price, qty }) => [price, qty]),
      ask: book.asks.map(({ price, qty }) => [price, qty]),
    }

  it("gives the exchange's true book at random moments, also across gaps, and never a guess inside one", async () => {
    const random = seeded(20_261_228)
    const pick = (n: number): number => Math.floor(random() * n)
    const specs = [0, 1, 2].map((i) =>
      marketOf("KXBTC15M", NOON + i * 15 * MINUTE, {
        openTs: NOON,
        closeTs: NOON + 600 * MINUTE,
      })
    )
    const test = await run({
      start: NOON + MINUTE,
      // Kalshi takes a moment to answer, so every gap lasts long enough to be looked into.
      answerDelayMs: 40,
      before: ({ exchange }) => {
        for (const spec of specs) exchange.floor.addMarket(spec)
      },
    })
    const { floor } = test.exchange
    const truth = (ticker: string) => ({
      bid: floor.levels(ticker, "bid"),
      ask: floor.levels(ticker, "ask"),
    })
    await test.whole()

    interface Moment {
      seenTs: number
      /** Null inside a gap: nothing may be claimed there. */
      books: Map<string, ReturnType<typeof truth>> | null
    }
    const moments: Moment[] = []
    let sentinel = 0

    /** Changes the books at random: new levels, bigger and smaller ones, trades. */
    const churn = (): void => {
      for (let i = 0; i < 12; i++) {
        const { ticker } = specs[pick(specs.length)] ?? specs[0]!
        const bids = Array.from({ length: pick(4) }, () => [
          1_000 + 100 * pick(30),
          100 * (1 + pick(9)),
        ])
        const asks = Array.from({ length: pick(4) }, () => [
          5_000 + 100 * pick(30),
          100 * (1 + pick(9)),
        ])
        const unique = (levels: number[][]): [number, number][] => [
          ...new Map(levels.map(([price = 0, qty = 0]) => [price, qty])),
        ]
        floor.setBook(ticker, { bid: unique(bids), ask: unique(asks) })
        if (pick(3) === 0)
          floor.trade(ticker, "yes", 9_900, 100 * (1 + pick(3)))
        if (pick(3) === 0) floor.trade(ticker, "no", 100, 100 * (1 + pick(3)))
      }
    }

    /** Waits until everything the exchange sent so far has been recorded. */
    const caughtUp = async (): Promise<void> => {
      const { ticker } = specs[0]!
      const price = 9_000 + (++sentinel % 90) * 10
      floor.setBook(ticker, {
        ...truth(ticker),
        ask: [[price, 100 + sentinel]],
      })
      const mark = `${(100 + sentinel) / 100}`
      await until(
        () =>
          test
            .of()
            .some(
              (line) =>
                (line.t === "delta" || line.t === "snapshot") &&
                JSON.stringify(line.msg).includes(
                  `"${Number(mark).toFixed(2)}"`
                )
            ) && !test.feed.contracts.hasGap,
        "the recorder to catch up"
      )
    }

    const note = async (): Promise<void> => {
      await caughtUp()
      moments.push({
        // The moment of the last change to a book that was heard. What came after it, nobody
        // can vouch for: if the next thing is a loss on the books channel, the time since its
        // last message is in doubt, also when a trade or a note was written down in between.
        seenTs: Math.max(
          ...test
            .of()
            .filter(({ t }) => t === "delta" || t === "snapshot")
            .map(({ seenTs }) => seenTs)
        ),
        books: new Map(specs.map(({ ticker }) => [ticker, truth(ticker)])),
      })
      // The next line gets a later time than this moment.
      await new Promise((resolve) => setTimeout(resolve, 3))
    }

    const faults = [
      () => {
        test.exchange.disconnect()
      },
      () => {
        test.exchange.skip("orderbook_delta")
      },
      () => {
        test.exchange.endChannel("orderbook_delta")
      },
    ]
    for (let round = 0; round < 9; round++) {
      churn()
      await note()
      churn()
      await note()

      // A fault, and changes that are lost or arrive around it.
      faults[round % faults.length]?.()
      churn()
      await until(() => test.feed.contracts.hasGap, "the gap to begin")
      moments.push({ seenTs: test.clock.now(), books: null })
      churn()
      await test.whole()
    }
    churn()
    await note()

    const lines = test.of()
    expect(new Set(causes(lines))).toEqual(
      new Set(["restart", "lost connection", "sequence gap", "slow consumer"])
    )
    let exact = 0
    for (const { seenTs, books } of moments)
      for (const { ticker } of specs) {
        const rebuilt = levelsOf(await bookAt(lines, ticker, seenTs))
        if (books === null) expect(rebuilt).toBeNull()
        else {
          expect(rebuilt).toEqual(books.get(ticker))
          exact += 1
        }
      }
    expect(exact).toBe(19 * specs.length)
  }, 60_000)
})
