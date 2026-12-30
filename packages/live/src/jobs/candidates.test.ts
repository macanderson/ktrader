/**
 * The tests of `runCandidates`, in these parts:
 *
 * 1. which day it takes, and when: from the entry on, one day after the other
 * 2. what a candidate's test comes to: its rounds, a place that is earned, a test that ends
 * 3. a part that is not at hand: waiting, saying so, and the day without it
 * 4. the trust and the nightly odds: asked only for the rules that read them
 * 5. something lost or broken: the list, the stored tests, a rule, the store
 * 6. its time, and other runs
 * 7. after `runHistory`
 *
 * The made-up days are in `../testing/candidate-days.ts`, what the parts share in
 * `./testing/candidates.ts`. What is read of one series on one day has its own tests:
 * `./candidate-series-day.test.ts`.
 */
import type { MarketBars } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import { candidateBar } from "@ktrader/core/watch/candidate"
import {
  JUDGE_FORM,
  startJudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import { loadDataset } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { CANDIDATES_ACCEPTED, readCandidateTests } from "../candidate-tests"
import {
  momentOf,
  ONE,
  OTHER,
  WINDOW,
  windowsOf,
} from "../testing/candidate-days"
import { saveDays } from "../testing/gap-days"
import { windowAt } from "../testing/fake-past"
import {
  ALWAYS,
  ALWAYS_NO,
  HOUR,
  judge,
  judgedByHand,
  LIST_DOCUMENT,
  listening,
  MINUTE,
  seriesDay,
  shardsAmong,
  stored,
  TESTS_DOCUMENT,
  tookDays,
  wish,
  writeDown,
} from "./testing/candidates"
import { blobLike } from "./testing/market"

const SERIES = ONE.series

/** The days as the judge takes them when one series has markets: one `SeriesDay` a day. */
const ofOne = (days: readonly (readonly MarketBars[])[], series = SERIES) =>
  days.map((markets) => [seriesDay(series, markets)])

describe("runCandidates: which day it takes", () => {
  it("takes every finished day from the entry on, and stands at the midnight after the last", async () => {
    const store = blobLike()
    const days = [windowsOf(0), windowsOf(1), windowsOf(2)]
    await saveDays(store, ONE.id, days)
    const entry = await writeDown(store, momentOf(0), wish(ALWAYS))

    const report = await judge(store, momentOf(3, 5 * MINUTE))

    expect(report.did).toEqual(tookDays(3))
    expect(report).toMatchObject({ job: "candidates", missing: [], left: null })
    expect(report).not.toHaveProperty("failed")
    const { record, problem } = await readCandidateTests(store)
    expect(problem).toBeNull()
    expect(record).toEqual({
      form: JUDGE_FORM,
      accepted: CANDIDATES_ACCEPTED,
      through: momentOf(3),
      judged: judgedByHand([entry], ofOne(days)),
      gaps: [],
    })
    // One round for each window: every one opens when the one before it closes.
    expect(record?.judged).toMatchObject([
      {
        place: 1,
        entry: entry.hash,
        from: momentOf(0),
        last: momentOf(2, 8 * WINDOW),
        test: { seen: 24, refused: 0 },
        stopped: null,
        earned: null,
      },
    ])
  })

  it("takes no day before it has ended", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), windowsOf(1)])
    await writeDown(store, momentOf(0), wish(ALWAYS))

    expect((await judge(store, momentOf(1) - 1)).did).toEqual(tookDays(0))
    expect(await stored(store, TESTS_DOCUMENT)).toBeNull()

    expect((await judge(store, momentOf(1))).did).toEqual(tookDays(1))
    expect((await judge(store, momentOf(2) - 1)).did).toEqual(tookDays(0))
    expect((await readCandidateTests(store)).record?.through).toBe(momentOf(1))

    expect((await judge(store, momentOf(2))).did).toEqual(tookDays(1))
    expect((await readCandidateTests(store)).record?.through).toBe(momentOf(2))
  })

  it("counts only the markets that open at the entry or later", async () => {
    // The windows of the day open at 00:00, 00:15 and so on, up to 01:45.
    const seenFrom = async (ts: number): Promise<number | undefined> => {
      const store = blobLike()
      await saveDays(store, ONE.id, [windowsOf(0)])
      const entry = await writeDown(store, ts, wish(ALWAYS))
      await judge(store, momentOf(1, 5 * MINUTE))
      const { record } = await readCandidateTests(store)
      expect(record?.judged).toEqual(
        judgedByHand([entry], ofOne([windowsOf(0)]))
      )
      return record?.judged[0]?.test.seen
    }

    expect(await seenFrom(momentOf(0))).toBe(8)
    expect(await seenFrom(momentOf(0, 30 * MINUTE))).toBe(6)
    expect(await seenFrom(momentOf(0, 30 * MINUTE + 1))).toBe(5)
    // After the last window of the day has opened.
    expect(await seenFrom(momentOf(0, 105 * MINUTE + 1))).toBe(0)
  })

  it("begins with the day of the first entry, and reads no day before it", async () => {
    const plain = blobLike()
    const days = [windowsOf(0), windowsOf(1), windowsOf(2), windowsOf(3)]
    await saveDays(plain, ONE.id, days)
    const entry = await writeDown(plain, momentOf(2, HOUR), wish(ALWAYS))
    const { store, asked } = listening(plain)

    const { did } = await judge(store, momentOf(4, 5 * MINUTE))

    expect(did).toEqual(tookDays(2))
    const shards = (await loadDataset(plain, ONE.id))?.shards ?? []
    const read = (at: number): string =>
      `datasets/shards/${ONE.id}/${shards[at]?.name ?? ""}`
    // The first day of a run is read twice: once to see that there is a day to take.
    expect(shardsAmong(asked)).toEqual([read(2), read(2), read(3)])
    const { record } = await readCandidateTests(plain)
    expect(record?.through).toBe(momentOf(4))
    expect(record?.judged).toEqual(judgedByHand([entry], ofOne(days.slice(2))))
    // Four windows of the day of the entry open at 01:00 or later, and all eight of the next.
    expect(record?.judged[0]?.test.seen).toBe(12)
  })

  it("lets an entry that it meets later count from its entry on, and never from before where the judge stands", async () => {
    const store = blobLike()
    const days = [windowsOf(0), windowsOf(1), windowsOf(2)]
    await saveDays(store, ONE.id, days)
    const first = await writeDown(store, momentOf(0), wish(ALWAYS))
    expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
      tookDays(1)
    )
    const afterOne = (await readCandidateTests(store)).record?.judged ?? []
    // Written down with a clock that is half a day behind: the judge has taken that day.
    const late = await writeDown(store, momentOf(0, 12 * HOUR), wish(ALWAYS_NO))
    const inTime = await writeDown(
      store,
      momentOf(1, HOUR),
      wish(ruleWith({ filters: { price: { min: 20, max: 80 } } }))
    )

    expect((await judge(store, momentOf(3, 5 * MINUTE))).did).toEqual(
      tookDays(2)
    )

    const { record } = await readCandidateTests(store)
    expect(record?.judged.map(({ from }) => from)).toEqual([
      momentOf(0),
      momentOf(1),
      momentOf(1, HOUR),
    ])
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([24, 16, 12])
    expect(record?.judged).toEqual(
      judgedByHand([first, late, inTime], ofOne(days.slice(1)), [
        ...afterOne,
        startJudgedCandidate(late, momentOf(1)),
        startJudgedCandidate(inTime, momentOf(1)),
      ])
    )
  })

  it("writes the same tests in one run over all days as in a run for each day", async () => {
    const days = [0, 1, 2, 3].map((day) => windowsOf(day))
    const others = [0, 1, 2, 3].map((day) =>
      windowsOf(day, 6, { result: day % 2 === 0 ? "no" : "yes" })
    )
    const prepared = async () => {
      const store = blobLike()
      await saveDays(store, ONE.id, days)
      await saveDays(store, OTHER.id, others)
      await writeDown(store, momentOf(0), wish(ALWAYS))
      await writeDown(
        store,
        momentOf(0, HOUR),
        wish(ALWAYS, { series: [OTHER.series] })
      )
      await writeDown(
        store,
        momentOf(1, HOUR),
        wish(ALWAYS_NO, { series: [OTHER.series, SERIES] })
      )
      return store
    }
    const atOnce = await prepared()
    const byDay = await prepared()

    expect((await judge(atOnce, momentOf(4, 5 * MINUTE))).did).toEqual(
      tookDays(4)
    )
    for (const day of [1, 2, 3, 4])
      expect((await judge(byDay, momentOf(day, 5 * MINUTE))).did).toEqual(
        tookDays(1)
      )

    expect(await stored(byDay, TESTS_DOCUMENT)).toBe(
      await stored(atOnce, TESTS_DOCUMENT)
    )
    const { record } = await readCandidateTests(atOnce)
    // The second enters an hour into its first day, and two of the six windows open
    // after that. The third enters an hour into the second day: four closes are left
    // on that day, and it takes one round at each close of the two days after it.
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([32, 20, 20])
  })

  it("reads no saved day and writes nothing when no day is left", async () => {
    const plain = blobLike()
    await saveDays(plain, ONE.id, [windowsOf(0), windowsOf(1)])
    await writeDown(plain, momentOf(0), wish(ALWAYS))
    await judge(plain, momentOf(2, 5 * MINUTE))
    const before = await stored(plain, TESTS_DOCUMENT)
    const { store, asked, changed } = listening(plain)

    const report = await judge(store, momentOf(2, 35 * MINUTE))

    expect(report.did).toEqual(tookDays(0))
    expect(report.left).toBeNull()
    expect([...asked].sort()).toEqual([TESTS_DOCUMENT, LIST_DOCUMENT])
    expect(changed).toEqual([])
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(before)
  })

  it("judges nothing while the list is empty", async () => {
    const plain = blobLike()
    await saveDays(plain, ONE.id, [windowsOf(0), windowsOf(1)])
    const { store, asked, changed } = listening(plain)

    const report = await judge(store, momentOf(2, 5 * MINUTE))

    expect(report.did).toEqual(tookDays(0))
    expect(report).not.toHaveProperty("failed")
    expect([...asked].sort()).toEqual([TESTS_DOCUMENT, LIST_DOCUMENT])
    expect(changed).toEqual([])
  })
})

describe("runCandidates: what a candidate's test comes to", () => {
  it("gives each candidate the rounds of its own series", async () => {
    const store = blobLike()
    const ones = windowsOf(0)
    // Fewer windows, and up loses every one of them.
    const others = windowsOf(0, 4, { result: "no" })
    await saveDays(store, ONE.id, [ones])
    await saveDays(store, OTHER.id, [others])
    const entries = [
      await writeDown(store, momentOf(0), wish(ALWAYS)),
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [OTHER.series] })
      ),
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS_NO, { series: [SERIES, OTHER.series] })
      ),
    ]

    expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
      tookDays(1)
    )

    const { record } = await readCandidateTests(store)
    expect(record?.judged).toEqual(
      judgedByHand(entries, [
        [seriesDay(SERIES, ones), seriesDay(OTHER.series, others)],
      ])
    )
    // The third takes one round at each close, of one market or of two.
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([8, 4, 8])
    expect(record?.judged.map(({ last }) => last)).toEqual([
      momentOf(0, 8 * WINDOW),
      momentOf(0, 4 * WINDOW),
      momentOf(0, 8 * WINDOW),
    ])
    // Whoever buys up in the other series loses every round.
    const [, second] = record?.judged ?? []
    expect(Math.max(...(second?.test.parts ?? [1]))).toBeLessThan(1)
  })

  it("names a candidate that has earned its place, in the run that found it and in no later one", async () => {
    const store = blobLike()
    // Up wins every window: a contract bought at 50 cents makes about 48 a round.
    const days = [
      windowsOf(0, 40, { result: "yes" }),
      windowsOf(1, 4, { result: "yes" }),
    ]
    await saveDays(store, ONE.id, days, { through: 1 })
    const entry = await writeDown(store, momentOf(0), wish(ALWAYS))

    const first = await judge(store, momentOf(1, 5 * MINUTE))

    expect(first.did).toEqual({ ...tookDays(1), found: [1] })
    const [judged] = (await readCandidateTests(store)).record?.judged ?? []
    expect(judged).toEqual(judgedByHand([entry], ofOne([days[0] ?? []]))[0])
    const bar = candidateBar(1, 0, CANDIDATES_ACCEPTED)
    expect(judged?.earned).toMatchObject({ found: 0, bar })
    expect(judged?.earned?.wealth).toBeGreaterThanOrEqual(bar)
    // During the day, and not at its first rounds.
    expect(judged?.earned?.ts).toBeGreaterThan(momentOf(0, 10 * WINDOW))
    expect(judged?.earned?.ts).toBeLessThan(momentOf(0, 40 * WINDOW))

    await saveDays(store, ONE.id, days)
    const second = await judge(store, momentOf(2, 5 * MINUTE))

    expect(second.did).toEqual(tookDays(1))
    const [later] = (await readCandidateTests(store)).record?.judged ?? []
    expect(later?.earned).toEqual(judged?.earned)
    // The test goes on, to show what the rule makes since.
    expect(later?.test.seen).toBe(44)
  })

  it("names a candidate whose test a round ended, and goes on with the others", async () => {
    const store = blobLike()
    // Two markets of one series close at 00:45: more contracts than one order a round allows.
    const twin = { ...windowAt(momentOf(0, 3 * WINDOW)), ticker: "TWIN" }
    const days = [[...windowsOf(0), twin], windowsOf(1)]
    const others = [windowsOf(0), windowsOf(1)]
    await saveDays(store, ONE.id, days)
    await saveDays(store, OTHER.id, others)
    const entries = [
      await writeDown(store, momentOf(0), wish(ALWAYS)),
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [OTHER.series] })
      ),
    ]

    const first = await judge(store, momentOf(1, 5 * MINUTE))

    expect(first.did).toEqual({ ...tookDays(1), stopped: [1] })
    expect(first).not.toHaveProperty("failed")
    const afterOne = (await readCandidateTests(store)).record?.judged
    expect(afterOne).toMatchObject([
      {
        stopped: { ts: momentOf(0, 3 * WINDOW), why: "more_contracts" },
        last: momentOf(0, 3 * WINDOW),
        test: { seen: 2 },
      },
      { stopped: null, test: { seen: 8 } },
    ])

    const second = await judge(store, momentOf(2, 5 * MINUTE))

    expect(second.did).toEqual(tookDays(1))
    const { record } = await readCandidateTests(store)
    expect(record?.judged).toEqual(
      judgedByHand(
        entries,
        [0, 1].map((day) => [
          seriesDay(SERIES, days[day] ?? []),
          seriesDay(OTHER.series, others[day] ?? []),
        ])
      )
    )
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([2, 16])
  })

  it("has no day to take once every test has ended, and takes up again with a new entry", async () => {
    const plain = blobLike()
    const twin = { ...windowAt(momentOf(0, 3 * WINDOW)), ticker: "TWIN" }
    const days = [[...windowsOf(0), twin], windowsOf(1), windowsOf(2)]
    await saveDays(plain, ONE.id, days)
    await writeDown(plain, momentOf(0), wish(ALWAYS))

    const first = await judge(plain, momentOf(2, 5 * MINUTE))

    // Not the second day: nobody is left who could take a round on it.
    expect(first.did).toEqual({ ...tookDays(1), stopped: [1] })
    expect((await readCandidateTests(plain)).record?.through).toBe(momentOf(1))
    const { store, asked, changed } = listening(plain)
    expect((await judge(store, momentOf(3, 5 * MINUTE))).did).toEqual(
      tookDays(0)
    )
    expect(shardsAmong(asked)).toEqual([])
    expect(changed).toEqual([])

    const next = await writeDown(plain, momentOf(2, HOUR), wish(ALWAYS_NO))
    asked.length = 0
    const later = await judge(store, momentOf(3, 5 * MINUTE))

    // The day of the new entry, and none of the days in between.
    expect(later.did).toEqual(tookDays(1))
    const shards = (await loadDataset(plain, ONE.id))?.shards ?? []
    expect([...new Set(shardsAmong(asked))]).toEqual([
      `datasets/shards/${ONE.id}/${shards[2]?.name ?? ""}`,
    ])
    const { record } = await readCandidateTests(plain)
    expect(record?.through).toBe(momentOf(3))
    expect(record?.judged[1]).toEqual(
      judgedByHand([next], ofOne([days[2] ?? []]))[0]
    )
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([2, 4])
  })
})
