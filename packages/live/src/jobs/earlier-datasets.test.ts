import type { MarketBars } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import {
  loadEarlierDataset,
  memoryStore,
  publishDataset,
  saveShard,
} from "@ktrader/db"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { BarsRequest } from "../bars"
import { systemClock } from "../clock"
import {
  neededForEarlierDays,
  readFilledDays,
  rememberEarlierDays,
} from "../earlier-days"
import { windowAt } from "../testing/fake-past"
import { indexDayOf } from "../testing/nights"
import { EARLIER_SERIES } from "./earlier-days"
import type { EarlierDaysRequest } from "./earlier-days"
import { fillEarlierDatasets } from "./earlier-datasets"
import { DATASETS } from "./history"
import type { DatasetPlan, HistoryDid } from "./history"
import { keepEarlierDay, loadWholeDatasets } from "./kept-days"
import { KALSHI_LEASE, takeLease } from "./lease"
import type { JobReport } from "./report"
import { sleep } from "./report"
import { blobLike, finish } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const WINDOW = 15 * MINUTE
const DAY = 24 * 60 * MINUTE
const NOW = Date.UTC(2027, 2, 10) + 2 * MINUTE
/** Every dataset begins here. */
const FIRST = Date.UTC(2027, 1, 8)

const planOf = (id: string): DatasetPlan => {
  const plan = DATASETS.find((one) => one.id === id)
  if (!plan) throw new Error(`no such dataset: ${id}`)
  return plan
}
const BITCOIN = planOf("btc-15m")
const LEVELS = planOf("btc-hourly")
/** Learning does not go back through these two. */
const [UNLEARNED, OTHER] = DATASETS.filter(
  ({ series }) =>
    UPDOWN_SERIES.some((one) => one.series === series) &&
    !EARLIER_SERIES.some((one) => one.series === series)
) as [DatasetPlan, DatasetPlan]

const windows = (from: number, to: number): MarketBars[] => {
  const first = Math.ceil(from / WINDOW)
  const count = Math.floor(to / WINDOW) - first + 1
  return Array.from({ length: count }, (_, i) => windowAt((first + i) * WINDOW))
}

async function begun(...plans: readonly DatasetPlan[]): Promise<DocumentStore> {
  const store = blobLike()
  for (const { id, title, kind, source } of plans)
    await publishDataset(
      store,
      { id, title, kind, stepMs: MINUTE, lockedFrom: FIRST + DAY, source },
      [await saveShard(store, id, windows(FIRST + MINUTE, FIRST + DAY))]
    )
  return store
}

interface PastOptions {
  /** The first midnight with markets. */
  begins?: number
  /** How long two hours of markets take. */
  partMs?: number
  onMarkets?: (request: BarsRequest) => void
}

function past({
  begins = 0,
  partMs = 25 * SECOND,
  onMarkets,
}: PastOptions = {}) {
  const asked: { series: string; day: number }[] = []
  const openIndex: EarlierDaysRequest["openIndex"] = () => async (to) => {
    await sleep(systemClock, SECOND)
    return indexDayOf(to)
  }
  const openBars: EarlierDaysRequest["openBars"] =
    () => async (request, signal) => {
      const { series, from, to } = request
      const day = Math.ceil((FIRST - to + 1) / DAY)
      if (!asked.some((one) => one.series === series && one.day === day))
        asked.push({ series, day })
      await sleep(systemClock, partMs)
      if (signal?.aborted) throw new Error("It took too long.")
      onMarkets?.(request)
      return to <= begins ? [] : windows(from, to)
    }
  return { openIndex, openBars, asked }
}

const historyReport = (
  state: HistoryDid["state"] = "up_to_date"
): JobReport<HistoryDid> =>
  ({
    job: "history",
    startedTs: Date.now(),
    tookMs: 0,
    missing: [],
    did: { state, days: {}, unread: [], problem: null },
    left: null,
  }) as unknown as JobReport<HistoryDid>

/** One run of the job, and then the time until the next one. */
async function run(
  store: DocumentStore,
  { openIndex, openBars }: Pick<EarlierDaysRequest, "openIndex" | "openBars">,
  datasets: readonly DatasetPlan[],
  state?: HistoryDid["state"]
) {
  const deadline = Date.now() + 800 * SECOND
  const report = await finish(
    fillEarlierDatasets(
      { store, clock: systemClock, deadline, openIndex, openBars, datasets },
      historyReport(state)
    ),
    800
  )
  vi.setSystemTime(Date.now() + 15 * MINUTE - report.tookMs)
  return report
}
/** Runs until nothing is left. */
async function runAll(...call: Parameters<typeof run>) {
  let report = await run(...call)
  for (let runs = 1; report.left !== null && runs < 60; runs++)
    report = await run(...call)
  return report
}
const daysOf = async (store: DocumentStore, id: string): Promise<number> =>
  (await loadEarlierDataset(store, id))?.shards.length ?? 0

beforeEach(() => void vi.useFakeTimers({ now: NOW }))
afterEach(() => void vi.useRealTimers())

describe("fillEarlierDatasets", () => {
  it("goes back to the first day of the series, the newest day first, and stops there for good", async () => {
    const store = await begun(UNLEARNED)
    const { asked, ...kalshi } = past({ begins: FIRST - 3 * DAY })
    const report = await runAll(store, kalshi, [UNLEARNED])
    expect(report).toMatchObject({ left: null, did: { problem: null } })
    // Three days, and a week in which there was nothing.
    expect(asked.map(({ day }) => day)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const [whole] = await loadWholeDatasets(store)
    expect(whole).toMatchObject({ isComplete: true })
    expect(whole?.whole.info.from).toBe(FIRST - 3 * DAY)
    expect(whole?.whole.shards.every(({ markets }) => markets === 96)).toBe(
      true
    )

    asked.length = 0
    expect(await run(store, kalshi, [UNLEARNED])).toMatchObject({
      left: null,
      did: { earlier: {} },
    })
    expect(asked).toEqual([])
  }, 60_000)

  it("goes on with a day that takes longer than a run", async () => {
    const store = await begun(UNLEARNED)
    let parts = 0
    const { asked, ...kalshi } = past({
      partMs: 150 * SECOND,
      onMarkets: () => void (parts += 1),
    })
    const first = await run(store, kalshi, [UNLEARNED])
    expect(first.did.earlier).toEqual({})
    expect(first.did.problem).toBeNull()
    expect(first.left).toContain("The next run carries on.")
    for (let runs = 0; runs < 10 && asked.length < 2; runs++)
      await run(store, kalshi, [UNLEARNED])
    expect(await daysOf(store, UNLEARNED.id)).toBe(1)
    // Every two hours of the first day were read once.
    expect(parts).toBeLessThan(2 * 12)
  }, 60_000)

  it("leaves to learning what learning is still to read, and reads the days that it did not keep", async () => {
    const store = await begun(BITCOIN)
    const { asked, ...kalshi } = past()
    expect(await run(store, kalshi, [BITCOIN])).toMatchObject({
      left: null,
      did: { earlier: {} },
    })
    expect(asked).toEqual([])
    const from = FIRST - 2 * DAY
    await rememberEarlierDays(store, BITCOIN.series, {
      from,
      empty: 0,
      failures: 0,
    })
    await runAll(store, kalshi, [BITCOIN])
    expect(asked.map(({ day }) => day)).toEqual([1, 2])
    expect(await daysOf(store, BITCOIN.id)).toBe(2)
  }, 60_000)

  it("reads the levels of a day after its windows", async () => {
    const store = await begun(BITCOIN, LEVELS, UNLEARNED, OTHER)
    const { asked, ...kalshi } = past({ begins: FIRST - DAY })
    const all = [BITCOIN, LEVELS, UNLEARNED, OTHER]
    // Learning has not come to Bitcoin's first day, so its levels wait.
    await runAll(store, kalshi, all)
    const series = new Set(asked.map((one) => one.series))
    expect(series).toEqual(new Set([UNLEARNED.series, OTHER.series]))
    expect(asked.slice(0, 4).map(({ day }) => day)).toEqual([1, 1, 2, 2])

    asked.length = 0
    await rememberEarlierDays(store, BITCOIN.series, {
      from: FIRST - DAY,
      empty: 0,
      failures: 0,
    })
    await run(store, kalshi, all)
    expect(asked.map((one) => [one.series, one.day])).toEqual([
      [BITCOIN.series, 1],
      [LEVELS.series, 1],
    ])
  }, 60_000)

  it("reads the dataset first that reaches back least, also when it is the levels", async () => {
    const store = await begun(BITCOIN, LEVELS, UNLEARNED)
    await keepEarlierDay(store, UNLEARNED.id, FIRST, [])
    await keepEarlierDay(store, BITCOIN.id, FIRST, [])
    const { asked, ...kalshi } = past({ begins: FIRST - 2 * DAY })
    await runAll(store, kalshi, [BITCOIN, LEVELS, UNLEARNED])
    expect(asked.slice(0, 2).map((one) => [one.series, one.day])).toEqual([
      [LEVELS.series, 1],
      [UNLEARNED.series, 2],
    ])
  }, 60_000)

  it("waits for the newest days, and for whoever has Kalshi", async () => {
    const store = await begun(UNLEARNED)
    const { asked, ...kalshi } = past()
    for (const state of ["behind", "busy"] as const)
      expect(await run(store, kalshi, [UNLEARNED], state)).toMatchObject({
        did: { state, earlier: {} },
      })
    const now = Date.now()
    await takeLease(store, KALSHI_LEASE, now, now + 14 * MINUTE)
    const report = await run(store, kalshi, [UNLEARNED])
    expect(report).toMatchObject({ did: { earlier: {}, problem: null } })
    expect(asked).toEqual([])
  })

  it("lets others in after every turn", async () => {
    const store = await begun(UNLEARNED)
    const { openIndex, openBars } = past()
    let isOver = false
    let free = 0
    const learning = async (): Promise<void> => {
      while (!isOver) {
        await sleep(systemClock, MINUTE)
        const now = Date.now()
        const lease = await takeLease(store, KALSHI_LEASE, now, now + MINUTE)
        if (lease) free += 1
        await lease?.release()
      }
    }
    const other = learning()
    await run(store, { openIndex, openBars }, [UNLEARNED])
    isOver = true
    await finish(other)
    expect(free).toBeGreaterThanOrEqual(3)
  })

  it("tries a day again that failed, goes on with the others, and never takes it for the first of the series", async () => {
    const store = await begun(UNLEARNED, OTHER)
    const { openIndex, openBars } = past({
      begins: FIRST - 2 * DAY,
      onMarkets: ({ series, to }) => {
        if (series === UNLEARNED.series && to > FIRST - DAY)
          throw new Error("Kalshi sent nonsense.")
      },
    })
    const kalshi = { openIndex, openBars }
    const both = [UNLEARNED, OTHER]
    const report = await run(store, kalshi, both)
    expect(report.did.problem).toContain("Kalshi sent nonsense.")
    expect(report.left).toContain("The next run carries on.")
    expect(await daysOf(store, OTHER.id)).toBeGreaterThan(0)
    expect(await loadEarlierDataset(store, UNLEARNED.id)).toBeNull()

    await runAll(store, kalshi, both)
    const earlier = await loadEarlierDataset(store, UNLEARNED.id)
    expect(earlier?.emptyDays?.at(-1)).toMatchObject({
      to: FIRST,
      isUnread: true,
    })
    expect(earlier?.shards.map(({ from }) => from)).toEqual([FIRST - 2 * DAY])
  }, 120_000)

  it("reads the contracts without nightly odds when their index begins later", async () => {
    const eth = planOf("eth-15m")
    const store = await begun(eth)
    await rememberEarlierDays(store, eth.series, {
      from: FIRST - 10 * DAY,
      empty: 7,
      failures: 0,
    })
    const { openBars } = past({ begins: FIRST - 2 * DAY })
    const openIndex: EarlierDaysRequest["openIndex"] = () => (to) =>
      to > FIRST - 20 * DAY
        ? Promise.resolve(indexDayOf(to))
        : Promise.reject(new Error("Nobody has a price of that day."))
    let report = await run(store, { openIndex, openBars }, [eth])
    for (let runs = 0; report.left !== null && runs < 300; runs++)
      report = await run(store, { openIndex, openBars }, [eth])
    expect(report.left).toBeNull()
    const [reading] = await loadWholeDatasets(store)
    expect(reading).toMatchObject({ isComplete: true })
    expect(reading?.whole.shards).toHaveLength(3)
    expect(reading?.whole.emptyDays).toEqual([])
  }, 120_000)

  it("saves no levels while the windows of their day are missing between two others", async () => {
    const store = await begun(BITCOIN, LEVELS)
    await rememberEarlierDays(store, BITCOIN.series, {
      from: FIRST - 12 * DAY,
      empty: 7,
      failures: 0,
    })
    // Learning kept the week before the series, and none of the days after it.
    for (let day = 5; day < 12; day++)
      await keepEarlierDay(store, BITCOIN.id, FIRST - day * DAY, [])
    const { openIndex, openBars } = past({
      onMarkets: ({ series }) => {
        if (series === BITCOIN.series) throw new Error("Kalshi is away.")
      },
    })
    await run(store, { openIndex, openBars }, [BITCOIN, LEVELS])
    expect(await loadEarlierDataset(store, LEVELS.id)).toBeNull()
  })

  it("goes on with the others while Kalshi refuses one dataset", async () => {
    const store = await begun(UNLEARNED, OTHER)
    const { openIndex, openBars, asked } = past()
    const report = historyReport("behind")
    report.did.unread = [UNLEARNED.id]
    await finish(
      fillEarlierDatasets(
        {
          store,
          clock: systemClock,
          deadline: Date.now() + 800 * SECOND,
          openIndex,
          openBars,
          datasets: [UNLEARNED, OTHER],
        },
        report
      ),
      800
    )
    expect(new Set(asked.map(({ series }) => series))).toEqual(
      new Set([OTHER.series])
    )
  })

  it("keeps the days of the index that its next day rests on, and no longer than that", async () => {
    const store = await begun(LEVELS, BITCOIN)
    const isNeeded = async () =>
      (await neededForEarlierDays(store, "BTC"))(FIRST - DAY)
    expect(await isNeeded()).toBe(false)
    await rememberEarlierDays(store, BITCOIN.series, {
      from: FIRST - DAY,
      empty: 7,
      failures: 0,
    })
    const { openIndex, openBars } = past({ partMs: 150 * SECOND })
    await run(store, { openIndex, openBars }, [BITCOIN])
    expect(await isNeeded()).toBe(true)
    // Learning has it again: nothing here is next.
    await rememberEarlierDays(store, BITCOIN.series, {
      from: FIRST,
      empty: 0,
      failures: 0,
    })
    await run(store, { openIndex, openBars }, [BITCOIN])
    expect(await readFilledDays(store)).toEqual({})
  })

  it("does nothing without file storage", async () => {
    const { asked, ...kalshi } = past()
    const report = await run(memoryStore(), kalshi, [UNLEARNED])
    expect(report.did.earlier).toEqual({})
    expect(asked).toEqual([])
  })
})
