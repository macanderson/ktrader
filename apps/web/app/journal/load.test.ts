import { choiceOf, EVERY_CONTRACT } from "@ktrader/kalshi/contract-choice"
import {
  type Db,
  type DocumentStore,
  memoryStore,
  notePayouts,
} from "@ktrader/db"
import { packedDays } from "@ktrader/db/schema"
import { beforeAll, describe, expect, it } from "vitest"

import { sampleSources } from "../../e2e/journal-lab-samples"

import { journalPath, journalRequest, type Show } from "./address"
import {
  DATABASE_PROBLEM,
  emptyList,
  type JournalRead,
  OLD_DAYS_PROBLEM,
  readJournal,
  STORAGE_PROBLEM,
} from "./load"
import { openSources, quarterOf, samplesAllowed, type Sources } from "./sources"

const MINUTE = 60_000
/** The owner opened the sealed weeks on this day. */
const OPENING = Date.UTC(2026, 11, 28)
const WINDOWS_SEALED_FROM = Date.UTC(2026, 11, 6)

const NEWEST = journalRequest({})

/** Made-up records, written by the real writers: in the sealed weeks, and after they were opened. */
let stored: Sources
let opened: Sources
beforeAll(async () => {
  stored = await sampleSources("sealed")
  opened = await sampleSources("opened")
}, 120_000)

const entriesOf = (read: JournalRead) => read.data?.entries ?? []

const isSealed = ({
  prediction: { ticker, closeTs },
}: ReturnType<typeof entriesOf>[number]): boolean =>
  ticker.startsWith("KXBTC15M-") && closeTs > WINDOWS_SEALED_FROM

const counted = (read: JournalRead): number =>
  (read.data?.bins ?? []).reduce((all, { n }) => all + n, 0)

describe("the journal and the sealed weeks", () => {
  it("opens them on 28 December 2026, and not a millisecond before", async () => {
    // The same stored records, read with two clocks.
    const before = await readJournal({ ...opened, now: OPENING - 1 }, NEWEST)
    const after = await readJournal({ ...opened, now: OPENING }, NEWEST)

    expect(before.held).toEqual({
      until: OPENING,
      from: { KXBTC15M: WINDOWS_SEALED_FROM },
    })
    // The windows of 5 December, the hourly contracts of the 5th and the 16th,
    // and three levels in each of the last eight hours.
    expect(before.data?.score?.n).toBe(49 + 39 + 39 + 8 * 3)
    expect(counted(before)).toBe(49 + 39 + 39 + 8 * 3)
    // The picks are those of the windows only, and all of one day.
    expect(before.data?.picks?.all).toMatchObject({
      contracts: 49,
      days: 1,
      hasEnough: false,
      buying: { priced: 49, margin: null },
    })
    expect(before.data?.picks?.all.buying.bought).toBeGreaterThan(0)
    expect(before.data?.picks?.all.buying.bought).toBeLessThan(49)
    const held = entriesOf(before).filter(isSealed)
    expect(held.length).toBeGreaterThan(75)
    for (const entry of entriesOf(before)) {
      expect(entry.held).toBe(isSealed(entry))
      if (isSealed(entry)) expect(entry.outcome).toBeNull()
    }
    // What is not sealed keeps its result.
    expect(
      entriesOf(before).filter((entry) => !isSealed(entry) && entry.outcome)
        .length
    ).toBeGreaterThan(10)

    expect(after.held).toBeNull()
    expect(after.data?.score?.n).toBeGreaterThan(49 + 39 + 39 + 8 * 3)
    expect(counted(after)).toBe(after.data?.score?.n)
    expect(after.data?.picks?.all.contracts).toBeGreaterThan(49)
    expect(after.data?.tiers).toHaveLength(4)
    expect(entriesOf(after).some((entry) => entry.held)).toBe(false)
    expect(
      entriesOf(after).filter((entry) => isSealed(entry) && entry.outcome)
        .length
    ).toBeGreaterThan(75)
  })

  it("counts what is not sealed while they last", async () => {
    const read = await readJournal(stored, NEWEST)
    expect(read.held?.until).toBe(OPENING)
    // On 5 December 49 windows and 39 hourly contracts finished. On the 16th
    // as many again, and of those the windows were sealed already. On the 20th
    // three hourly contracts finished in each of the last eight hours.
    expect(read.data?.score?.n).toBe(49 + 39 + 39 + 24)
    expect(counted(read)).toBe(49 + 39 + 39 + 24)
    expect(read.data?.tiers).toHaveLength(4)
    const withResult = entriesOf(read).filter(({ outcome }) => outcome)
    expect(withResult.length).toBeGreaterThan(0)
    expect(withResult.some(isSealed)).toBe(false)
    expect(entriesOf(read).filter(isSealed).length).toBeGreaterThan(80)
  })
})

describe("the list of predictions", () => {
  it("puts the minutes that are not in the database yet on top, once", async () => {
    const read = await readJournal(stored, NEWEST)
    const times = entriesOf(read).map(({ prediction }) => prediction.ts)
    expect(read.from).toBe("database")
    // It is 17:07 and the last copy was at 16:45. What closes at 17:00 was predicted at 16:55.
    expect(times[0]).toBe(stored.now - 12 * MINUTE)
    expect(times[4]).toBeLessThan(stored.now - 22 * MINUTE)
    expect(read.ts).toBe(stored.now - 2 * MINUTE)
    expect(times).toEqual([...times].sort((a, b) => b - a))
    const ids = entriesOf(read).map(({ prediction }) => prediction.id)
    expect(new Set(ids).size).toBe(ids.length)
    // One for each contract: the prediction with five minutes left.
    for (const { prediction } of entriesOf(read))
      expect(prediction.closeTs - prediction.ts).toBe(5 * MINUTE)
  })

  it("shows only the calls, or every minute, when asked", async () => {
    const scored = entriesOf(await readJournal(stored, NEWEST))
    const calls = entriesOf(
      await readJournal(stored, journalRequest({ show: "calls" }))
    )
    const all = await readJournal(stored, journalRequest({ show: "all" }))
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.length).toBeLessThan(scored.length)
    for (const { prediction } of calls)
      expect(prediction.verdict.kind).toBe("trade")
    expect(entriesOf(all)).toHaveLength(200)
    expect(all.older).not.toBeNull()

    const older = await readJournal(
      stored,
      journalRequest({ show: "all", before: all.older ?? undefined })
    )
    const last = entriesOf(all).at(-1)?.prediction
    const first = entriesOf(older)[0]?.prediction
    expect(first?.id).not.toBe(last?.id)
    expect(first?.ts).toBeLessThanOrEqual(last?.ts ?? 0)
    // The scores are about the same days whichever page is shown.
    expect(older.data?.score).toEqual(all.data?.score)
  })

  it("is about the chosen contracts alone, and the parts add up to the whole", async () => {
    const whole = await readJournal(opened, NEWEST)
    expect(whole.series.toSorted()).toEqual(["KXBTC15M", "KXBTCD"])
    const parts = await Promise.all(
      [
        ["KXBTC15M", "updown-15"],
        ["KXBTCD", "above-60"],
      ].map(async ([series, kind]) => {
        const read = await readJournal(opened, journalRequest({ kind }))
        const entries = entriesOf(read)
        expect(entries.length).toBeGreaterThan(0)
        for (const { prediction } of entries)
          expect(prediction.ticker.split("-")[0]).toBe(series)
        // The other one can still be chosen.
        expect(read.series.toSorted()).toEqual(whole.series.toSorted())
        return read
      })
    )
    const count = (read: JournalRead) => read.data?.score?.n ?? 0
    expect(count(whole)).toBeGreaterThan(0)
    expect(parts.map(count).reduce((sum, n) => sum + n)).toBe(count(whole))
    expect(parts.map(counted).reduce((sum, n) => sum + n)).toBe(counted(whole))
  })

  it("stays a page, with its choice, when no chosen contract has a prediction", async () => {
    const read = await readJournal(opened, journalRequest({ asset: "EURUSD" }))
    expect(entriesOf(read)).toEqual([])
    expect(read.data?.score).toBeNull()
    expect(read.series).toContain("KXBTC15M")
  })

  it("says at once what a contract paid that was settled between yes and no", async () => {
    const before = entriesOf(await readJournal(opened, NEWEST))
    const { prediction } = before.find(({ outcome }) => outcome === null) ?? {}
    if (!prediction) throw new Error("every contract has a result")
    const { ticker, closeTs } = prediction
    const store = memoryStore()
    await notePayouts(store, [
      {
        ticker,
        eventTicker: ticker,
        seriesTicker: "KXBTC15M",
        closeTs,
        payout: 4_000,
        settledTs: closeTs,
      },
    ])
    const { read } = opened.store
    const notes: typeof opened.store = {
      ...opened.store,
      read: (name) =>
        name === "journal-payouts.json" ? store.read(name) : read(name),
    }
    const after = await readJournal({ ...opened, store: notes }, NEWEST)
    const paid = entriesOf(after).filter(({ payout }) => payout !== undefined)
    expect(new Set(paid.map((entry) => entry.prediction.ticker))).toEqual(
      new Set([ticker])
    )
    expect(paid[0]).toMatchObject({ outcome: null, payout: 4_000 })
    expect(after.data?.score).toEqual(
      (await readJournal(opened, NEWEST)).data?.score
    )
  })

  it("reads an address it does not know as the first page", () => {
    expect(journalRequest({ show: "everything", before: "" })).toEqual(NEWEST)
    expect(journalRequest({ show: ["calls", "all"] })).toEqual(NEWEST)
    expect(journalRequest({ show: "all", before: "abc" })).toEqual({
      show: "all",
      before: "abc",
      choice: EVERY_CONTRACT,
    })
  })

  it("writes the address the way it reads it", () => {
    expect(journalPath("scored")).toBe("/journal")
    expect(journalPath("calls")).toBe("/journal?show=calls")
    expect(journalPath("all", "a b")).toBe("/journal?show=all&before=a+b")
    const address = new URL(journalPath("all", "a b"), "http://localhost")
    expect(journalRequest(Object.fromEntries(address.searchParams))).toEqual({
      show: "all",
      before: "a b",
      choice: EVERY_CONTRACT,
    })
    const hourly = choiceOf({ kind: "above-60" })
    const narrowed = journalPath("calls", null, hourly)
    expect(narrowed).toBe("/journal?show=calls&kind=above-60")
    expect(journalRequest({ show: "calls", kind: "above-60" })).toEqual({
      show: "calls",
      before: null,
      choice: hourly,
    })
  })
})

describe("a journal that cannot be read", () => {
  it("says there is nothing yet when no storage is connected", async () => {
    const read = await readJournal(
      {
        ...stored,
        store: memoryStore(),
        openDb: () => Promise.resolve(null),
      },
      NEWEST
    )
    expect(read).toEqual({
      data: null,
      series: [],
      held: expect.anything() as unknown,
      problems: [],
      older: null,
      ts: null,
      from: "recent",
      storage: "memory",
    })
  })

  it("shows the last hour from file storage when there is no database", async () => {
    const read = await readJournal(
      { ...stored, openDb: () => Promise.resolve(null) },
      NEWEST
    )
    expect(read.from).toBe("recent")
    expect(read.problems).toEqual([])
    expect(read.data?.score).toBeNull()
    expect(read.data?.tiers).toEqual([])
    const entries = entriesOf(read)
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.prediction.ts).toBeGreaterThan(stored.now - 60 * MINUTE)
      // The last hour is in the sealed weeks: its windows come without a result.
      expect(entry.held).toBe(isSealed(entry))
      if (entry.held) expect(entry.outcome).toBeNull()
    }
    expect(entries.some(({ held }) => held)).toBe(true)
    // The hourly contracts that closed at noon are not sealed.
    expect(entries.filter(({ outcome }) => outcome)).toHaveLength(3)
  })

  it("names each store that does not answer and still shows the rest", async () => {
    const down = (): Promise<Db> => Promise.reject(new Error("secret://host"))
    const withoutDatabase = await readJournal(
      { ...stored, openDb: down },
      NEWEST
    )
    expect(withoutDatabase.problems).toEqual([DATABASE_PROBLEM])
    expect(entriesOf(withoutDatabase).length).toBeGreaterThan(0)
    // Not null, which would say that no pick has a result yet.
    expect(withoutDatabase.data?.picks).toBeUndefined()

    const nothing = await readJournal(await sampleSources("failed"), NEWEST)
    expect(nothing.data).toBeNull()
    expect(nothing.problems).toEqual([DATABASE_PROBLEM, STORAGE_PROBLEM])
    expect(JSON.stringify(nothing)).not.toContain("stand-in does not answer")
  })
})

describe("a journal while file storage is down", () => {
  let store: DocumentStore
  beforeAll(async () => {
    store = (await sampleSources("failed")).store
  })

  it("lacks the newest minutes and nothing that the database has", async () => {
    for (const show of ["scored", "calls", "all"]) {
      const request = journalRequest({ show })
      const healthy = await readJournal(opened, request)
      const read = await readJournal({ ...opened, store }, request)
      expect(read.problems).toEqual(show === "all" ? [] : [STORAGE_PROBLEM])
      expect(read.from).toBe("database")
      expect(read.data?.score).not.toBeNull()
      expect({ ...read.data, entries: [] }).toEqual({
        ...healthy.data,
        entries: [],
      })
      const listed = entriesOf(read)
      expect(listed.length).toBeGreaterThan(show === "calls" ? 10 : 199)
      expect(entriesOf(healthy).slice(-listed.length)).toEqual(listed)
      expect(read.older).toBe(healthy.older)
    }
  })

  it("lacks a list of old days that are packed, and blames file storage and not the database", async () => {
    const day = Date.UTC(2026, 11, 5)
    const request = journalRequest({
      show: "all",
      // The place in the list where that day ends.
      before: Buffer.from(`${day + 1_440 * MINUTE}:A`).toString("base64url"),
    })
    const healthy = await readJournal(opened, request)
    expect(entriesOf(healthy).length).toBeGreaterThan(0)

    const db = (await opened.openDb())!
    await db.insert(packedDays).values({ day })
    try {
      const read = await readJournal({ ...opened, store }, request)
      expect(read.problems).toEqual([OLD_DAYS_PROBLEM])
      expect(read.data).toEqual({ ...healthy.data, entries: [] })
      expect(read.data?.score).not.toBeNull()
      expect(read.older).toBeNull()
      // The newest page does not reach that far.
      expect(
        (
          await readJournal(
            { ...opened, store },
            journalRequest({ show: "all" })
          )
        ).problems
      ).toEqual([])
    } finally {
      await db.delete(packedDays)
    }
  })
})

describe("where the pages read from", () => {
  it("reads stand-ins only on a server that was started for it, never on Vercel", async () => {
    expect(samplesAllowed({})).toBe(false)
    expect(samplesAllowed({ KTRADER_SAMPLE_RECORDS: "true" })).toBe(false)
    expect(samplesAllowed({ KTRADER_SAMPLE_RECORDS: "1" })).toBe(true)
    expect(samplesAllowed({ KTRADER_SAMPLE_RECORDS: "1", VERCEL: "1" })).toBe(
      false
    )
    // This process was not: asking by name is refused.
    await expect(
      openSources("sealed", { userId: "owner", role: "owner" })
    ).rejects.toThrow(/stand-in/)
    await expect(sampleSources("anything")).rejects.toThrow(/no stand-in/)
  })

  it("names what it keeps by the quarter of an hour", () => {
    expect(quarterOf(OPENING - 1)).toBe(OPENING - 15 * MINUTE)
    expect(quarterOf(OPENING)).toBe(OPENING)
    expect(quarterOf(OPENING + 14 * MINUTE + 59_999)).toBe(OPENING)
  })
})

describe("what an empty list says", () => {
  const says = (
    show: Show,
    read: Partial<Pick<JournalRead, "problems" | "older">> = {},
    before: string | null = null
  ) => emptyList({ show, before }, { problems: [], older: null, ...read })

  it("does not call the record empty when it could not be read", () => {
    for (const show of ["calls", "all"] as const)
      for (const older of [null, "cursor"])
        expect(says(show, { problems: [DATABASE_PROBLEM], older })).toBe(
          "The journal could not be read just now."
        )
    expect(says("calls")).toMatch(/has not said buy yet/)
    expect(says("all")).toMatch(/^No prediction/)
  })

  it("never says that nothing was written while there is an older page", () => {
    for (const show of ["scored", "calls", "all"] as const)
      for (const before of [null, "cursor"])
        expect(says(show, { older: "cursor" }, before)).toBe(
          "There is no prediction of this kind on these days. There may be older ones: choose Older."
        )
  })

  it("says after the last older page that there are no more", () => {
    expect(says("calls", {}, "cursor")).toBe(
      "There are no older predictions of this kind."
    )
  })
})
