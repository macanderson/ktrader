import type {
  ContractView,
  Desk,
  HourView,
  MarketSpec,
  WindowView,
} from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import type { MarketFilter, MarketRow } from "@ktrader/kalshi/rest"
import { windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import { findsOn, readScan, runScan } from "./scan"
import { blobLike, fakeMarket } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** 12:50 in New York: the window that is trading closes on the hour. */
const START = Date.UTC(2026, 11, 28, 17, 50)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})
afterEach(() => vi.useRealTimers())

/** Kalshi's list of the other coins: one open window each. */
function others(failing: string | null = null) {
  const asked: MarketFilter[] = []
  const row = (seriesTicker: string, closeTs: number): MarketRow => {
    const spec: MarketSpec = {
      ...windowSpec(closeTs - 15 * MINUTE, { status: "open" }),
      ticker: `${seriesTicker}-${closeTs / MINUTE}`,
      eventTicker: `${seriesTicker}-${closeTs / MINUTE}`,
      seriesTicker,
      kind: "other",
      title: `${seriesTicker} up in 15 minutes?`,
      floorStrike: 3_000,
    }
    return {
      spec,
      quote: {
        ticker: spec.ticker,
        ts: Date.now(),
        bid: 4_400,
        bidQty: 100,
        ask: 4_700,
        askQty: 200,
        last: null,
      },
      volume: 12_300,
      openInterest: 4_500,
    }
  }
  return {
    asked,
    rest: {
      markets(filter: MarketFilter) {
        asked.push(filter)
        const { seriesTicker = "" } = filter
        if (seriesTicker === failing)
          return Promise.reject(new Error("Kalshi answered 503."))
        const minutes = seriesTicker === "KXETH15M" ? 25 : 10
        return Promise.resolve([row(seriesTicker, START + minutes * MINUTE)])
      },
    },
  }
}

async function scan(
  store: DocumentStore,
  market = fakeMarket(),
  kalshi = others(),
  waitMs = 2 * SECOND
) {
  const running = runScan({
    store,
    openHub: market.openHub,
    rest: kalshi.rest,
    clock: systemClock,
    deadline: Date.now() + 60 * SECOND,
  })
  await vi.advanceTimersByTimeAsync(waitMs)
  return running
}

describe("runScan", () => {
  it("saves the locks, the twins and the other markets in one document", async () => {
    const store = blobLike()
    const market = fakeMarket()
    const kalshi = others()
    const report = await scan(store, market, kalshi)

    expect(report).toMatchObject({
      job: "scan",
      missing: [],
      left: null,
      did: { state: "done", twins: 0, locks: 4, others: 3, problems: [] },
    })
    expect(report.tookMs).toBeLessThan(5 * SECOND)
    expect(market.hubsStarted()).toBe(1)
    expect(market.hubsRunning()).toBe(0)
    expect(kalshi.asked).toEqual(
      ["KXETH15M", "KXSOL15M", "KXXRP15M"].map((seriesTicker) => ({
        seriesTicker,
        status: "open",
        closesFrom: START,
        closesTo: START + 60 * MINUTE,
      }))
    )

    const saved = await readScan(store)
    expect(saved?.ts).toBeGreaterThanOrEqual(START)
    expect(saved?.locks).toHaveLength(4)
    for (const lock of saved?.locks ?? []) {
      expect(lock.eventTicker).toBe("KXBTCD-26DEC2813")
      expect(lock.closeTs).toBe(START + 10 * MINUTE)
      expect(lock.profit).toBeGreaterThan(0)
      expect(lock.legs.length).toBeGreaterThan(1)
    }
    const worth = saved?.locks.map(({ profit, sets }) => profit * sets) ?? []
    expect(worth).toEqual([...worth].sort((a, b) => b - a))
    // Soonest to close first, in whole contracts, with nothing worked out here.
    expect(saved?.others.map(({ seriesTicker }) => seriesTicker)).toEqual([
      "KXSOL15M",
      "KXXRP15M",
      "KXETH15M",
    ])
    expect(saved?.others[0]).toMatchObject({
      kind: "other",
      closeTs: START + 10 * MINUTE,
      floorStrike: 3_000,
      bid: 4_400,
      ask: 4_700,
      last: null,
      volume: 123,
      openInterest: 45,
    })
    expect(saved?.sightings).toEqual(
      saved?.locks.map(({ legs, profit }) => ({
        ts: saved.ts,
        what: "lock",
        tickers: legs.map(({ ticker }) => ticker),
        worth: profit,
      }))
    )
  })

  it("keeps a log of what earlier runs found, newest first and not for ever", async () => {
    const store = blobLike()
    await scan(store)
    const first = await readScan(store)
    await scan(store)
    const second = await readScan(store)
    expect(second?.ts).toBeGreaterThan(first?.ts ?? Infinity)
    expect(second?.sightings).toHaveLength(8)
    expect(second?.sightings.slice(4)).toEqual(first?.sightings)
    expect(second?.sightings[0]?.ts).toBe(second?.ts)

    for (let run = 0; run < 80; run++) await scan(store)
    expect((await readScan(store))?.sightings).toHaveLength(300)
  })

  it("saves what it has when one part cannot be read", async () => {
    const store = blobLike()
    const report = await scan(store, fakeMarket(), others("KXSOL15M"))
    expect(report.did).toMatchObject({
      state: "done",
      locks: 4,
      others: 2,
      problems: ["Kalshi answered 503."],
    })
    expect(report.left).toBeNull()
    expect((await readScan(store))?.others).toHaveLength(2)

    const market = fakeMarket()
    market.kalshi.failure = new Error("Kalshi answered 502.")
    const dark = await scan(store, market, others(), 20 * SECOND)
    expect(dark.did).toMatchObject({ locks: 0, twins: 0, others: 3 })
    expect(dark.did.problems).toEqual([
      "Kalshi's Bitcoin prices did not arrive in time.",
    ])
    expect(market.hubsRunning()).toBe(0)
    expect((await readScan(store))?.locks).toEqual([])
  })

  it("answers in time when Kalshi's list of markets never does", async () => {
    const store = blobLike()
    const asked: (AbortSignal | undefined)[] = []
    const running = runScan({
      store,
      openHub: fakeMarket().openHub,
      rest: {
        markets: (_filter, signal) =>
          new Promise((_resolve, reject) => {
            asked.push(signal)
            signal?.addEventListener("abort", () =>
              reject(new Error("The request was stopped."))
            )
          }),
      },
      clock: systemClock,
      deadline: START + 60 * SECOND,
    })
    await vi.advanceTimersByTimeAsync(49 * SECOND)
    expect(asked.map((signal) => signal?.aborted)).toEqual([
      false,
      false,
      false,
    ])
    await vi.advanceTimersByTimeAsync(SECOND)
    const report = await running
    // Ten seconds before the function's limit, with the locks it did find.
    expect(report.tookMs).toBe(50 * SECOND)
    expect(report.did).toMatchObject({ locks: 4, others: 0 })
    expect(report.did.problems).toHaveLength(3)
    expect((await readScan(store))?.locks).toHaveLength(4)
  })

  it("lets the newer prices stand when two runs finish together", async () => {
    const store = blobLike()
    const [one, two] = await Promise.all([scan(store), scan(store)])
    expect(one.left).toBeNull()
    expect(two.left).toBeNull()
    // One of the two wrote. The log does not hold the same find twice.
    expect((await readScan(store))?.sightings).toHaveLength(4)
  })

  it("reads nothing when there is nowhere to keep it", async () => {
    const market = fakeMarket()
    const kalshi = others()
    const report = await scan(memoryStore(), market, kalshi)
    expect(report.missing).toEqual(["file_storage"])
    expect(report.did.state).toBe("no_file_storage")
    expect(report.left).toBe("The scan needs file storage. Nothing was read.")
    expect(market.hubsStarted()).toBe(0)
    expect(kalshi.asked).toEqual([])
  })
})

describe("findsOn", () => {
  const close = START + 10 * MINUTE
  function view(
    kind: "updown" | "above",
    floorStrike: number,
    bid: number,
    ask: number
  ): ContractView {
    const spec: MarketSpec = {
      ...windowSpec(close - 15 * MINUTE, { status: "open" }),
      ticker: [kind, floorStrike].join("-"),
      kind,
      label: kind === "updown" ? "Up" : "A level",
      closeTs: close,
      floorStrike,
    }
    return {
      spec,
      quote: {
        ticker: spec.ticker,
        ts: START,
        bid,
        bidQty: 100,
        ask,
        askQty: 100,
        last: null,
      },
      fair: null,
      score: {
        ticker: spec.ticker,
        ts: START,
        model: null,
        market: null,
        blended: null,
        modelWeight: 0,
        edgeYes: null,
        edgeNo: null,
        verdict: { kind: "wait", reason: "unproven" },
      },
      plan: null,
    }
  }
  const window: WindowView = {
    ...view("updown", 60_000, 6_100, 6_300),
    path: [],
    settling: null,
    book: null,
    flow: null,
    flowFrom: null,
    flowState: "unknown",
  }
  const hour: HourView = {
    eventTicker: "KXBTCD-26DEC2813",
    closeTs: close,
    above: [
      view("above", 60_100, 3_900, 4_100),
      view("above", 59_999.99, 4_900, 5_100),
    ],
    ranges: [],
    buckets: [],
    locks: [],
  }
  const desk: Desk = {
    ts: START,
    mode: null,
    index: null,
    current: window,
    next: null,
    hours: [hour],
    nextEvent: null,
    quiet: false,
    feeds: [],
  }

  it("names the cheaper of two bets that are the same, and what it saves", () => {
    const { twins, locks } = findsOn(desk, START)
    expect(locks).toEqual([])
    // "Up" costs 63¢ where the level one cent below costs 51¢: buy the level.
    // "No" on the level costs 51¢ where the window asks 39¢: buy the window.
    expect(
      twins.map(({ side, cheap, dear }) => [side, cheap.ticker, dear.ticker])
    ).toEqual(
      expect.arrayContaining([
        ["yes", "above-59999.99", "updown-60000"],
        ["no", "updown-60000", "above-59999.99"],
      ])
    )
    expect(twins).toHaveLength(2)
    for (const twin of twins) {
      expect(twin.saves).toBeGreaterThan(1_000)
      expect(twin.cheap).toEqual({
        ticker: twin.cheap.ticker,
        kind: twin.cheap.kind,
        label: twin.cheap.label,
        closeTs: close,
        floorStrike: twin.cheap.floorStrike,
      })
    }
    expect(twins[0]!.saves).toBeGreaterThanOrEqual(twins[1]!.saves)
  })

  it("finds nothing in prices that are older than a few seconds", () => {
    expect(findsOn(desk, START + 6 * SECOND).twins).toEqual([])
  })
})
