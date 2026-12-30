import { describe, expect, it } from "vitest"

import { averagesFrom, chartsFor, createIndexHistory } from "./chart"
import { coinOf } from "./coins"
import { KalshiError } from "./rest"
import { formatEvent } from "./tickers"
import type { Row } from "./wire"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Monday, 2:20 PM UTC. */
const NOW = Date.UTC(2026, 11, 28, 14, 20)

/** A made-up index in whole cents that moves a little every second. */
const price = (ts: number): number =>
  Math.round(5_000_000 + 40_000 * Math.sin(ts / 3.1e6) + ((ts / 1_000) % 7)) /
  100

/** What Kalshi's chart shows for the second that starts at `t`: the mean of 60 readings, the last one known at its end. */
function average(t: number): number {
  let cents = 0
  for (let ago = 0; ago < 60; ago++)
    cents += Math.round(price(t + SECOND - ago * SECOND) * 100)
  return cents / 6_000
}

function chart(closeTs: number, now = NOW): Row {
  const end = Math.min(closeTs, Math.floor(now / SECOND) * SECOND - SECOND)
  return {
    maturity_ts_ms: closeTs,
    timeseries: Array.from({ length: 3 * 3_600 + 1 }, (_, i) => {
      const t = end - (3 * 3_600 - i) * SECOND
      return { t, v: t === closeTs ? 1 : average(t) }
    }),
  }
}

/** A client that knows every chart of one series except the ones `refuse` picks. */
function connect(
  refuse: (event: string) => boolean = () => false,
  series = "KXBTCD"
) {
  const asked: string[] = []
  const state = { now: NOW }
  const read = (_: string, call: { params?: Record<string, string> } = {}) => {
    const event = call.params?.event_ticker ?? ""
    asked.push(event)
    if (refuse(event))
      return Promise.reject(new KalshiError("No such event.", 404, null))
    const closeTs = [...Array(40).keys()]
      .map((i) => Math.ceil(state.now / HOUR + 1) * HOUR - i * HOUR)
      .find((ts) => formatEvent(series, ts) === event)
    return Promise.resolve({
      live_data: { details: chart(closeTs ?? 0, state.now) },
    })
  }
  return { rest: { read }, asked, state }
}

describe("averagesFrom", () => {
  const T = Date.UTC(2026, 11, 28, 14)
  const points = (from: number, values: number[]) =>
    values.map((v, i) => ({ t: from + i * SECOND, v }))

  it("says when each value was known, a second after the one it is named after", () => {
    const details = { timeseries: points(T, [50_000, 50_000.01]) }
    expect(averagesFrom(details)).toEqual([
      { ts: T + SECOND, values: [50_000, 50_000.01] },
    ])
  })

  it("leaves out the point that a finished event replaces with its result", () => {
    const details = {
      maturity_ts_ms: T + 2 * SECOND,
      timeseries: points(T, [50_000, 50_001, 49_000]),
    }
    expect(averagesFrom(details)[0]?.values).toEqual([50_000, 50_001])
  })

  it("starts a new stretch after a hole, without the minute that averages too few readings", () => {
    const tail = new Array<number>(30).fill(50_010)
    const details = {
      timeseries: [
        ...points(T, [50_000, 50_001]),
        // A seventh of a cent: the mean of 7 readings.
        ...points(T + HOUR, [
          ...new Array<number>(60).fill(50_009 + 1 / 700),
          ...tail,
        ]),
      ],
    }
    expect(averagesFrom(details)).toEqual([
      { ts: T + SECOND, values: [50_000, 50_001] },
      { ts: T + HOUR + 61 * SECOND, values: tail },
    ])
  })
})

describe("the averages of a coin whose readings have five decimals", () => {
  const T = Date.UTC(2026, 11, 28, 14)
  /** A made-up reading that moves by a few steps of its last decimal. */
  const reading = (i: number): number => 75_140 + ((i * 7) % 13)
  /** The mean of the 60 readings up to `i`, in dollars. */
  const mean = (i: number): number => {
    let sum = 0
    for (let ago = 0; ago < 60; ago++) sum += reading(i - ago)
    return sum / 60 / 100_000
  }
  const details = {
    timeseries: Array.from({ length: 90 }, (_, i) => ({
      t: T + i * SECOND,
      v: mean(i),
    })),
  }

  it("keeps every second of a whole minute", () => {
    expect(averagesFrom(details, 5)[0]?.values).toHaveLength(90)
    expect(averagesFrom(details, 5)[0]?.ts).toBe(T + SECOND)
  })

  it("would take a whole minute for a partial one if it counted in cents", () => {
    // That is why each coin's row says how many decimals a reading has.
    expect(averagesFrom(details, 2)[0]?.values).toHaveLength(30)
  })
})

describe("chartsFor", () => {
  it("covers the time asked for without a hole", () => {
    for (const now of [
      NOW,
      NOW - 20 * MINUTE,
      NOW + 40 * MINUTE - 1,
      // Exactly when one of the charts ends.
      NOW + 40 * MINUTE,
      NOW + 9 * HOUR,
    ]) {
      const [open = 0, ...closed] = chartsFor(now, 26)
      expect(open - now).toBeGreaterThan(0)
      expect(open - now).toBeLessThanOrEqual(HOUR)
      let from = open - 3 * HOUR
      for (const closeTs of closed) {
        expect(closeTs).toBeGreaterThanOrEqual(from)
        from = closeTs - 3 * HOUR
      }
      expect(from).toBeLessThanOrEqual(now - 26 * HOUR)
    }
  })

  it("asks for the same finished charts an hour later", () => {
    const [, ...now] = chartsFor(NOW, 26)
    const [, ...later] = chartsFor(NOW + 30 * MINUTE, 26)
    expect(later).toEqual(now)
  })
})

describe("createIndexHistory", () => {
  it("gives every minute of the last day, each with its last price", async () => {
    const { rest } = connect()
    const { minutes, failed } = await createIndexHistory(rest)(NOW, 26)
    expect(failed).toBe(0)
    expect(minutes.length).toBeGreaterThanOrEqual(26 * 60 - 2)
    minutes.forEach(({ ts, close }, i) => {
      if (i > 0) expect(ts - (minutes[i - 1]?.ts ?? 0)).toBe(MINUTE)
      expect(Math.abs(close - price(ts))).toBeLessThan(1)
    })
    expect(minutes.at(-1)?.ts).toBe(NOW)
  })

  it("reads a finished chart once", async () => {
    const { rest, asked, state } = connect()
    const load = createIndexHistory(rest)
    await load(state.now, 26)
    const first = asked.length
    state.now += 2 * MINUTE
    await load(state.now, 26)
    expect(asked.length).toBe(first + 1)
  })

  it("leaves out the hours of a chart that cannot be read, and asks for it again", async () => {
    let broken = true
    const { rest } = connect((event) => broken && event === "KXBTCD-26DEC2801")
    const load = createIndexHistory(rest)
    const { minutes, failed } = await load(NOW, 26)
    expect(failed).toBe(1)
    const missing = Date.UTC(2026, 11, 28, 5)
    expect(minutes.some(({ ts }) => ts === missing)).toBe(false)
    expect(minutes.some(({ ts }) => ts === missing - 4 * HOUR)).toBe(true)
    broken = false
    expect((await load(NOW, 26)).minutes.some(({ ts }) => ts === missing)).toBe(
      true
    )
  })

  it("reads another coin's index from the events of that coin's own series", async () => {
    const ether = coinOf("ETH")
    if (!ether) throw new Error("ETH is not followed")
    const { rest, asked } = connect(() => false, "KXETHD")
    const { minutes, failed } = await createIndexHistory(rest, ether)(NOW, 26)
    expect(failed).toBe(0)
    expect(minutes.length).toBeGreaterThanOrEqual(26 * 60 - 2)
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every((event) => event.startsWith("KXETHD-"))).toBe(true)
  })

  it("is empty when Kalshi has no chart at all", async () => {
    const rest = { read: () => Promise.resolve({}) }
    expect(await createIndexHistory(rest)(NOW, 26)).toEqual({
      minutes: [],
      failed: 0,
    })
  })
})
