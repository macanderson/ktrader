import { CLOSES_AT_NIGHT } from "@ktrader/core/testing/trading-hours"
import { isTradingMinute } from "@ktrader/core/trading-hours"
import { describe, expect, it } from "vitest"

import {
  averagesFrom,
  chartPlanOf,
  chartsFor,
  createIndexHistory,
} from "./chart"
import { coinOf } from "./coins"
import type { Coin } from "./coins"
import { KalshiError } from "./rest"
import { closeOf, formatEvent, isListed } from "./tickers"
import type { Row } from "./wire"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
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

describe("the charts around the weekly maintenance", () => {
  const coin = (id: string) => {
    const found = coinOf(id)
    if (!found) throw new Error(`${id} is not followed`)
    return found
  }
  /** What the timetable leaves out on two Thursdays, as Kalshi names it: a winter's and a summer's. */
  const MISSING = {
    KXBTCD: ["02", "03", "04", "05"],
    KXZEC15M: ["0315", "0330", "0345", "0400", "0415", "0430", "0445", "0500"],
  }
  const THURSDAYS = [
    { day: "26DEC31", noon: Date.UTC(2026, 11, 31, 17) },
    { day: "26JUL09", noon: Date.UTC(2026, 6, 9, 16) },
  ]

  it.each([
    ["BTC", "KXBTCD"],
    ["ZEC", "KXZEC15M"],
  ] as const)(
    "of %s are asked for only where there is an event",
    async (id, series) => {
      for (const { day, noon } of THURSDAYS) {
        const missing = MISSING[series].map((time) => `${series}-${day}${time}`)
        // From the evening before to the next morning, so also in the maintenance itself.
        for (let now = noon - 14 * HOUR; now < noon + DAY; now += 25 * MINUTE) {
          const asked: string[] = []
          const read = (_: string, call: { params?: Row } = {}) => {
            const event = String(call.params?.event_ticker)
            asked.push(event)
            return missing.includes(event)
              ? Promise.reject(new KalshiError("No such event.", 404, null))
              : Promise.resolve({})
          }
          const { failed } = await createIndexHistory({ read }, coin(id))(
            now,
            26
          )
          expect(asked.filter((event) => missing.includes(event))).toEqual([])
          expect(failed).toBe(0)
          expect(asked.length).toBeGreaterThan(0)
        }
      }
    }
  )

  it("cover all but what no event shows", () => {
    for (const [id, hole] of [
      ["BTC", 2 * HOUR],
      ["ZEC", 75 * MINUTE],
    ] as const) {
      const { chart: series } = coin(id)
      const plan = chartPlanOf(coin(id))
      for (const { noon } of THURSDAYS) {
        const closes = chartsFor(noon + 5 * MINUTE, 26, plan, "always", (ts) =>
          isListed(series, ts)
        ).toSorted((a, b) => a - b)
        const holes = closes
          .slice(1)
          .map((ts, i) => ts - plan.span - (closes[i] ?? 0))
          .filter((ms) => ms > 0)
        expect(holes).toEqual([hole])
      }
    }
  })
})

describe("the charts of a price that closes at night", () => {
  const ether = coinOf("ETH")
  if (!ether) throw new Error("ETH is not followed")
  const night = { ...ether, tradingHours: CLOSES_AT_NIGHT }
  /** Friday, 6 November 2026, 4 PM in New York, and 9:30 AM on the Monday after it. */
  const EVENING = Date.UTC(2026, 10, 6, 21)
  const MORNING = Date.UTC(2026, 10, 9, 14, 30)
  const charts = (now: number, hours: number): number[] =>
    chartsFor(now, hours, undefined, CLOSES_AT_NIGHT)

  it("are those of its own events, and there is none of a closed night", () => {
    // Friday's: 10 AM to 1 PM, 1 PM to 4 PM, and before them the one that shows the open.
    const friday = [EVENING, EVENING - 3 * HOUR, EVENING - 6 * HOUR]
    expect(charts(EVENING + HOUR, 8)).toEqual(friday)
    // On Sunday nothing is open, and nothing opens that could be asked for.
    expect(charts(MORNING - DAY, DAY / HOUR)).toEqual([])
    expect(charts(MORNING - MINUTE, 72)).toEqual(friday)
    // The contract that is trading has a chart from its first second on.
    expect(charts(MORNING, 1)).toEqual([MORNING + 30 * MINUTE])
  })

  it("of a morning begin with the one that shows the open", () => {
    const [ten, eleven] = [MORNING + 30 * MINUTE, MORNING + 90 * MINUTE]
    expect(charts(ten + MINUTE, 2)).toEqual([eleven, ten])
    expect(charts(eleven + MINUTE, 2)).toEqual([eleven + HOUR, ten])
    // Also with an hour on each chart, although that of 11 AM is the first with a whole one of the day.
    const plan = { span: HOUR, step: 15 * MINUTE }
    expect(chartsFor(eleven, 2, plan, CLOSES_AT_NIGHT)).toEqual([
      eleven + 15 * MINUTE,
      eleven,
      ten,
    ])
  })

  /** 9:30 AM on the Friday, and 4 PM on the day before it. */
  const OPEN = EVENING - 6.5 * HOUR
  const BEFORE = EVENING - DAY

  /**
   * Kalshi's charts of a price that is made on the Friday from `OPEN` to `EVENING`, `span`
   * long and as of `now`. In the first minute an average has fewer readings than 60. With
   * `repeats` the chart shows the last price through the nights around it.
   */
  function dayCharts(coin: Coin, repeats: boolean) {
    const { span } = chartPlanOf(coin)
    const state = { now: 0 }
    const cents = (ts: number): number | null => {
      const madeTs = ts <= OPEN ? BEFORE : Math.min(ts, EVENING)
      return repeats || madeTs === ts ? Math.round(price(madeTs) * 100) : null
    }
    const read = (
      _: string,
      call: { params?: Record<string, string> } = {}
    ) => {
      const closeTs = closeOf(call.params?.event_ticker ?? "") ?? NaN
      if (!isTradingMinute(CLOSES_AT_NIGHT, closeTs))
        return Promise.reject(new KalshiError("No such event.", 404, null))
      const end = Math.min(closeTs, state.now)
      const readings: (number | null)[] = []
      const timeseries: Row[] = []
      for (let ts = end - span - 59 * SECOND; ts <= end; ts += SECOND) {
        readings.push(cents(ts))
        const last = readings.slice(-60).filter((one) => one !== null)
        if (ts > end - span && readings.at(-1) !== null)
          timeseries.push({
            t: ts - SECOND,
            v: last.reduce((sum, one) => sum + one, 0) / last.length / 100,
          })
      }
      return Promise.resolve({
        live_data: { details: { maturity_ts_ms: closeTs, timeseries } },
      })
    }
    return { rest: { read }, state }
  }

  it.each([
    ["three hours on each, from the open on", "ETH", false],
    ["three hours on each, the last price repeated at night", "ETH", true],
    ["an hour on each, from the open on", "ZEC", false],
    ["an hour on each, the last price repeated at night", "ZEC", true],
  ])(
    "give every minute of the day with %s, whenever they are read",
    async (_, id, repeats) => {
      const one = coinOf(id)
      if (!one) throw new Error(`${id} is not followed`)
      const { rest, state } = dayCharts(one, repeats)
      const load = createIndexHistory(rest, {
        ...one,
        tradingHours: CLOSES_AT_NIGHT,
      })
      // Nobody can tell the readings of the first minute apart, and the first whole minute after it ends at 9:33.
      const first = OPEN + (repeats ? 1 : 3) * MINUTE
      // An hour of the day has to be there, and what it takes to begin.
      for (
        let now = OPEN + 62 * MINUTE;
        now < EVENING + 2 * HOUR;
        now += 47 * MINUTE
      ) {
        state.now = now
        const { minutes, failed } = await load(now, 20)
        expect(failed).toBe(0)
        const known = new Map(minutes.map(({ ts, close }) => [ts, close]))
        for (let ts = first; ts <= Math.min(now, EVENING); ts += MINUTE)
          expect(
            Math.abs((known.get(ts) ?? NaN) - price(ts)),
            `${new Date(ts).toISOString()} at ${new Date(now).toISOString()}`
          ).toBeLessThan(1)
      }
    }
  )

  it("load without a failure over a weekend, although Kalshi has no event of a closed hour", async () => {
    const asked: string[] = []
    const { rest } = connect(() => false, "KXETHD")
    const load = createIndexHistory(
      {
        read: async (path, call) => {
          const closeTs = closeOf(String(call?.params?.event_ticker)) ?? NaN
          asked.push(new Date(closeTs).toISOString())
          if (!isTradingMinute(CLOSES_AT_NIGHT, closeTs))
            throw new KalshiError("No such event.", 404, null)
          await rest.read(path, call)
          return { live_data: { details: chart(closeTs, MORNING + 2 * HOUR) } }
        },
      },
      night
    )
    const { minutes, failed } = await load(MORNING + 2 * HOUR, 80)
    expect(failed).toBe(0)
    // Friday from 10 AM, Monday, and nothing asked in between.
    expect(asked.toSorted()).toEqual([
      "2026-11-06T15:00:00.000Z",
      "2026-11-06T18:00:00.000Z",
      "2026-11-06T21:00:00.000Z",
      "2026-11-09T15:00:00.000Z",
      "2026-11-09T17:00:00.000Z",
    ])
    expect(minutes.some(({ ts }) => ts === EVENING)).toBe(true)
    expect(minutes.some(({ ts }) => ts === MORNING + HOUR)).toBe(true)
  })

  it("of a coin are asked for around the clock, and one that is not there is a failure", async () => {
    const sunday = Date.UTC(2026, 10, 8)
    expect(chartsFor(sunday + 14 * HOUR + MINUTE, 26)).toEqual(
      [15, 12, 9, 6, 3, 0, -3, -6, -9].map((hour) => sunday + hour * HOUR)
    )
    const { rest } = connect(() => true)
    const { failed } = await createIndexHistory(rest)(NOW, 26)
    expect(failed).toBe(chartsFor(NOW, 26).length)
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

  it("leaves out what an interruption left of a chart, for a price that is made around the clock", async () => {
    const zcash = coinOf("ZEC")
    if (!zcash) throw new Error("ZEC is not followed")
    // The chart of 2 PM goes on at 1:10 PM after a break. That of the next contract begins at 1:20 PM.
    const [from, to] = [NOW - 80 * MINUTE, NOW - 70 * MINUTE]
    const read = (_: string, call?: { params?: Record<string, string> }) => {
      const closeTs = closeOf(call?.params?.event_ticker ?? "") ?? NaN
      const details = chart(closeTs)
      const timeseries = (details.timeseries as { t: number }[])
        .slice(-3_601)
        .filter(({ t }) => t < from || t >= to)
      return Promise.resolve({
        live_data: { details: { ...details, timeseries } },
      })
    }
    const { minutes } = await createIndexHistory({ read }, zcash)(NOW, 3)
    const known = new Set(minutes.map(({ ts }) => ts))
    expect(known.has(from - 10 * MINUTE)).toBe(true)
    expect(known.has(to + 5 * MINUTE)).toBe(false)
    expect(known.has(to + 15 * MINUTE)).toBe(true)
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
