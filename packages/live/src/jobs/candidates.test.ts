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
import type { MarketBars, Rule } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import { candidateBar } from "@ktrader/core/watch/candidate"
import type { SeriesDay } from "@ktrader/core/watch/candidate-day"
import {
  JUDGE_FORM,
  startJudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import { loadDataset } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { CANDIDATES_ACCEPTED, readCandidateTests } from "../candidate-tests"
import type { CandidateGapReason } from "../candidate-tests"
import { rememberNights } from "../nights"
import {
  coinOf,
  FULL_TRUST,
  HALF_TRUST,
  leaveTrust,
  momentOf,
  NO_TRUST,
  ONE,
  OTHER,
  sayNightlyThrough,
  WINDOW,
  windowsOf,
} from "../testing/candidate-days"
import { windowAt } from "../testing/fake-past"
import { placeAt, saveDays } from "../testing/gap-days"
import {
  ALWAYS,
  ALWAYS_NO,
  BY_NIGHTLY,
  BY_NIGHTLY_TRUST,
  BY_TRUST,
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

describe("runCandidates: a part that is not at hand", () => {
  const WAITING =
    "The next day of the candidates is not all there yet. The next run looks again."
  const NIGHTLY_GAP = {
    series: SERIES,
    who: "nightly",
    why: "no_nightly_odds",
  } as const
  const waitsWith = (
    day: number,
    why: CandidateGapReason = "no_nightly_odds",
    series = SERIES
  ) => ({ place: placeAt(day), series, why })
  const waiting = (days: number, waitsFor: ReturnType<typeof waitsWith>) => ({
    ...tookDays(days),
    state: "waiting",
    waitsFor,
  })

  /** `count` days of two windows each. Their markets have no odds of the nightly numbers on the days `without`. */
  const daysWithout = (
    count: number,
    without: readonly number[]
  ): MarketBars[][] =>
    Array.from({ length: count }, (_, day) =>
      windowsOf(day, 2, {}, without.includes(day) ? undefined : 0.6)
    )

  /** The days as the judge takes them when the rules that go by the nightly numbers are left out on `without`. */
  const taken = (days: readonly MarketBars[][], without: readonly number[]) =>
    days.map((markets, day) => [
      seriesDay(
        SERIES,
        markets,
        without.includes(day) ? { leftOut: ["nightly"] } : {}
      ),
    ])

  /** A store with these days, nightly numbers for the coin, a candidate that goes by them and one that reads none of our odds. */
  async function prepared(days: MarketBars[][]) {
    const store = blobLike()
    await saveDays(store, ONE.id, days)
    await rememberNights(store, { nights: { [coinOf(ONE)]: momentOf(-3) } })
    const entries = [
      await writeDown(store, momentOf(0), wish(BY_NIGHTLY)),
      await writeDown(store, momentOf(0), wish(ALWAYS)),
    ]
    return { store, entries }
  }

  it("waits for it without a word for half a day, and writes nothing while it waits", async () => {
    const { store: plain } = await prepared(daysWithout(3, [1]))

    const first = await judge(plain, momentOf(2, 5 * MINUTE))

    expect(first.did).toEqual(waiting(1, waitsWith(1)))
    expect(first.left).toBe(WAITING)
    expect(first).not.toHaveProperty("failed")
    expect((await readCandidateTests(plain)).record?.through).toBe(momentOf(1))

    const { store, changed } = listening(plain)
    const again = await judge(store, momentOf(2, 12 * HOUR) - 1)

    expect(again.did).toEqual(waiting(0, waitsWith(1)))
    expect(again).not.toHaveProperty("failed")
    expect(changed).toEqual([])
  })

  it("says so as a failed run from half a day on, with the moment from which it goes on without", async () => {
    const { store } = await prepared(daysWithout(3, [1]))
    const sentence = `The judge of the candidates waits with 2026-12-21 for ${SERIES}: its markets have no odds of the nightly numbers. From 2026-12-29, 00:00 UTC on it takes the day without the rules that read it.`

    const report = await judge(store, momentOf(2, 12 * HOUR))

    expect(report.did).toEqual({
      ...waiting(1, waitsWith(1)),
      problem: sentence,
    })
    expect(report.failed).toBe(sentence)
    expect(report.left).toBe(WAITING)

    // To the last moment of the week.
    const last = await judge(store, momentOf(9) - 1)

    expect(last.did).toEqual({ ...waiting(0, waitsWith(1)), problem: sentence })
    expect(last.failed).toBe(sentence)
  })

  it("takes the day without the rules that read the part after a week, and writes the gap down", async () => {
    const days = daysWithout(9, [1])
    const { store, entries } = await prepared(days)

    const report = await judge(store, momentOf(9))

    expect(report.did).toEqual({ ...tookDays(9), leftOut: 1 })
    expect(report).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(1) },
    ])
    expect(record?.judged).toEqual(judgedByHand(entries, taken(days, [1])))
    // The rule that goes by the nightly numbers took no round on that one day.
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([16, 18])
  })

  it("keeps the days that follow in the same gap, and waits half a day for each of them without failing", async () => {
    const missing = [1, 2, 3, 4, 5, 6, 7, 8]
    const days = daysWithout(9, missing)
    const { store, entries } = await prepared(days)

    const first = await judge(store, momentOf(9))

    // The first of them after its week, and those after it at once. The last one ended
    // a moment ago, so it waits its half day like every day in a gap.
    expect(first.did).toEqual({ ...waiting(8, waitsWith(8)), leftOut: 7 })
    expect(first).not.toHaveProperty("failed")
    expect((await readCandidateTests(store)).record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(7) },
    ])

    const second = await judge(store, momentOf(9, 12 * HOUR))

    expect(second.did).toEqual({ ...tookDays(1), leftOut: 1 })
    expect((await readCandidateTests(store)).record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(8) },
    ])

    const more = [...days, windowsOf(9, 2)]
    await saveDays(store, ONE.id, more)
    for (const now of [momentOf(10, 5 * MINUTE), momentOf(10, 12 * HOUR) - 1]) {
      const early = await judge(store, now)
      expect(early.did).toEqual(waiting(0, waitsWith(9)))
      expect(early).not.toHaveProperty("failed")
    }
    const after = await judge(store, momentOf(10, 12 * HOUR))

    expect(after.did).toEqual({ ...tookDays(1), leftOut: 1 })
    expect(after).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(9) },
    ])
    expect(record?.judged).toEqual(
      judgedByHand(entries, taken(more, [...missing, 9]))
    )
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([2, 20])
  })

  it("does not wait for a part that cannot come", async () => {
    const days = daysWithout(1, [0])
    const store = blobLike()
    await saveDays(store, ONE.id, days)
    // The coin has no nightly numbers, so its markets never get those odds.
    const entries = [
      await writeDown(store, momentOf(0), wish(BY_NIGHTLY)),
      await writeDown(store, momentOf(0), wish(ALWAYS)),
    ]

    const report = await judge(store, momentOf(1, 5 * MINUTE))

    expect(report.did).toEqual({ ...tookDays(1), leftOut: 1 })
    expect(report).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(0), last: placeAt(0) },
    ])
    expect(record?.judged).toEqual(judgedByHand(entries, taken(days, [0])))
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([0, 2])

    // The coin has them, and the history job has been through the day with them.
    const { store: other } = await prepared(daysWithout(1, [0]))
    await sayNightlyThrough(other, ONE.id, 1)

    expect((await judge(other, momentOf(1, 5 * MINUTE))).did).toEqual({
      ...tookDays(1),
      leftOut: 1,
    })
  })

  it("leaves no gap when the part comes in time", async () => {
    const { store, entries } = await prepared(daysWithout(2, [1]))
    expect((await judge(store, momentOf(2, 5 * MINUTE))).did).toEqual(
      waiting(1, waitsWith(1))
    )
    // The history job gives the markets of the day their nightly odds.
    const whole = daysWithout(2, [])
    await saveDays(store, ONE.id, whole)

    const report = await judge(store, momentOf(2, 35 * MINUTE))

    expect(report.did).toEqual(tookDays(1))
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([])
    expect(record?.judged).toEqual(judgedByHand(entries, taken(whole, [])))
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([4, 4])
  })

  describe("when the saved days of one series do not come", () => {
    const days = Array.from({ length: 9 }, (_, day) => windowsOf(day, 2))
    const OTHER_GAP = {
      series: OTHER.series,
      who: "every",
      why: "no_days",
    } as const

    /** Two candidates, one for each series. The history job has saved one day of the other series and is stuck after it. */
    async function stuck() {
      const store = blobLike()
      await saveDays(store, ONE.id, days)
      await saveDays(store, OTHER.id, days, { through: 1 })
      const entries = [
        await writeDown(store, momentOf(0), wish(ALWAYS)),
        await writeDown(
          store,
          momentOf(0),
          wish(ALWAYS, { series: [OTHER.series] })
        ),
      ]
      return { store, entries }
    }

    it("holds every candidate up, also those of the series that are there", async () => {
      const { store } = await stuck()

      const report = await judge(store, momentOf(2, 5 * MINUTE))

      expect(report.did).toEqual(
        waiting(1, waitsWith(1, "no_days", OTHER.series))
      )
      // The days are taken for all candidates together: `judgeMoment`.
      const { record } = await readCandidateTests(store)
      expect(record?.through).toBe(momentOf(1))
      expect(record?.judged.map(({ test }) => test.seen)).toEqual([2, 2])
    })

    it("goes on without that series after a week, and leaves those days as they were taken when it comes", async () => {
      const { store, entries } = await stuck()

      // Half a day after the last of the nine days: none of them waits any longer.
      const report = await judge(store, momentOf(9, 12 * HOUR))

      expect(report.did).toEqual({ ...tookDays(9), leftOut: 8 })
      const without = days.map((markets, day) => [
        seriesDay(SERIES, markets),
        day === 0
          ? seriesDay(OTHER.series, markets)
          : seriesDay(OTHER.series, [], { leftOut: ["every"] }),
      ])
      const afterNine = (await readCandidateTests(store)).record
      expect(afterNine?.gaps).toEqual([
        { ...OTHER_GAP, first: placeAt(1), last: placeAt(8) },
      ])
      expect(afterNine?.judged).toEqual(judgedByHand(entries, without))
      expect(afterNine?.judged.map(({ test }) => test.seen)).toEqual([18, 2])

      // The history job catches up: every day of the other series is there now.
      const more = [...days, windowsOf(9, 2)]
      await saveDays(store, ONE.id, more)
      await saveDays(store, OTHER.id, more)
      const later = await judge(store, momentOf(10, 5 * MINUTE))

      expect(later.did).toEqual(tookDays(1))
      const { record } = await readCandidateTests(store)
      // The gap has ended, and none of its days is judged a second time.
      expect(record?.gaps).toEqual(afterNine?.gaps)
      expect(record?.judged.map(({ test }) => test.seen)).toEqual([20, 4])
      expect(record?.judged).toEqual(
        judgedByHand(entries, [
          ...without,
          [
            seriesDay(SERIES, more[9] ?? []),
            seriesDay(OTHER.series, more[9] ?? []),
          ],
        ])
      )
    })

    it("names the first series that is not there, in the order of their names", async () => {
      const store = blobLike()
      await saveDays(store, ONE.id, days, { through: 1 })
      await saveDays(store, OTHER.id, days, { through: 1 })
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [OTHER.series, SERIES] })
      )

      const { did } = await judge(store, momentOf(2, 5 * MINUTE))

      const [first] = [SERIES, OTHER.series].sort()
      expect(did.waitsFor).toEqual(waitsWith(1, "no_days", first))
    })
  })
})

describe("runCandidates: the trust in our odds and the nightly odds", () => {
  /** Our odds of the fixed numbers say 60%, while up costs 50 cents. */
  const sure = (): Partial<MarketBars> => ({
    odds: new Uint16Array(15).fill(6_000),
  })
  const lastClose = (day: number, count = 8): number =>
    momentOf(day, count * WINDOW)
  const since = (trust: typeof FULL_TRUST) => [{ ts: momentOf(-1), trust }]

  it("hands a rule the trust that held when each market opened", async () => {
    const store = blobLike()
    const markets = windowsOf(0, 8, sure())
    await saveDays(store, ONE.id, [markets])
    // No say until the fifth window of the day opens, and all of it from then on.
    const turn = momentOf(0, 4 * WINDOW)
    await leaveTrust(store, SERIES, lastClose(0), [
      ...since(NO_TRUST),
      { ts: turn, trust: FULL_TRUST },
    ])
    const entry = await writeDown(store, momentOf(0), wish(BY_TRUST))

    expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
      tookDays(1)
    )

    const { record } = await readCandidateTests(store)
    const withTrust = (trustIn: SeriesDay["trustIn"]) =>
      judgedByHand([entry], [[seriesDay(SERIES, markets, { trustIn })]])
    expect(record?.judged).toEqual(
      withTrust((_, openTs) => (openTs >= turn ? FULL_TRUST : NO_TRUST))
    )
    // Neither night alone gives these tests.
    expect(record?.judged).not.toEqual(withTrust(() => FULL_TRUST))
    expect(record?.judged).not.toEqual(withTrust(() => NO_TRUST))
  })

  it("gives a rule that goes by the nightly numbers the trust in those odds", async () => {
    const store = blobLike()
    const markets = windowsOf(0, 8, {}, 0.6)
    await saveDays(store, ONE.id, [markets])
    await rememberNights(store, { nights: { [coinOf(ONE)]: momentOf(-3) } })
    await leaveTrust(store, SERIES, lastClose(0), since(NO_TRUST))
    await leaveTrust(store, SERIES, lastClose(0), since(FULL_TRUST), "nightly")
    const entry = await writeDown(store, momentOf(0), wish(BY_NIGHTLY_TRUST))

    expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
      tookDays(1)
    )

    const { record } = await readCandidateTests(store)
    const withTrust = (trustIn: SeriesDay["trustIn"]) =>
      judgedByHand([entry], [[seriesDay(SERIES, markets, { trustIn })]])
    expect(record?.judged).toEqual(
      withTrust((numbers) => (numbers === "nightly" ? FULL_TRUST : NO_TRUST))
    )
    expect(record?.judged).not.toEqual(withTrust(() => NO_TRUST))
  })

  it("waits for a trust that has not counted the day yet", async () => {
    const store = blobLike()
    const markets = windowsOf(0, 8, sure())
    await saveDays(store, ONE.id, [markets])
    await leaveTrust(store, SERIES, lastClose(0) - 1, since(FULL_TRUST))
    const entry = await writeDown(store, momentOf(0), wish(BY_TRUST))

    const first = await judge(store, momentOf(1, 5 * MINUTE))

    expect(first.did).toEqual({
      ...tookDays(0),
      state: "waiting",
      waitsFor: { place: placeAt(0), series: SERIES, why: "no_trust" },
    })
    expect(await stored(store, TESTS_DOCUMENT)).toBeNull()

    // The learner has counted the last market of the day.
    await leaveTrust(store, SERIES, lastClose(0), since(FULL_TRUST))
    const second = await judge(store, momentOf(1, 35 * MINUTE))

    expect(second.did).toEqual(tookDays(1))
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([])
    expect(record?.judged).toEqual(
      judgedByHand(
        [entry],
        [[seriesDay(SERIES, markets, { trustIn: () => FULL_TRUST })]]
      )
    )
  })

  it("reads of the trust only what a rule of the day reads", async () => {
    const trustReadFor = async (rule: Rule): Promise<string[]> => {
      const plain = blobLike()
      await saveDays(plain, ONE.id, [windowsOf(0, 8, sure(), 0.6)])
      await rememberNights(plain, { nights: { [coinOf(ONE)]: momentOf(-3) } })
      await leaveTrust(plain, SERIES, lastClose(0), since(FULL_TRUST))
      await leaveTrust(
        plain,
        SERIES,
        lastClose(0),
        since(HALF_TRUST),
        "nightly"
      )
      await writeDown(plain, momentOf(0), wish(rule))
      const { store, asked } = listening(plain)
      expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
        tookDays(1)
      )
      return [...new Set(asked.filter((name) => name.startsWith("trust/")))]
    }

    expect(await trustReadFor(ALWAYS)).toEqual([])
    expect(await trustReadFor(BY_NIGHTLY)).toEqual([])
    expect(await trustReadFor(BY_TRUST)).toEqual([`trust/${SERIES}.json`])
    expect(await trustReadFor(BY_NIGHTLY_TRUST)).toEqual([
      `trust/nightly/${SERIES}.json`,
    ])
  })

  it("leaves out the rules that read what is missing, and no others", async () => {
    const store = blobLike()
    // The markets have the odds of both numbers. Only the trust in the nightly odds is
    // missing, and it cannot come: nobody learns it for a coin without nights.
    const markets = windowsOf(0, 8, sure(), 0.6)
    await saveDays(store, ONE.id, [markets])
    await leaveTrust(store, SERIES, lastClose(0), since(FULL_TRUST))
    const entries = [
      await writeDown(store, momentOf(0), wish(BY_TRUST)),
      await writeDown(store, momentOf(0), wish(BY_NIGHTLY_TRUST)),
      await writeDown(store, momentOf(0), wish(BY_NIGHTLY)),
      await writeDown(store, momentOf(0), wish(ALWAYS)),
    ]

    const report = await judge(store, momentOf(1, 5 * MINUTE))

    expect(report.did).toEqual({ ...tookDays(1), leftOut: 1 })
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      {
        series: SERIES,
        who: "nightly_trust",
        why: "no_trust",
        first: placeAt(0),
        last: placeAt(0),
      },
    ])
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([8, 0, 8, 8])
    expect(record?.judged).toEqual(
      judgedByHand(entries, [
        [
          seriesDay(SERIES, markets, {
            leftOut: ["nightly_trust"],
            trustIn: () => FULL_TRUST,
          }),
        ],
      ])
    )
  })

  it("asks of a series only what a rule of that series reads", async () => {
    const days = { one: windowsOf(0, 8, {}, 0.6), other: windowsOf(0, 8) }
    const prepared = async (nightlyOn: string) => {
      const store = blobLike()
      await saveDays(store, ONE.id, [days.one])
      // The markets of the other series have no odds of the nightly numbers.
      await saveDays(store, OTHER.id, [days.other])
      await writeDown(
        store,
        momentOf(0),
        wish(BY_NIGHTLY, { series: [nightlyOn] })
      )
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [OTHER.series] })
      )
      return store
    }

    const fine = await prepared(SERIES)
    expect((await judge(fine, momentOf(1, 5 * MINUTE))).did).toEqual(
      tookDays(1)
    )
    expect((await readCandidateTests(fine)).record?.gaps).toEqual([])

    const lacking = await prepared(OTHER.series)
    expect((await judge(lacking, momentOf(1, 5 * MINUTE))).did).toEqual({
      ...tookDays(1),
      leftOut: 1,
    })
    expect((await readCandidateTests(lacking)).record?.gaps).toEqual([
      {
        series: OTHER.series,
        who: "nightly",
        why: "no_nightly_odds",
        first: placeAt(0),
        last: placeAt(0),
      },
    ])
  })
})
