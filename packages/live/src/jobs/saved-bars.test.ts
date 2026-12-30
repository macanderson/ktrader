import type { MarketBars } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { publishDataset, saveShard } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "../bars"
import { fakePast, windowAt } from "../testing/fake-past"
import { datasetOf, forgetParts, withSavedBars } from "./saved-bars"
import { blobLike } from "./testing/market"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WINDOW = 15 * MINUTE
const MONDAY = Date.UTC(2026, 10, 16)
const [TUESDAY, WEDNESDAY, THURSDAY] = [1, 2, 3].map(
  (days) => MONDAY + days * DAY
) as [number, number, number]
const NOW = THURSDAY + 12 * HOUR
const series = "KXETH15M"

const windowsOf = (dayEnd: number, nightly?: number): MarketBars[] =>
  Array.from({ length: 96 }, (_, i) =>
    windowAt(dayEnd - DAY + (i + 1) * WINDOW, 0.5, nightly)
  )
const closes = (bars: readonly MarketBars[]) => bars.map((one) => one.closeTs)

/** Leaves a dataset as the history job does. */
async function leaveDays(
  store: DocumentStore,
  days: readonly (readonly MarketBars[])[],
  emptyDays: { from: number; to: number; missingEvents: number }[] = []
): Promise<void> {
  const id = datasetOf(series)
  const shards = []
  for (const markets of days) shards.push(await saveShard(store, id, markets))
  await publishDataset(
    store,
    {
      id,
      title: "Ethereum, 15 minutes",
      kind: "updown",
      stepMs: MINUTE,
      lockedFrom: THURSDAY,
      source: "Made up",
    },
    shards,
    emptyDays
  )
}

const partsIn = async (store: DocumentStore): Promise<string[]> =>
  (await store.list("jobs/parts/")).documents.map(({ name }) => name).sort()

describe("saved days", () => {
  it("come from the dataset up to the first day that it does not have, and Kalshi is not asked", async () => {
    const store = blobLike()
    await leaveDays(store, [windowsOf(TUESDAY), windowsOf(WEDNESDAY)])
    const { load, asked } = fakePast()
    const { saved } = withSavedBars(
      () => store,
      load,
      () => NOW
    )
    const from = MONDAY + 6 * HOUR
    const found = await saved?.({ series, from, to: NOW })
    expect(found?.to).toBe(WEDNESDAY)
    expect(closes(found?.bars ?? [])).toEqual(
      closes([...windowsOf(TUESDAY), ...windowsOf(WEDNESDAY)]).filter(
        (ts) => ts >= from
      )
    )
    // Never more than what was asked for.
    const part = await saved?.({ series, from, to: MONDAY + 8 * HOUR })
    expect(part?.to).toBe(MONDAY + 8 * HOUR)
    expect(part?.bars).toHaveLength(9)
    expect(asked).toEqual([])
  })

  it("count a day on which nothing traded as saved", async () => {
    const store = blobLike()
    await leaveDays(
      store,
      [windowsOf(TUESDAY), windowsOf(THURSDAY)],
      [{ from: TUESDAY, to: WEDNESDAY, missingEvents: 96 }]
    )
    const { saved } = withSavedBars(
      () => store,
      fakePast().load,
      () => NOW
    )
    const found = await saved?.({
      series,
      from: MONDAY + MINUTE,
      to: THURSDAY,
    })
    expect(found?.to).toBe(THURSDAY)
    expect(found?.bars).toHaveLength(2 * 96)
  })

  it("are nothing for the nightly side before they have the odds of the nightly numbers", async () => {
    const store = blobLike()
    await leaveDays(store, [windowsOf(TUESDAY, 0.6), windowsOf(WEDNESDAY)])
    const { saved } = withSavedBars(
      () => store,
      fakePast().load,
      () => NOW
    )
    const all = { series, from: MONDAY + MINUTE, to: NOW }
    const nightly = { ...all, numbers: "nightly" } as const
    expect((await saved?.(nightly))?.to).toBe(TUESDAY)
    expect((await saved?.(all))?.to).toBe(WEDNESDAY)
    const second = { ...nightly, from: TUESDAY + MINUTE }
    expect(await saved?.(second)).toBeNull()
  })

  it("are not even looked for while the first day is not over", async () => {
    const { saved } = withSavedBars(
      () => {
        throw new Error("The store was asked.")
      },
      fakePast().load,
      () => NOW
    )
    expect(
      await saved?.({ series, from: THURSDAY + MINUTE, to: NOW })
    ).toBeNull()
  })
})

describe("parts of a day", () => {
  const day = { series, from: TUESDAY + MINUTE, to: WEDNESDAY }

  it("are kept one by one, so that the next run goes on after the last one, whichever job it is", async () => {
    const store = blobLike()
    const { load, asked } = fakePast()
    let left = 2
    const cutOff: BarsLoader = (request) => {
      if (left-- === 0) throw new Error("The request was stopped.")
      return load(request)
    }
    const first = withSavedBars(
      () => store,
      cutOff,
      () => NOW
    )
    await expect(first(day)).rejects.toThrow("stopped")
    expect(await partsIn(store)).toHaveLength(2)

    const second = withSavedBars(
      () => store,
      load,
      () => NOW
    )
    let turns = 0
    const bars = await second(day, undefined, undefined, async () => {
      turns += 1
      await Promise.resolve()
    })
    expect(bars).toEqual(windowsOf(WEDNESDAY))
    // Six hours each, and each of them from Kalshi once.
    expect(asked.map(({ from, to }) => [from, to])).toEqual(
      [0, 6, 12, 18].map((hour) => [
        TUESDAY + hour * HOUR + MINUTE,
        TUESDAY + (hour + 6) * HOUR,
      ])
    )
    // Others may come in between before what is read from Kalshi, and only before that.
    expect(turns).toBe(2)
  })

  it("remember which events had no result", async () => {
    const store = blobLike()
    const late = TUESDAY + HOUR
    const { load, asked } = fakePast({ missing: [late] })
    const waits: BarsLoader = (request, signal, onWaiting) => {
      if (request.from <= late && late <= request.to) onWaiting?.(late)
      return load(request, signal)
    }
    const read = withSavedBars(
      () => store,
      waits,
      () => NOW
    )
    for (const _ of ["from Kalshi", "from the parts"]) {
      const waiting: number[] = []
      await read(day, undefined, (ts) => waiting.push(ts))
      expect(waiting).toEqual([late])
    }
    expect(asked).toHaveLength(4)
    // Somebody who asks for the hours after it does not wait for it.
    const waiting: number[] = []
    const after = { ...day, from: late + MINUTE }
    await read(after, undefined, (ts) => waiting.push(ts))
    expect(waiting).toEqual([])
  })

  it("are not kept with an event that has no result before their day is due", async () => {
    const store = blobLike()
    const late = TUESDAY + 5 * HOUR
    let now = TUESDAY + 13 * HOUR
    const load: BarsLoader = (request, signal, onWaiting) => {
      const hasResult = now >= TUESDAY + 14 * HOUR
      if (!hasResult && request.from <= late && late <= request.to)
        onWaiting?.(late)
      return fakePast({ missing: hasResult ? [] : [late] }).load(request)
    }
    const read = withSavedBars(
      () => store,
      load,
      () => now
    )
    // Learning reads the hours that are over. Both parts are, and one lacks a result.
    const hours = { ...day, to: TUESDAY + 10 * HOUR }
    expect(await read(hours)).toHaveLength(39)
    expect(await partsIn(store)).toEqual([])
    now = TUESDAY + 15 * HOUR
    await read({ ...day, to: TUESDAY + 12 * HOUR })
    expect(await partsIn(store)).toHaveLength(2)
    // The history job reads the day once it is due, and finds every market.
    now = WEDNESDAY + 3 * HOUR
    const waiting: number[] = []
    const bars = await read(day, undefined, (ts) => waiting.push(ts))
    expect(bars).toEqual(windowsOf(WEDNESDAY))
    expect(waiting).toEqual([])
  })

  it("are read once more for the nightly odds when they are from before the night was there", async () => {
    const store = blobLike()
    const early = fakePast()
    const usual = withSavedBars(
      () => store,
      early.load,
      () => NOW
    )
    await usual(day)
    const { load, asked } = fakePast({ nightly: 0.6 })
    const read = withSavedBars(
      () => store,
      load,
      () => NOW
    )
    // The usual side has all it needs.
    expect(await read(day)).toEqual(windowsOf(WEDNESDAY))
    expect(asked).toEqual([])
    const nightly = { ...day, numbers: "nightly" } as const
    for (const _ of ["from Kalshi", "from the parts"])
      expect(await read(nightly)).toEqual(windowsOf(WEDNESDAY, 0.6))
    expect(asked).toHaveLength(4)
  })

  it("are not made of the last hours, whose results are still coming in", async () => {
    const store = blobLike()
    const { load, asked } = fakePast()
    const read = withSavedBars(
      () => store,
      load,
      () => NOW
    )
    const from = THURSDAY + MINUTE
    const bars = await read({ series, from, to: NOW })
    expect(bars).toHaveLength(48)
    expect(asked).toEqual([
      { series, from, to: THURSDAY + 6 * HOUR },
      { series, from: THURSDAY + 6 * HOUR + MINUTE, to: NOW },
    ])
    expect(await partsIn(store)).toHaveLength(1)
  })

  it("are read again when nothing came back or the document is damaged", async () => {
    const store = blobLike()
    const read = withSavedBars(
      () => store,
      () => Promise.resolve([]),
      () => NOW
    )
    expect(await read(day)).toEqual([])
    expect(await partsIn(store)).toEqual([])

    const { load, asked } = fakePast()
    const again = withSavedBars(
      () => store,
      load,
      () => NOW
    )
    await again(day)
    const [name = ""] = await partsIn(store)
    await store.write(name, JSON.stringify({ bars: "AAAA", waiting: [] }))
    asked.length = 0
    expect(await again(day)).toEqual(windowsOf(WEDNESDAY))
    expect(asked).toHaveLength(1)
  })

  it("go once their day is saved, and those of later days stay", async () => {
    const store = blobLike()
    const read = withSavedBars(
      () => store,
      fakePast().load,
      () => NOW
    )
    await read({ series, from: MONDAY + MINUTE, to: WEDNESDAY })
    expect(await partsIn(store)).toHaveLength(8)
    await forgetParts(store, datasetOf(series), TUESDAY)
    expect(await partsIn(store)).toEqual(
      [6, 12, 18, 24].map(
        (hour) => `jobs/parts/eth-15m/${TUESDAY + hour * HOUR}.json`
      )
    )
  })
})
