/**
 * The tests of the job `underlying-values`, with made-up charts:
 *
 * 1. a day: what is saved, closed time, a chart that still grows
 * 2. catching up: the newest first, back to the first day, stopping and going on
 * 3. what Kalshi does not have or refuses
 * 4. taking turns, no file storage
 */
import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { KalshiError } from "@ktrader/kalshi/rest"
import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import { fakeCharts, priceAt } from "../testing/underlying-charts"
import type { FakeChartsRequest } from "../testing/underlying-charts"
import { readUnderlyingDay, readUnderlyingValues } from "../underlying-values"
import { readUnderlyingsKept } from "../underlyings-kept"
import { KALSHI_LEASE, takeLease } from "./lease"
import { blobLike, finish } from "./testing/market"
import { runUnderlyingValues } from "./underlying-values"
import type { UnderlyingValuesRequest } from "./underlying-values"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const utc = (month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(2026, month - 1, day, hour, minute)
/** A Tuesday, 12:08 in New York. */
const NOW = utc(12, 29, 17, 8)

const rowOf = (id: string): UnderlyingChart => {
  const row = underlyingChartOf(id)
  if (!row) throw new Error(`No row ${id}`)
  return row
}
const [GOLD, INDEX, NASDAQ, FRANC, KRONA] = [
  "GOLD",
  "INX",
  "NDQ",
  "USDCHF",
  "USDSEK",
].map(rowOf) as [
  UnderlyingChart,
  UnderlyingChart,
  UnderlyingChart,
  UnderlyingChart,
  UnderlyingChart,
]

let store: DocumentStore
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  store = blobLike()
})
afterEach(() => {
  vi.useRealTimers()
})

async function run(
  charts: Partial<FakeChartsRequest>,
  request: Partial<UnderlyingValuesRequest> = {}
) {
  const { rest, asked } = fakeCharts({
    now: () => Date.now(),
    since: utc(12, 28),
    ...charts,
  })
  const report = await finish(
    runUnderlyingValues({
      store,
      clock: systemClock,
      deadline: Date.now() + 800 * SECOND,
      rest,
      ...request,
    })
  )
  return { report, asked }
}

const kept = async (id: string) => (await readUnderlyingsKept(store)).kept[id]
const day = (id: string, start: number) => readUnderlyingDay(store, id, start)

describe("a day", () => {
  it("is saved in seconds, with the events and the source they are from", async () => {
    const { report } = await run({}, { rows: [GOLD] })
    expect(report.failed).toBeUndefined()
    const saved = await day("GOLD", utc(12, 29))
    expect(saved?.source).toBe("pyth")
    expect(saved?.seconds).toHaveLength(1)
    // Up to noon: the hour that runs is not over yet.
    expect(saved?.seconds[0]?.from).toBe(utc(12, 29))
    expect(saved?.seconds[0]?.values).toHaveLength(17 * 3_600)
    expect(saved?.seconds[0]?.values[7]).toBe(priceAt(utc(12, 29) + 7 * SECOND))
    expect(saved?.minutes).toEqual([])
    expect(saved?.events).toHaveLength(17)
    expect(saved?.events.at(-1)).toBe("KXGOLD15M-26DEC291200")
  })

  it("is saved in minutes where there are no 15-minute contracts, once the day has closed", async () => {
    await run({}, { rows: [FRANC] })
    expect((await day("USDCHF", utc(12, 29)))?.events ?? []).toEqual([])
    const monday = await day("USDCHF", utc(12, 28))
    expect(monday?.events).toEqual(["KXUSDCHFAD-26DEC28"])
    expect(monday?.seconds).toEqual([])
    expect(monday?.minutes[0]?.values).toHaveLength(22 * 60)

    // 5 PM in New York has passed.
    vi.setSystemTime(utc(12, 29, 22, 8))
    await run({}, { rows: [FRANC] })
    const { gaps } = await readUnderlyingValues(
      store,
      "USDCHF",
      utc(12, 28),
      utc(12, 29, 22)
    )
    expect(gaps).toEqual([])
  })

  it("has nothing of the time in which its market is closed", async () => {
    vi.setSystemTime(utc(12, 30, 0, 8))
    await run({}, { rows: [GOLD] })
    const saved = await day("GOLD", utc(12, 29))
    expect(saved?.closed).toEqual([[utc(12, 29, 22), utc(12, 29, 23)]])
    expect(saved?.seconds.map(({ from }) => from)).toEqual([
      utc(12, 29),
      utc(12, 29, 23),
    ])
    expect(saved?.seconds[0]?.values).toHaveLength(22 * 3_600)
    expect(saved?.minutes).toEqual([])
  })

  it("holds the closing value of an index, which is worked out after the close", async () => {
    vi.setSystemTime(utc(12, 29, 21, 8))
    const late = utc(12, 29, 21) + 2 * MINUTE
    await run(
      {
        instead: (ticker) =>
          ticker === "KXINX-26DEC29H1600"
            ? {
                live_data: {
                  details: {
                    asset: "INX",
                    interval: "1m",
                    timeseries: [
                      { t: utc(12, 29, 20, 59), v: 1 },
                      { t: late, v: 2 },
                      { t: utc(12, 29, 21) + 6 * MINUTE, v: 3 },
                    ],
                  },
                },
              }
            : undefined,
      },
      { rows: [INDEX] }
    )
    expect((await day("INX", utc(12, 29)))?.minutes).toEqual([
      { from: late, values: [2] },
    ])
  })

  it("is saved as closed without a request when nothing trades", async () => {
    vi.setSystemTime(utc(12, 25, 17, 8))
    const { asked } = await run({}, { rows: [INDEX] })
    expect(asked.filter((ticker) => ticker.includes("26DEC25"))).toEqual([])
    expect(await day("INX", utc(12, 25))).toMatchObject({
      closed: [[utc(12, 25), utc(12, 26)]],
      events: [],
      without: [],
    })
    expect((await kept("INX"))?.empty).toEqual([])
  })

  it("leaves out the last value of a chart that still grows", async () => {
    vi.setSystemTime(NOW + 500)
    await run({}, { rows: [NASDAQ] })
    const runs = (await day("NDQ", utc(12, 29)))?.seconds
    // Only the hour before the request is drawn, and it began to be drawn at 12:08.
    expect(runs?.[0]?.from).toBe(NOW - HOUR + SECOND)
    expect(runs?.[0]?.values.length).toBe(3_599)
  })
})

describe("catching up", () => {
  it("takes the newest first and goes back to the first day that Kalshi has", async () => {
    const { asked, report } = await run(
      { since: utc(12, 23, 12) },
      { rows: [GOLD] }
    )
    expect(asked.slice(0, 2)).toEqual([
      "KXGOLD15M-26DEC291200",
      "KXGOLD15M-26DEC291100",
    ])
    expect(report.did.state).toBe("up_to_date")
    expect(report.left).toBeNull()
    const own = await kept("GOLD")
    expect(own?.firstTs).toBe(utc(12, 23, 12) + SECOND)
    expect(own?.newestTs).toBe(utc(12, 29, 17))
    // Five days of trading without a chart, and that is the end. A Saturday has none to miss.
    expect(own?.missed.seconds.toSorted()).toEqual(
      [17, 18, 20, 21, 22].map((date) => `2026-12-${date.toString()}`)
    )
    expect(own?.ends.seconds).toBe("2026-12-17")
    expect(own?.empty).toContain("2026-12-18")
  })

  it("asks for nothing twice, and a second run changes nothing", async () => {
    const first = await run({}, { rows: [GOLD, FRANC, KRONA] })
    expect(new Set(first.asked).size).toBe(first.asked.length)
    const before = await day("GOLD", utc(12, 28))
    vi.setSystemTime(NOW + 10 * MINUTE)
    const second = await run({}, { rows: [GOLD, FRANC, KRONA] })
    expect(second.asked).toEqual([])
    expect(second.report.did).toMatchObject({ state: "up_to_date", days: 0 })
    expect(await day("GOLD", utc(12, 28))).toEqual(before)
  })

  it("reads only the new hour when it comes back an hour later", async () => {
    await run({}, { rows: [GOLD] })
    vi.setSystemTime(NOW + HOUR)
    const { asked } = await run({}, { rows: [GOLD] })
    expect(asked).toEqual(["KXGOLD15M-26DEC291300"])
    expect((await day("GOLD", utc(12, 29)))?.seconds[0]?.values).toHaveLength(
      18 * 3_600
    )
  })

  it("stops at its budget and goes on where it stopped", async () => {
    const first = await run({}, { rows: [GOLD], mostRequests: 5 })
    expect(first.asked).toHaveLength(5)
    expect(first.report.did.state).toBe("behind")
    expect(first.report.left).toContain("The next run carries on")
    expect((await day("GOLD", utc(12, 29)))?.events).toHaveLength(5)
    const second = await run({}, { rows: [GOLD], mostRequests: 5 })
    expect(second.asked[0]).toBe("KXGOLD15M-26DEC290700")
  })

  it("fills the days of a stop, the newest first", async () => {
    await run({}, { rows: [GOLD] })
    vi.setSystemTime(NOW + 2 * DAY)
    const { asked } = await run({}, { rows: [GOLD] })
    expect(asked[0]).toBe("KXGOLD15M-26DEC311200")
    const { gaps } = await readUnderlyingValues(
      store,
      "GOLD",
      utc(12, 29),
      utc(12, 31, 17)
    )
    expect(gaps).toEqual([])
  })

  it("writes the same documents after its state was lost", async () => {
    await run({}, { rows: [GOLD] })
    const [before, state] = [await day("GOLD", utc(12, 28)), await kept("GOLD")]
    await store.remove(["jobs/underlying-values.json"])
    const { asked } = await run({}, { rows: [GOLD] })
    // Only what was missing and is not noted as such in a day yet.
    expect(asked.filter((ticker) => /26DEC2[89]/.test(ticker))).toEqual([])
    expect(await day("GOLD", utc(12, 28))).toEqual(before)
    expect(await kept("GOLD")).toMatchObject({
      firstTs: state?.firstTs,
      newestTs: state?.newestTs,
    })
  })

  it("puts the chart of a week into each of its days with one request", async () => {
    vi.setSystemTime(utc(12, 19, 12))
    const { asked } = await run({ since: utc(12, 13, 22) }, { rows: [KRONA] })
    expect(asked[0]).toBe("KXUSDSEKAW-26DEC18")
    for (const date of [14, 15, 16, 17, 18])
      expect((await day("USDSEK", utc(12, date)))?.events).toContain(
        "KXUSDSEKAW-26DEC18"
      )
  })
})

describe("what Kalshi does not have or refuses", () => {
  const isGold = "KXGOLD15M-26DEC291200"
  const missing = new KalshiError("not found", 404, "not_found")

  it("asks for a missing chart once more a day later, and never again", async () => {
    const instead = (ticker: string) =>
      ticker === isGold ? missing : undefined
    const count = async (hours: number) => {
      vi.setSystemTime(NOW + hours * HOUR)
      const { asked } = await run({ instead }, { rows: [GOLD] })
      return asked.filter((ticker) => ticker === isGold).length
    }
    expect(await count(0)).toBe(1)
    expect(await count(1)).toBe(0)
    expect(await count(25)).toBe(1)
    expect((await day("GOLD", utc(12, 29)))?.without).toEqual([isGold])
    expect(await count(50)).toBe(0)
    expect(await count(100)).toBe(0)
    // The chart of the day's minutes has filled the hole meanwhile.
    expect((await day("GOLD", utc(12, 29)))?.minutes).toEqual([
      expect.objectContaining({ from: utc(12, 29, 16) }),
    ])
  })

  it("keeps what is saved when a chart comes back empty", async () => {
    await run({}, { rows: [GOLD] })
    const before = (await day("GOLD", utc(12, 29)))?.seconds[0]?.values
    vi.setSystemTime(NOW + HOUR)
    await run({ since: NOW + DAY }, { rows: [GOLD] })
    expect((await day("GOLD", utc(12, 29)))?.seconds[0]?.values).toEqual(before)
  })

  it("does not take the chart of another time for the one it asked for", async () => {
    await run(
      {
        instead: (ticker) =>
          ticker === isGold
            ? {
                live_data: {
                  details: {
                    asset: "GOLD",
                    interval: "1s",
                    timeseries: [{ t: utc(12, 29, 21, 30), v: 5 }],
                  },
                },
              }
            : undefined,
      },
      { rows: [GOLD] }
    )
    expect((await day("GOLD", utc(12, 29)))?.events).not.toContain(isGold)
    expect((await kept("GOLD"))?.again).toHaveProperty(isGold)
  })

  it("refuses the chart of something else, says so, goes on, and asks again every day", async () => {
    const instead = (ticker: string) =>
      ticker === isGold
        ? {
            live_data: {
              details: { asset: "SILVER", interval: "1s", timeseries: [] },
            },
          }
        : undefined
    const { report } = await run({ instead }, { rows: [GOLD] })
    expect(report.did.problem).toContain("SILVER instead of GOLD")
    expect(report.failed).toBeUndefined()
    expect(report.did.charts).toBeGreaterThan(20)
    for (const days of [1, 2, 3]) {
      vi.setSystemTime(NOW + days * DAY + HOUR)
      expect((await run({ instead }, { rows: [GOLD] })).asked).toContain(isGold)
    }
    expect((await day("GOLD", utc(12, 29)))?.without).toEqual([])
    // Once the code can read it, it is there.
    vi.setSystemTime(NOW + 5 * DAY)
    await run({}, { rows: [GOLD] })
    expect((await day("GOLD", utc(12, 29)))?.events).toContain(isGold)
  })

  it("asks only once for a chart of seconds that nobody can draw any more", async () => {
    vi.setSystemTime(utc(12, 29, 21, 8))
    const first = await run({}, { rows: [NASDAQ] })
    expect((await day("NDQ", utc(12, 29)))?.without).toContain(
      "KXNDQ15M-26DEC291200"
    )
    vi.setSystemTime(utc(12, 30, 22, 8))
    const second = await run({}, { rows: [NASDAQ] })
    expect(first.asked).toContain("KXNDQ15M-26DEC291200")
    expect(second.asked).not.toContain("KXNDQ15M-26DEC291200")
  })

  it("asks before the close for seconds that are gone after it", async () => {
    vi.setSystemTime(utc(12, 29, 20, 56))
    await run({}, { rows: [NASDAQ] })
    const before = await day("NDQ", utc(12, 29))
    expect(before?.events).toContain("KXNDQ15M-26DEC291600")
    expect(before?.seconds[0]?.values).toHaveLength(3_600)
    // The day's chart brings the last four minutes.
    vi.setSystemTime(utc(12, 29, 21, 26))
    const { asked } = await run({}, { rows: [NASDAQ] })
    expect(asked).toEqual(["KXNASDAQ100-26DEC29H1600"])
    expect((await day("NDQ", utc(12, 29)))?.minutes.at(-1)).toMatchObject({
      from: utc(12, 29, 20, 56),
      values: { length: 4 },
    })
  })

  it("keeps the seconds of the Nasdaq whole when a run comes later than the one before", async () => {
    for (const minutes of [0, 34, 66, 60 + 38]) {
      vi.setSystemTime(NOW + minutes * MINUTE)
      await run({}, { rows: [NASDAQ] })
    }
    expect((await day("NDQ", utc(12, 29)))?.seconds).toHaveLength(1)
  })

  it("leaves Kalshi alone for a while after it asked for fewer requests", async () => {
    const { report, asked } = await run(
      { instead: () => new KalshiError("too many requests", 429, null) },
      { rows: [GOLD, INDEX] }
    )
    expect(asked).toHaveLength(1)
    expect(report.failed).toContain("too many requests")
    vi.setSystemTime(NOW + 5 * MINUTE)
    const soon = await run({}, { rows: [GOLD, INDEX] })
    expect(soon.asked).toEqual([])
    expect(soon.report.did.state).toBe("paused")
    vi.setSystemTime(NOW + 30 * MINUTE)
    const later = await run({}, { rows: [GOLD, INDEX] })
    expect(later.asked).toContain(isGold)
  })

  it("gives up after three failures in a row, and one that fails does not hold up the others", async () => {
    const down = new KalshiError("unavailable", 503, null)
    const all = await run({ instead: () => down }, { rows: [GOLD, INDEX] })
    expect(all.asked).toHaveLength(3)
    expect(all.report.failed).toContain("unavailable")

    vi.setSystemTime(NOW + 30 * MINUTE)
    const one = await run(
      { instead: (ticker) => (/^KXGOLD/.test(ticker) ? down : undefined) },
      { rows: [GOLD, INDEX] }
    )
    expect(one.report.failed).toBeUndefined()
    expect((await day("INX", utc(12, 29)))?.seconds).toHaveLength(1)
  })

  it("leaves a damaged document alone and says which", async () => {
    const name = "underlyings/GOLD/2026-12-29.json.gz"
    await store.write(name, "no archive")
    const { report } = await run({}, { rows: [GOLD] })
    expect(report.did.problem).toBe(`${name} is damaged.`)
    expect(Buffer.from((await store.read(name))!.body).toString()).toBe(
      "no archive"
    )
    expect((await day("GOLD", utc(12, 28)))?.seconds.length).toBeGreaterThan(0)
  })
})

describe("taking turns", () => {
  it("reads nothing while another job reads Kalshi's past", async () => {
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 20 * MINUTE)
    const { report, asked } = await run({}, { rows: [GOLD] })
    expect(asked).toEqual([])
    expect(report.did.state).toBe("busy")
    expect(report.failed).toBeUndefined()
  })

  it("gives the lease back", async () => {
    await run({}, { rows: [GOLD] })
    expect(
      await takeLease(store, KALSHI_LEASE, Date.now(), Date.now() + MINUTE)
    ).not.toBeNull()
  })

  it("needs file storage", async () => {
    const { report, asked } = await run({}, { store: memoryStore() })
    expect(asked).toEqual([])
    expect(report.did.state).toBe("no_file_storage")
  })
})
