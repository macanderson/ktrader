import { fromNewYork } from "@ktrader/core"
import type { MarketSpec } from "@ktrader/core"
import { BITCOIN_15M, heardOf, upDownOf } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { MarketRow } from "@ktrader/kalshi/rest"
import {
  currentWindow,
  parseMarket,
  windowsAround,
} from "@ktrader/kalshi/tickers"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "./clock"
import { createListing, eventsAround, nextRead } from "./listing"
import { fakeKalshi } from "./testing/fake-kalshi"
import { hourSpecs, windowSpec } from "./testing/specs"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Monday in winter, noon in New York. */
const NOON = Date.UTC(2026, 11, 28, 17)
const THURSDAY = fromNewYork(2026, 12, 31, 0) ?? 0
/** Another coin's series, to show that nothing here is about Bitcoin alone. */
const ETHER = upDownOf("KXETH15M") ?? BITCOIN_15M

describe("eventsAround", () => {
  const names = (now: number) =>
    eventsAround(now).map(({ eventTicker }) => eventTicker)

  it("names this window, the next one and this hour", () => {
    expect(names(NOON + 35 * MINUTE)).toEqual([
      "KXBTC15M-26DEC281245",
      "KXBTC15M-26DEC281300",
      "KXBTCD-26DEC2813",
      "KXBTC-26DEC2813",
    ])
  })

  it("adds the next hour a minute before it is needed", () => {
    expect(names(NOON + 49 * MINUTE - 1)).not.toContain("KXBTCD-26DEC2814")
    expect(names(NOON + 49 * MINUTE)).toContain("KXBTCD-26DEC2814")
    expect(names(NOON + 49 * MINUTE)).toContain("KXBTC-26DEC2814")
  })

  it("keeps what closed less than three minutes ago", () => {
    const after = names(NOON + HOUR + 3 * MINUTE - 1)
    expect(after).toContain("KXBTC15M-26DEC281300")
    expect(after).toContain("KXBTCD-26DEC2813")
    expect(names(NOON + HOUR + 3 * MINUTE)).toEqual([
      "KXBTC15M-26DEC281315",
      "KXBTC15M-26DEC281330",
      "KXBTCD-26DEC2814",
      "KXBTC-26DEC2814",
    ])
  })

  it("names the windows of another coin's series, and none of Bitcoin's hours", () => {
    const events = eventsAround(NOON + 35 * MINUTE, ETHER)
    expect(events.map(({ eventTicker }) => eventTicker)).toEqual([
      "KXETH15M-26DEC281245",
      "KXETH15M-26DEC281300",
    ])
    expect(events.every(({ series }) => series === "KXETH15M")).toBe(true)
  })

  it("asks for nothing that the Thursday maintenance leaves out", () => {
    expect(names(THURSDAY + 3.5 * HOUR)).toEqual(["KXBTC15M-26DEC310515"])
    expect(names(THURSDAY + 4 * HOUR + 50 * MINUTE)).toEqual([
      "KXBTC15M-26DEC310515",
      "KXBTCD-26DEC3106",
      "KXBTC-26DEC3106",
    ])
  })
})

describe("nextRead", () => {
  const spec = windowSpec(NOON)
  const event = { ...spec, series: "KXBTC15M" } as const
  const at = (change: Partial<MarketSpec>, lastRead: number, now: number) =>
    nextRead(event, [{ ...spec, ...change }], lastRead, now, MINUTE) - NOON
  const close = 15 * MINUTE

  it("has nothing to look for before the open", () => {
    expect(at({}, 0, NOON - 1)).toBe(Infinity)
  })

  it("looks for the strike shortly after the open, then every two seconds", () => {
    expect(at({}, 0, NOON)).toBe(1_500)
    expect(at({}, NOON + 1_500, NOON + 1_600)).toBe(3_500)
    expect(at({ floorStrike: 1 }, NOON + 3_500, NOON + 3_600)).toBe(
      3_500 + MINUTE
    )
  })

  it("looks for the result until the average is known too", () => {
    const now = NOON + close + 10 * SECOND
    expect(at({ floorStrike: 1 }, NOON, now)).toBe(close + 3_000)
    const determined = { floorStrike: 1, result: "yes" } as const
    expect(at(determined, now, now)).toBe(close + 13_000)
    expect(at({ ...determined, settledAt: 2 }, now, now)).toBe(Infinity)
  })

  it("waits for no average after a contract was settled between yes and no", () => {
    const closed = NOON + 15 * MINUTE
    const odd = { floorStrike: 1, status: "determined", payout: 4_000 } as const
    expect(at(odd, closed + 3 * SECOND, closed + 3 * SECOND)).toBe(Infinity)
  })

  it("leaves hourly contracts alone until their results are due", () => {
    const [hourly] = hourSpecs({ closeTs: NOON + HOUR })
    if (!hourly) throw new Error("no contract")
    const hour = { ...hourly, series: "KXBTCD" } as const
    const now = NOON + HOUR + SECOND
    const result = NOON + HOUR + 90 * SECOND
    expect(nextRead(hour, [hourly], now, now, MINUTE)).toBe(result)
    expect(nextRead(hour, [hourly], result, result, MINUTE)).toBe(
      result + 15 * SECOND
    )
    // The average follows quickly, and the contract is not shown for long after its result.
    const determined: MarketSpec = { ...hourly, result: "no" }
    expect(nextRead(hour, [determined], result, result, MINUTE)).toBe(
      result + 3 * SECOND
    )
  })
})

describe("createListing", () => {
  function setup(startTs: number) {
    vi.setSystemTime(startTs)
    const kalshi = fakeKalshi()
    const reads: MarketRow[][] = []
    const problems: string[] = []
    const listing = createListing({
      rest: kalshi.rest,
      clock: systemClock,
      refreshEvery: () => 5 * MINUTE,
      onRead: (rows) => reads.push(rows),
      onProblem: (message) => problems.push(message),
    })
    const run = async (ms: number) => {
      const timer = setInterval(() => listing.check(), 100)
      await vi.advanceTimersByTimeAsync(ms)
      clearInterval(timer)
    }
    return { kalshi, listing, reads, problems, run }
  }
  const only = (specs: ReadonlyMap<string, MarketSpec>, ticker: string) => {
    const spec = specs.get(ticker)
    if (!spec) throw new Error(`${ticker} is not listed`)
    return spec
  }

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("reads everything around now once, then stays quiet", async () => {
    const { kalshi, listing, run } = setup(NOON + 20 * MINUTE)
    await run(SECOND)
    expect(kalshi.requests).toHaveLength(4)
    expect(listing.specs.size).toBe(2 + 200)
    await run(2 * MINUTE)
    expect(kalshi.requests).toHaveLength(4)
  })

  it("reads the contracts of the series it is for, and of no other", async () => {
    vi.setSystemTime(NOON + 20 * MINUTE)
    const kalshi = fakeKalshi({ price: 3_000, below: 1 })
    const listing = createListing({
      rest: kalshi.rest,
      clock: systemClock,
      of: ETHER,
      refreshEvery: () => 5 * MINUTE,
      onRead: () => undefined,
      onProblem: () => undefined,
    })
    const timer = setInterval(() => listing.check(), 100)
    await vi.advanceTimersByTimeAsync(SECOND)
    clearInterval(timer)
    // This window and the next one. Bitcoin's hub asks for its two hourly ladders as well.
    expect(kalshi.requests).toHaveLength(2)
    expect([...listing.specs.keys()]).toEqual([
      "KXETH15M-26DEC281230-30",
      "KXETH15M-26DEC281245-45",
    ])
    expect(
      [...listing.specs.values()].every(({ coin }) => coin === "ETH")
    ).toBe(true)
    listing.stop()
  })

  it("finds all four contracts of a currency in an hour by the names that Kalshi gives them", async () => {
    const euro = heardOf("KXEURUSD15M")
    if (!euro) throw new Error("KXEURUSD15M is not followed")
    // The hour from noon on, with the contract before it and the two after it.
    const CLOSES = "1200 1215 1230 1245 1300 1315 1330".split(" ")
    const start = Date.UTC(2026, 11, 2, 17)
    /** All that this Kalshi lists, written down and not made by our own code. */
    const real = new Map(
      CLOSES.map((time, n) => {
        const eventTicker = `KXEURUSD15M-26DEC02${time}`
        const openTs = start + (n - 1) * 15 * MINUTE
        const ticker = `${eventTicker}-30`
        return [
          eventTicker,
          windowSpec(openTs, { eventTicker, ticker, floorStrike: 1.1 }, euro),
        ]
      })
    )
    const rowOf = (spec: MarketSpec): MarketRow => ({
      ...{ spec, volume: 0, openInterest: 0 },
      quote: {
        ...{ ticker: spec.ticker, ts: Date.now(), last: null },
        ...{ bid: null, bidQty: 0, ask: null, askQty: 0 },
      },
    })
    const problems: string[] = []
    vi.setSystemTime(start)
    const listing = createListing({
      rest: {
        event: (eventTicker) => {
          const spec = real.get(eventTicker)
          return spec
            ? Promise.resolve({
                ...{ ticker: eventTicker, seriesTicker: euro.series },
                ...{ title: "", markets: [rowOf(spec)] },
              })
            : Promise.reject(new KalshiError("not found", 404, "not_found"))
        },
      },
      clock: systemClock,
      of: euro,
      refreshEvery: () => 5 * MINUTE,
      onRead: () => undefined,
      onProblem: (message) => problems.push(message),
    })
    const traded = new Set<string>()
    for (let now = start; now < start + HOUR; now += MINUTE) {
      listing.check()
      await vi.advanceTimersByTimeAsync(MINUTE)
      listing.check()
      await vi.advanceTimersByTimeAsync(0)
      const open = currentWindow(now, euro)?.ticker ?? ""
      traded.add(open)
      for (const { ticker, closeTs } of windowsAround(now, 0, 0, euro)) {
        expect(listing.specs.get(ticker)?.closeTs).toBe(closeTs)
        expect(parseMarket(ticker)?.closeTs).toBe(closeTs)
      }
    }
    listing.stop()
    expect([...traded]).toEqual([
      "KXEURUSD15M-26DEC021215-30",
      "KXEURUSD15M-26DEC021230-30",
      "KXEURUSD15M-26DEC021245-30",
      "KXEURUSD15M-26DEC021300-30",
    ])
    expect(problems).toEqual([])
  })

  it("finds strikes and results when they appear", async () => {
    const { listing, run } = setup(NOON + 15 * MINUTE - 2 * SECOND)
    const [first, second] = [
      "KXBTC15M-26DEC281215-15",
      "KXBTC15M-26DEC281230-30",
    ]
    await run(1_900)
    expect(only(listing.specs, first).status).toBe("open")
    expect(only(listing.specs, second)).toMatchObject({
      status: "unopened",
      floorStrike: null,
    })
    await run(200)
    // Nobody announces this. The clock decides.
    expect(only(listing.specs, first).status).toBe("closed")
    expect(only(listing.specs, second).status).toBe("open")
    await run(1_500)
    expect(only(listing.specs, second).floorStrike).toBe(50_000)
    await run(3_000)
    expect(only(listing.specs, first)).toMatchObject({
      status: "determined",
      result: "yes",
      settledAt: 50_010,
    })
  })

  it("tries again when Kalshi does not answer", async () => {
    const { kalshi, listing, problems, run } = setup(NOON + 20 * MINUTE)
    kalshi.failure = new KalshiError("Kalshi did not answer in time.", null, "")
    await run(4 * SECOND)
    expect(listing.specs.size).toBe(0)
    expect(new Set(problems)).toEqual(
      new Set(["Kalshi did not answer in time."])
    )
    // Four events, each tried once.
    expect(kalshi.requests).toHaveLength(4)
    kalshi.failure = null
    await run(2 * SECOND)
    expect(listing.specs.size).toBe(202)
  })

  it("asks only once a minute for an event that does not exist", async () => {
    const { kalshi, problems, run } = setup(NOON + 20 * MINUTE)
    kalshi.unlisted.add("KXBTCD-26DEC2813")
    await run(59 * SECOND)
    expect(problems).toEqual(["Kalshi does not list KXBTCD-26DEC2813."])
    await run(2 * SECOND)
    expect(problems).toHaveLength(2)
  })

  it("never takes back what was announced because of an older answer", async () => {
    const { listing, run } = setup(NOON + 20 * MINUTE)
    const ticker = "KXBTC15M-26DEC281230-30"
    await run(SECOND)
    expect(listing.change("KXHIGHNY-26DEC28-B53.5", {})).toBe(false)

    expect(listing.change(ticker, { floorStrike: 50_007 })).toBe(true)
    expect(listing.change(ticker, { status: "paused" })).toBe(true)
    listing.reread()
    await run(SECOND)
    expect(only(listing.specs, ticker)).toMatchObject({
      floorStrike: 50_007,
      status: "paused",
    })
    // An answer from much later knows better.
    await run(10 * SECOND)
    listing.reread()
    await run(SECOND)
    expect(only(listing.specs, ticker).status).toBe("open")

    listing.change(ticker, { status: "determined", result: "no" })
    await run(30 * SECOND)
    listing.reread()
    await run(SECOND)
    expect(only(listing.specs, ticker)).toMatchObject({
      status: "determined",
      result: "no",
    })
  })

  it("looks twice, because the first answer can be an old one", async () => {
    const { kalshi, listing, run } = setup(NOON + 20 * MINUTE)
    await run(SECOND)
    expect(kalshi.requests).toHaveLength(4)
    listing.reread()
    await run(5 * SECOND)
    expect(kalshi.requests).toHaveLength(8)
    await run(2 * SECOND)
    expect(kalshi.requests).toHaveLength(12)
    await run(MINUTE)
    expect(kalshi.requests).toHaveLength(12)
  })

  it("keeps the same object when nothing is new", async () => {
    const { listing, run } = setup(NOON + 20 * MINUTE)
    await run(SECOND)
    const before = [...listing.specs.values()]
    listing.reread()
    await run(SECOND)
    expect(
      [...listing.specs.values()].every((spec, i) => spec === before[i])
    ).toBe(true)
  })

  it("forgets contracts ten minutes after they closed", async () => {
    const { listing, run } = setup(NOON + 14 * MINUTE)
    const ticker = "KXBTC15M-26DEC281215-15"
    await run(SECOND)
    vi.setSystemTime(NOON + 25 * MINUTE - 2 * SECOND)
    await run(SECOND)
    expect(listing.specs.has(ticker)).toBe(true)
    await run(2 * SECOND)
    expect(listing.specs.has(ticker)).toBe(false)
  })

  it("stops for good when told to", async () => {
    const { kalshi, listing } = setup(NOON + 20 * MINUTE)
    listing.check()
    listing.stop()
    await vi.advanceTimersByTimeAsync(SECOND)
    expect(kalshi.requests).toHaveLength(3)
    expect(listing.specs.size).toBe(0)
  })
})
