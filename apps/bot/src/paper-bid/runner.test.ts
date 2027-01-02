import type { Book, MarketSpec } from "@ktrader/core"
import type { Clock } from "@ktrader/live/clock"
import { describe, expect, it } from "vitest"

import { PaperBids } from "./bids"
import { LOOK_BACK, MINUTE, QUARTER } from "./forecast"
import type { Model } from "./forecast"
import type { BidLine } from "./records"
import { PaperBidRunner } from "./runner"

const CLOSE = Date.parse("2027-01-05T22:00:00Z")
const ticker = "KXETHD-27JAN0517-T2999.99"
const model: Model = {
  hours: Array.from({ length: 48 }, () => 1),
  looks: [1, 24].map((hours) => ({
    hours,
    weights: [0, 1, 0, 0, 0],
    nu: 5,
    size: 1,
  })),
}
const spec = {
  ticker,
  status: "open",
  closeTs: CLOSE,
  floorStrike: 2999.99,
  capStrike: null,
  floorInclusive: false,
  bands: [{ from: 100, to: 9900, step: 100 }],
} as unknown as MarketSpec

/** Lets what was promised arrive. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

async function setUp(
  startTs = CLOSE - 10 * 60 * MINUTE - 5_000,
  /** The lines that an earlier start left in the file of `CLOSE`. */
  left: BidLine[] = []
) {
  let now = startTs
  const timers: { at: number; every?: number; run: () => void }[] = []
  const add = (ms: number, run: () => void, every?: number) => {
    const timer = { at: now + ms, every, run }
    timers.push(timer)
    return () => void timers.splice(timers.indexOf(timer), 1)
  }
  const clock: Clock = {
    now: () => now,
    every: (ms, run) => add(ms, run, ms),
    after: (ms, run) => add(ms, run),
  }
  const world = {
    isLive: true,
    /** Our chance is a half at this price. */
    price: 3000 as number | null,
    bid: 3000,
    ask: 4000,
    levels: [spec],
  }
  const lines: BidLine[] = [...left]
  const said: string[] = []
  const book = (): Book => ({
    ticker,
    ts: now,
    bids: [{ price: world.bid, qty: 100 }],
    asks: [{ price: world.ask, qty: 100 }],
  })
  const runner: PaperBidRunner = new PaperBidRunner({
    coins: [
      {
        series: "KXETHD",
        model,
        prices: {
          at: (minuteTs) => {
            const quarters = new Map<number, number>()
            const last = Math.floor(minuteTs / QUARTER) * QUARTER
            for (let back = 0; back <= LOOK_BACK / QUARTER; back++)
              quarters.set(last - back * QUARTER, back % 2 ? 3000 : 3003)
            return Promise.resolve(
              world.price === null ? null : { price: world.price, quarters }
            )
          },
        },
      },
    ],
    clock,
    socket: {
      follow: ({ trades }) => {
        runner.onMarketEvent({ type: "complete", tickers: trades, seenTs: now })
      },
      book,
      status: () => ({
        isLive: world.isLive,
        clockGapMs: 0,
        problem: world.isLive ? null : "The line is down.",
      }),
    },
    levelsOf: () => Promise.resolve(world.levels.map((one) => ({ ...one }))),
    bids: (write) => new PaperBids(write),
    store: {
      read: (closeTs) => (closeTs === CLOSE ? [...lines] : []),
      write: (_, line) => lines.push(line),
    },
    say: (message) => said.push(message),
  })
  const run = async (ms: number): Promise<void> => {
    const until = now + ms
    for (;;) {
      await settle()
      const next = timers
        .filter(({ at }) => at <= until)
        .sort((a, b) => a.at - b.at)[0]
      if (!next) break
      now = next.at
      if (next.every) next.at += next.every
      else timers.splice(timers.indexOf(next), 1)
      next.run()
    }
    now = until
    await settle()
  }
  runner.start()
  await run(10_000)
  const reasons = () =>
    lines.flatMap((x) => (x.type === "ended" ? [x.reason] : []))
  return { world, lines, said, run, reasons, runner, now: () => now }
}

describe("PaperBidRunner", () => {
  it("bids one cent in front at the end of a minute", async () => {
    const { lines } = await setUp()
    expect(lines).toEqual([
      expect.objectContaining({
        type: "placed",
        side: "yes",
        price: 3100,
        minuteTs: CLOSE - 600 * MINUTE,
        ahead: 0,
      }),
    ])
  })

  it("moves the bid when the best bid moved", async () => {
    const { world, lines, run, reasons } = await setUp()
    world.bid = 3200
    await run(MINUTE)
    expect(reasons()).toEqual(["moved"])
    expect(lines).toContainEqual(
      expect.objectContaining({ type: "placed", price: 3300 })
    )
  })

  it.each([
    ["narrow", { ask: 3500 }],
    ["forecast", { price: 2900 }],
  ] as const)("takes the bid out: %s", async (reason, change) => {
    const { world, run, lines } = await setUp()
    Object.assign(world, change)
    await run(MINUTE)
    expect(lines).toContainEqual(
      expect.objectContaining({ type: "ended", reason })
    )
  })

  it("takes the bid out within a tick when the line is not live", async () => {
    const { world, run, reasons, said } = await setUp()
    world.isLive = false
    await run(4_000)
    expect(reasons()).toEqual(["stale_data"])
    expect(said).toEqual([
      "Kalshi's data is live.",
      "No bids. The line is down.",
    ])
  })

  it("takes the bid out when the coin's price does not come", async () => {
    const { world, run, reasons } = await setUp()
    world.price = null
    await run(MINUTE)
    expect(reasons()).toEqual([])
    await run(25_000)
    expect(reasons()).toEqual(["stale_data"])
  })

  it("takes the bid out after missed messages, a pause and a level that is gone", async () => {
    const missed = await setUp()
    missed.runner.onMarketEvent({
      type: "gap",
      stream: "trades",
      tickers: [ticker],
      seenTs: 0,
    })
    await missed.run(MINUTE * 2)
    // Nothing is placed until trades are complete again.
    expect(missed.lines.map(({ type }) => type)).toEqual(["placed", "ended"])

    const paused = await setUp()
    paused.runner.onEvent({
      type: "market",
      ticker,
      change: { status: "paused" },
    })
    await paused.run(5_000)
    expect(paused.reasons()).toEqual(["not_trading"])

    const gone = await setUp()
    gone.world.levels = []
    await gone.run(6 * MINUTE)
    expect(gone.reasons()).toEqual(["not_trading"])
  })

  it("has no bid in the last hour before the close", async () => {
    const { lines, run, reasons } = await setUp(CLOSE - 61 * MINUTE - 5_000)
    expect(lines).toHaveLength(1)
    await run(3 * MINUTE)
    expect(reasons()).toEqual(["closing"])
    const [end] = lines.filter((x) => x.type === "ended")
    expect(end?.ts).toBeLessThan(CLOSE - 60 * MINUTE + 1_000)
    await run(50 * MINUTE)
    expect(lines).toHaveLength(2)
  })

  it("sees each change of a book, and fills nothing from one sent anew", async () => {
    const { runner, lines, run, now } = await setUp()
    const sent = (asks: [number, number][]) => {
      runner.onMarketEvent({
        type: "book",
        ticker,
        ts: now(),
        bids: [[3000, 100]],
        asks,
        seenTs: now(),
      })
    }
    const change = (side: "bid" | "ask", price: number, delta: number) => {
      runner.onMarketEvent({
        ...{ type: "change", ticker, ts: now(), seenTs: now() },
        ...{ side, price, delta },
      })
    }
    sent([[4000, 100]])
    await run(1_000)
    // Gone again before the socket would hand out a book.
    change("ask", 3100, 200)
    change("ask", 3100, -200)
    change("bid", 3200, 50)
    await run(1_000)
    sent([[3100, 900]])
    runner.stop()
    expect(lines.filter((x) => x.type === "fill")).toEqual([
      expect.objectContaining({ by: "offered", qty: 200 }),
    ])
    expect(lines.filter((x) => x.type === "stranger")).toEqual([
      expect.objectContaining({ price: 3200, qty: 50, next: null }),
    ])
  })

  it("writes down the result once and says what the fills made", async () => {
    const first = await setUp(CLOSE - 61 * MINUTE - 5_000)
    const [placed] = first.lines
    if (placed?.type !== "placed") throw new Error("There is no bid.")
    const fill: BidLine = {
      ...{ type: "fill", id: placed.id, ticker, side: "yes", ts: placed.ts },
      ...{ tradeId: "t", tradePrice: 3000, price: 3100, qty: 400 },
      ...{ by: "through", withOffered: 100 },
    }
    // The program starts again after the close, with that fill in the file.
    const { world, lines, said, run } = await setUp(CLOSE + 5_000, [
      placed,
      fill,
    ])
    expect(lines.filter((x) => x.type === "result")).toEqual([])
    world.levels = [
      {
        ...spec,
        result: "yes",
        fees: { kind: "quadratic", multiplier: 1 },
      },
    ]
    await run(12 * MINUTE)
    expect(lines.filter((x) => x.type === "result")).toEqual([
      expect.objectContaining({ ticker, ending: "yes", form: 2 }),
    ])
    expect(said).toContain(
      "Results of 2027-01-05, after fees: through 4 contracts 276.0 cents, at_price 0 contracts 0.0 cents, offered 0 contracts 0.0 cents, strict 4 contracts 276.0 cents, withOffers 1 contracts 69.0 cents."
    )
  })
})
