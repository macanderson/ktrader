/**
 * The tests of the job `underlying-values`, with made-up charts:
 *
 * 1. a day: what is saved, closed time, a chart that still grows
 * 2. catching up: the newest first, back to the first day, stopping and going on
 * 3. charts of the hour before the request
 * 4. what Kalshi does not have or refuses
 * 5. taking turns, no file storage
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
import {
  hasAllOf,
  readUnderlyingsKept,
  saveUnderlyingsKept,
} from "../underlyings-kept"
import { KALSHI_LEASE, takeLease, waitForLease } from "./lease"
import { sleep } from "./report"
import { blobLike, finish } from "./testing/market"
import { runUnderlyingValues } from "./underlying-values"
import type { UnderlyingValuesRequest } from "./underlying-values"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** For a test that reads weeks of seconds. The limit counts time on the clock, and on a machine that does other work too such a test takes more than the usual 5 seconds. */
const SLOW_MS = 60_000
const utc = (month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(2026, month - 1, day, hour, minute)
/** A Tuesday, 12:08 in New York. */
const NOW = utc(12, 29, 17, 8)

const rowOf = (id: string): UnderlyingChart => {
  const row = underlyingChartOf(id)
  if (!row) throw new Error(`No row ${id}`)
  return row
}
const GOLD = rowOf("GOLD")
const INDEX = rowOf("INX")
const NASDAQ = rowOf("NDQ")
const SINGAPORE = rowOf("USDSGD")
const FRANC = rowOf("USDCHF")
const YUAN = rowOf("USDCNY")
const KRONA = rowOf("USDSEK")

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
    }),
    800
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

  it("is saved in seconds where Kalshi lists no 15-minute contract and draws them all the same", async () => {
    await run({}, { rows: [SINGAPORE] })
    const saved = await day("USDSGD", utc(12, 29))
    expect(saved?.events.at(-1)).toBe("KXUSDSGD15M-26DEC291200")
    expect(saved?.seconds).toMatchObject([{ values: { length: 17 * 3_600 } }])
  })

  it("is saved in minutes where Kalshi draws no seconds, once the day has closed", async () => {
    await run({}, { rows: [FRANC] })
    expect((await day("USDCHF", utc(12, 29)))?.events ?? []).toEqual([])
    const monday = await day("USDCHF", utc(12, 28))
    expect(monday?.events).toEqual(["KXUSDCHFAD-26DEC28"])
    expect(monday?.seconds).toEqual([])
    expect(monday?.minutes).toMatchObject([
      { event: "KXUSDCHFAD-26DEC28", runs: [{ values: { length: 22 * 60 } }] },
    ])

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
    expect(saved?.minutes).toMatchObject([
      { event: "KXGOLDD-26DEC2917", runs: [{ values: { length: 22 * 60 } }] },
    ])
  })

  it("keeps a second price that Kalshi drew of the same minutes, and does not mix the two", async () => {
    vi.setSystemTime(utc(12, 30, 0, 8))
    const isDaily = (ticker: string) => ticker === "KXGOLDD-26DEC2917"
    await run(
      {
        isAnother: isDaily,
        // One hour has no seconds.
        instead: (ticker) =>
          ticker === "KXGOLD15M-26DEC291200"
            ? new KalshiError("not found", 404, "not_found")
            : undefined,
      },
      { rows: [GOLD] }
    )
    const { values, others, gaps } = await readUnderlyingValues(
      store,
      "GOLD",
      utc(12, 29, 1),
      utc(12, 29, 22)
    )
    expect(
      values.every(({ ts, value }) => value === priceAt(ts - SECOND))
    ).toBe(true)
    expect(values.every(({ everyMs }) => everyMs === SECOND)).toBe(true)
    expect(others).toHaveLength(21 * 60 + 1)
    expect(gaps).toEqual([[utc(12, 29, 16), utc(12, 29, 17)]])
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
      {
        event: "KXINX-26DEC29H1600",
        runs: [
          { from: utc(12, 29, 20, 59), values: [1] },
          { from: late, values: [2] },
        ],
      },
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
    expect(own?.seconds).toEqual({
      from: "2026-12-17",
      missed: expect.any(Array) as string[],
      isOver: true,
    })
    expect(own?.seconds.missed.toSorted()).toEqual(
      [17, 18, 20, 21, 22].map((date) => `2026-12-${date.toString()}`)
    )
    // Each of them is asked for once more a day later, and only then it is sure.
    expect(own && hasAllOf(GOLD, own)).toBe(false)
    vi.setSystemTime(NOW + DAY + HOUR)
    await run({ since: utc(12, 23, 12) }, { rows: [GOLD] })
    const later = await kept("GOLD")
    expect(later?.seconds).toEqual(own?.seconds)
    expect(later && hasAllOf(GOLD, later)).toBe(true)
    expect(later?.empty).toContain("2026-12-18")
  })

  it.each([
    ["at once", 0],
    ["on its way back", 350],
  ])(
    "goes on back when Kalshi only says for a while that it has nothing: %s",
    async (_, before) => {
      const since = utc(12, 2)
      if (before > 0)
        await run({ since }, { rows: [GOLD], mostRequests: before })
      vi.setSystemTime(NOW + 10 * MINUTE)
      const nothing = { since: NOW + DAY }
      await run(nothing, { rows: [GOLD], mostRequests: 2_000 })
      const stopped = await kept("GOLD")
      expect(stopped?.seconds.isOver).toBe(true)
      expect(stopped && hasAllOf(GOLD, stopped)).toBe(false)

      for (const days of [1, 2]) {
        vi.setSystemTime(NOW + days * DAY + HOUR)
        await run({ since }, { rows: [GOLD], mostRequests: 2_000 })
      }
      const { gaps } = await readUnderlyingValues(store, "GOLD", since, NOW)
      expect(gaps).toEqual([])
      const own = await kept("GOLD")
      expect(own?.firstTs).toBe(since + SECOND)
      expect(own?.seconds).toMatchObject({ from: "2026-11-26", isOver: true })
      expect(own && hasAllOf(GOLD, own)).toBe(true)
    },
    SLOW_MS
  )

  it(
    "does not take one missing chart of a week for the end",
    async () => {
      vi.setSystemTime(utc(12, 19, 12))
      const { asked } = await run(
        {
          since: utc(11, 29, 22),
          instead: (ticker) =>
            ticker === "KXUSDSEKAW-26DEC11"
              ? new KalshiError("not found", 404, "not_found")
              : undefined,
        },
        { rows: [KRONA] }
      )
      expect(asked).toContain("KXUSDSEKAW-26DEC04")
      expect((await day("USDSEK", utc(12, 1)))?.events).toEqual([
        "KXUSDSEKAW-26DEC04",
      ])
    },
    SLOW_MS
  )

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

  describe("when the hours of a row were corrected", () => {
    const withDays = (
      row: UnderlyingChart,
      days: UnderlyingChart["tradingHours"]["days"]
    ): UnderlyingChart => ({
      ...row,
      tradingHours: {
        ...row.tradingHours,
        days: { ...row.tradingHours.days, ...days },
      },
    })
    const gapsOf = async (id: string, from: number, to: number) =>
      (await readUnderlyingValues(store, id, from, to)).gaps

    it("reads a trading day that was saved as a holiday, and then nothing twice", async () => {
      const since = utc(12, 23)
      // What the table said before: the yuan kept Christmas.
      const before = withDays(YUAN, {
        "2026-12-24": [[0, 690]],
        "2026-12-25": [],
      })
      await run({ since }, { rows: [before] })
      expect(await day("USDCNY", utc(12, 25))).toMatchObject({
        closed: [[utc(12, 25), utc(12, 26)]],
        events: [],
      })
      expect((await kept("USDCNY"))?.open).not.toHaveProperty("2026-12-25")

      const { asked } = await run({ since }, { rows: [YUAN] })
      expect(asked).toContain("KXUSDCNY15M-26DEC251000")
      // 9:30 AM to 11:30 PM in Shanghai.
      const closed = [
        [utc(12, 25), utc(12, 25, 1, 30)],
        [utc(12, 25, 16, 30), utc(12, 26)],
      ]
      expect((await day("USDCNY", utc(12, 25)))?.closed).toEqual(closed)
      expect(await gapsOf("USDCNY", utc(12, 24), utc(12, 26))).toEqual([])
      expect((await run({ since }, { rows: [YUAN] })).asked).toEqual([])
    })

    it("does so for a state from before the hours were kept in it", async () => {
      const since = utc(12, 23)
      const before = withDays(YUAN, { "2026-12-25": [] })
      await run({ since }, { rows: [before] })
      const state = await readUnderlyingsKept(store)
      delete state.kept.USDCNY?.hours
      await saveUnderlyingsKept(store, state)
      await run({ since }, { rows: [YUAN] })
      expect(await gapsOf("USDCNY", utc(12, 25), utc(12, 26))).toEqual([])
    })

    it("asks again for a saved chart of which a part was left out as closed", async () => {
      const since = utc(12, 27, 22)
      // As if the franc had stopped at 1 PM on Monday. Its chart of the day has the same name.
      const before = withDays(FRANC, { "2026-12-28": [[0, 780]] })
      await run({ since }, { rows: [before] })
      expect((await day("USDCHF", utc(12, 28)))?.events).toEqual([
        "KXUSDCHFAD-26DEC28",
      ])
      await run({ since }, { rows: [FRANC] })
      expect(await gapsOf("USDCHF", utc(12, 28), utc(12, 28, 22))).toEqual([])
    })

    it("asks again for one that was missing while its time counted as closed", async () => {
      const since = utc(12, 23)
      // As if it had stopped at 9:30 here. The chart of the hour up to 9:30 is another one.
      const before = withDays(YUAN, { "2026-12-25": [[0, 570]] })
      const ticker = "KXUSDCNYAD-26DEC25"
      const instead = (asked: string) =>
        asked === ticker ? { live_data: null } : undefined
      await run({ since, instead }, { rows: [before] })
      vi.setSystemTime(NOW + DAY + HOUR)
      await run({ since, instead }, { rows: [before] })
      expect((await day("USDCNY", utc(12, 25)))?.without).toContain(ticker)
      const { asked } = await run({ since }, { rows: [YUAN] })
      expect(asked).toContain(ticker)
      const saved = await day("USDCNY", utc(12, 25))
      expect(saved?.without).not.toContain(ticker)
      expect(saved?.events).toContain(ticker)
    })

    it("keeps what was saved of time that is closed now", async () => {
      await run({}, { rows: [GOLD] })
      const before = await day("GOLD", utc(12, 28))
      const short = withDays(GOLD, { "2026-12-28": [[0, 780]] })
      await run({}, { rows: [short] })
      expect(await day("GOLD", utc(12, 28))).toEqual({
        ...before,
        closed: [[utc(12, 28, 18), utc(12, 29)]],
      })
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

describe("charts of the hour before the request", () => {
  const NASDAQ_DAY = "KXNASDAQ100-26DEC29H1600"
  /** Runs at these minutes from noon in New York on. */
  const runsAt = async (
    minutes: readonly number[],
    charts: Partial<FakeChartsRequest> = {}
  ) => {
    let asked: string[] = []
    for (const minute of minutes) {
      vi.setSystemTime(utc(12, 29, 17, minute))
      ;({ asked } = await run(charts, { rows: [NASDAQ] }))
    }
    return asked
  }
  const seconds = async () => (await day("NDQ", utc(12, 29)))?.seconds

  it("bring every second up to the close, and the closing value after it", async () => {
    // At 26 and 56 past, as it is scheduled. The market closes at 21:00 UTC.
    const asked = await runsAt([206, 236, 266])
    expect(asked).toEqual(["KXNDQ15M-26DEC291615", NASDAQ_DAY])
    const [last, closing] = (await seconds())?.slice(-2) ?? []
    expect(last).toMatchObject({
      from: utc(12, 29, 19, 26),
      values: { length: 94 * 60 },
    })
    expect(closing).toEqual({
      from: utc(12, 29, 21) + SECOND,
      values: [priceAt(utc(12, 29, 21) + SECOND)],
    })
    // Nothing is left to ask for.
    expect(await runsAt([296])).toEqual([])
  })

  it.each([
    ["fails", new KalshiError("unavailable", 503, null)],
    ["finds nothing", new KalshiError("not found", 404, "not_found")],
  ])("are asked for again when the run after the close %s", async (_, why) => {
    await runsAt([206, 236])
    await runsAt([266], {
      instead: (ticker) => (ticker.startsWith("KXNDQ15M") ? why : undefined),
    })
    expect(await runsAt([296])).toContain("KXNDQ15M-26DEC291615")
    expect((await seconds())?.at(-2)).toMatchObject({
      from: utc(12, 29, 19, 26),
      values: { length: 94 * 60 },
    })
  })

  it("stay whole when a run comes later than the one before", async () => {
    await runsAt([8, 42, 74, 106])
    expect(await seconds()).toHaveLength(1)
  })

  it("are not asked for when they show none of their time any more", async () => {
    // Those that closed from 11:30 on are left, and the ones that closed at 10 and 11 are gone.
    expect(await runsAt([8])).toEqual(
      expect.arrayContaining(["KXNDQ15M-26DEC291200", "KXNDQ15M-26DEC291130"])
    )
    store = blobLike()
    const asked = await runsAt([8])
    expect(asked.filter((ticker) => /15M/.test(ticker))).toEqual([
      "KXNDQ15M-26DEC291200",
      "KXNDQ15M-26DEC291130",
    ])
    // Of the days before there is nothing at all by the second.
    expect((await kept("NDQ"))?.seconds.isOver).toBe(true)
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
    const { values, gaps } = await readUnderlyingValues(
      store,
      "GOLD",
      utc(12, 29, 16),
      utc(12, 29, 18)
    )
    expect(values.filter(({ everyMs }) => everyMs === MINUTE)).toHaveLength(60)
    expect(gaps).toEqual([])
  })

  it("asks once more a day later for a chart that broke off, and keeps what came of it", async () => {
    // Noon breaks off for good, eleven only for a while, and ten is not there the second time.
    const [ELEVEN, TEN] = [
      "KXGOLD15M-26DEC291100",
      "KXGOLD15M-26DEC291000",
    ] as const
    const short = [isGold, ELEVEN, TEN]
    const lacks = (ticker: string) => (short.includes(ticker) ? 12 * MINUTE : 0)
    const first = await run({ lacks }, { rows: [GOLD] })
    expect(first.asked.filter((one) => short.includes(one))).toHaveLength(3)
    expect((await day("GOLD", utc(12, 29)))?.events).toEqual(
      expect.arrayContaining(short)
    )

    const count = async (hours: number) => {
      vi.setSystemTime(NOW + hours * HOUR)
      const { asked } = await run(
        {
          lacks: (ticker) => (ticker === isGold ? 12 * MINUTE : 0),
          instead: (ticker) => (ticker === TEN ? missing : undefined),
        },
        { rows: [GOLD] }
      )
      return asked.filter((ticker) => short.includes(ticker)).length
    }
    expect(await count(1)).toBe(0)
    expect((await kept("GOLD"))?.open).toHaveProperty("2026-12-29")
    expect(await count(25)).toBe(3)
    expect(await count(50)).toBe(0)
    expect(await count(100)).toBe(0)

    const saved = await day("GOLD", utc(12, 29))
    const missed = (from: number, to: number) => {
      const has = saved?.seconds.some(
        (run) => run.from <= from && run.from + run.values.length * SECOND >= to
      )
      return !has
    }
    expect(missed(utc(12, 29, 15), utc(12, 29, 16))).toBe(false)
    expect(missed(utc(12, 29, 14), utc(12, 29, 14, 48))).toBe(false)
    expect(missed(utc(12, 29, 14, 48), utc(12, 29, 15))).toBe(true)
    expect(missed(utc(12, 29, 16), utc(12, 29, 16, 48))).toBe(false)
    expect(missed(utc(12, 29, 16, 48), utc(12, 29, 17))).toBe(true)
    expect(saved?.without).toEqual([])
    expect((await kept("GOLD"))?.open).not.toHaveProperty("2026-12-29")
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

  it("reads the rest of the day when Kalshi has an error for one event, and asks for that one until it has a chart", async () => {
    const broken = "KXGOLD15M-26DEC291000"
    const instead = (ticker: string) =>
      ticker === broken ? new KalshiError("internal", 500, null) : undefined
    const at = async (ms: number, charts: Partial<FakeChartsRequest>) => {
      vi.setSystemTime(NOW + ms)
      const { report, asked } = await run(charts, { rows: [GOLD] })
      return { report, times: asked.filter((one) => one === broken).length }
    }
    const first = await at(0, { instead })
    expect(first.report.failed).toBeUndefined()
    expect(first.report.did.problem).toContain(broken)
    expect((await day("GOLD", utc(12, 29)))?.events).toHaveLength(16)

    // It is asked for soon, then once a day, and no other run fails because of it.
    expect((await at(30 * MINUTE, { instead })).times).toBe(1)
    for (let hours = 1; hours < 24; hours++) {
      const { report, times } = await at(hours * HOUR, { instead })
      expect(times).toBe(0)
      expect(report.failed).toBeUndefined()
    }
    expect((await at(25 * HOUR, { instead })).times).toBe(1)

    // Its hour is a hole, and the day stays open for as long.
    vi.setSystemTime(NOW + 4 * DAY)
    await run({ instead }, { rows: [GOLD] })
    const saved = await day("GOLD", utc(12, 29))
    // Around the hole, and after the break at 5 PM in New York.
    expect(saved?.seconds.map(({ values }) => values.length / 3_600)).toEqual([
      14, 7, 1,
    ])
    expect(saved?.without).toEqual([])
    expect((await kept("GOLD"))?.open).toHaveProperty("2026-12-29")

    expect((await at(6 * DAY, {})).times).toBe(1)
    expect((await day("GOLD", utc(12, 29)))?.events).toContain(broken)
    expect((await kept("GOLD"))?.failed).toEqual({})
    expect((await kept("GOLD"))?.open).not.toHaveProperty("2026-12-29")
  })

  it("leaves a day after two failures in a row and goes on with it later, past the events that fail", async () => {
    const broken = [
      "KXGOLD15M-26DEC291100",
      "KXGOLD15M-26DEC291000",
      "KXGOLD15M-26DEC290900",
    ]
    const instead = (ticker: string) =>
      broken.includes(ticker)
        ? new KalshiError("internal", 500, null)
        : undefined
    const { report } = await run({ instead }, { rows: [GOLD] })
    expect(report.failed).toBeUndefined()
    // Noon alone came of this day, and the day before is whole.
    expect((await day("GOLD", utc(12, 29)))?.events).toHaveLength(1)
    expect((await day("GOLD", utc(12, 28)))?.seconds.length).toBeGreaterThan(0)
    for (const minutes of [30, 60, 90]) {
      vi.setSystemTime(NOW + minutes * MINUTE)
      await run({ instead }, { rows: [GOLD] })
    }
    const events = (await day("GOLD", utc(12, 29)))?.events ?? []
    expect(events).toContain("KXGOLD15M-26DEC290800")
    expect(events.filter((ticker) => broken.includes(ticker))).toEqual([])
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
  /** Kalshi answers a request after this long. */
  const slow = (ms: number, charts: Partial<FakeChartsRequest> = {}) => {
    const { rest, asked } = fakeCharts({
      now: () => Date.now(),
      since: utc(12, 1),
      ...charts,
    })
    return {
      asked,
      rest: {
        read: async (...call: Parameters<typeof rest.read>) => {
          await sleep(systemClock, ms)
          return rest.read(...call)
        },
      },
    }
  }

  it("gives the lease back after four minutes, also with new charts left", async () => {
    const { rest, asked } = slow(10 * SECOND)
    const { report } = await run({}, { rows: [GOLD, SINGAPORE], rest })
    // An hour and more of charts is due, and one is begun just before the time is up.
    expect(asked).toHaveLength(24)
    expect(report.tookMs).toBe(240 * SECOND)
    expect(report.did.state).toBe("behind")
    expect(
      await takeLease(store, KALSHI_LEASE, Date.now(), Date.now() + MINUTE)
    ).not.toBeNull()
  })

  it("lets a job that asks once a minute read in between while it goes back in time", async () => {
    await run({}, { rows: [GOLD], mostRequests: 17 })
    vi.setSystemTime(NOW + 10 * MINUTE)
    let [inARow, most, turns] = [0, 0, 0]
    /** As learning does: it leaves when the lease is taken, and comes back a minute later. */
    const learn = async (): Promise<void> => {
      const now = Date.now()
      const lease = await takeLease(store, KALSHI_LEASE, now, now + MINUTE)
      inARow = lease ? 0 : inARow + 1
      most = Math.max(most, inARow)
      if (!lease) return
      turns++
      await sleep(systemClock, 20 * SECOND)
      await lease.release()
    }
    const timer = setInterval(() => void learn(), MINUTE)
    // Half a minute into the run, so that it meets a turn in its middle.
    await vi.advanceTimersByTimeAsync(MINUTE / 2)
    const { rest, asked } = slow(SECOND / 2)
    await run({}, { rows: [GOLD], rest, mostRequests: 1_000 })
    clearInterval(timer)
    expect(asked.length).toBeGreaterThan(100)
    expect(turns).toBeGreaterThan(3)
    expect(most).toBe(1)
  })

  it.each([
    ["not begun", 17],
    ["broken off", 50],
  ])(
    "holds nobody up for a day that is long past and %s",
    async (_, before) => {
      await run({ since: utc(12, 1) }, { rows: [GOLD], mostRequests: before })
      const open = Object.entries((await kept("GOLD"))?.open ?? {})
      const isBrokenOff = open.some(
        ([name, ts]) => ts === 0 && name < "2026-12-28"
      )
      expect(isBrokenOff).toBe(before === 50)
      vi.setSystemTime(NOW + 10 * MINUTE)
      const lease = () =>
        takeLease(store, KALSHI_LEASE, Date.now(), Date.now() + HOUR)
      const held = await lease()
      // While somebody waits in line, nobody who does not wait gets the lease.
      let next: Awaited<ReturnType<typeof lease>> = null
      setTimeout(() => {
        void held?.release().then(async () => {
          next = await lease()
        })
      }, 3 * MINUTE)
      const { report, asked } = await run({}, { rows: [GOLD] })
      expect(next).not.toBeNull()
      expect(asked).toEqual([])
      expect(report.did.state).toBe("behind")
    }
  )

  it("reads nothing while another job reads Kalshi's past", async () => {
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 20 * MINUTE)
    const { report, asked } = await run({}, { rows: [GOLD] })
    expect(asked).toEqual([])
    expect(report.did.state).toBe("busy")
    expect(report.failed).toBeUndefined()
  })

  it("keeps its place in line from one run to the next", async () => {
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 20 * MINUTE)
    const first = await run({}, { rows: [GOLD] })
    expect(first.report.did.state).toBe("busy")
    // Somebody who came after that run waits before the next one begins, and would keep the lease for long.
    vi.setSystemTime(NOW + 15 * MINUTE)
    void waitForLease({
      store,
      job: KALSHI_LEASE,
      clock: systemClock,
      until: NOW + 2 * HOUR,
      waitUntil: NOW + HOUR,
      name: "came later",
    })
    vi.setSystemTime(NOW + 16 * MINUTE)
    const second = await run({}, { rows: [GOLD] })
    expect(second.report.did.state).not.toBe("busy")
    expect(second.asked.length).toBeGreaterThan(0)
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
