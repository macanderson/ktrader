/**
 * The tests of `runCandidates`, in these parts:
 *
 * 1. which day it takes, and when: from the entry on, one day after the other
 * 2. what a candidate's test comes to: its rounds, a place that is earned, a test that ends
 * 3. a candidate that had its time: dropped without a place
 * 4. a part that is not at hand: waiting, saying so, and the day without it
 * 5. the trust and the nightly odds: asked only for the rules that read them
 * 6. the times around news: asked only for the rules that stay out then
 * 7. something lost or broken: the list, the stored tests, a rule, the store
 * 8. its time, and other runs
 * 9. after `runHistory`
 *
 * The made-up days are in `../testing/candidate-days.ts`, what the parts share in
 * `./testing/candidates.ts`. What is read of one series on one day has its own tests:
 * `./candidate-series-day.test.ts`.
 */
import type { CalendarEvent, MarketBars, Rule } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import { contentHash } from "@ktrader/core/strategy/canonical"
import { candidateBar } from "@ktrader/core/watch/candidate"
import type { SeriesDay } from "@ktrader/core/watch/candidate-day"
import {
  CANDIDATE_DAYS,
  JUDGE_FORM,
  startJudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { CandidateEntry } from "@ktrader/core/watch/candidate-list"
import { rehashed } from "@ktrader/core/watch/testing"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset, memoryStore } from "@ktrader/db"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "../bars"
import { readCandidateList } from "../candidate-store"
import type { CandidateGapReason } from "../candidate-gaps"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  readCandidateTests,
  startCandidateTests,
} from "../candidate-tests"
import { keepNewsDays } from "../news-days"
import {
  FULL_TRUST,
  HALF_TRUST,
  leaveTrust,
  momentOf,
  NO_NIGHTS,
  NO_TRUST,
  ONE,
  OTHER,
  sayNightlyThrough,
  WINDOW,
  windowsOf,
} from "../testing/candidate-days"
import { windowAt } from "../testing/fake-past"
import { placeAt, saveDays } from "../testing/gap-days"
import { CANDIDATES_LEASE, readCandidatesDue } from "./candidates"
import { readHistoryState, runHistory } from "./history"
import { takeLease } from "./lease"
import {
  ALWAYS,
  ALWAYS_NO,
  BY_NIGHTLY,
  BY_NIGHTLY_TRUST,
  BY_TRUST,
  endsTheFirst,
  HOUR,
  judge,
  judgedByHand,
  LEASE_DOCUMENT,
  LIST_DOCUMENT,
  listening,
  MINUTE,
  SECOND,
  seriesDay,
  shardsAmong,
  SKIPS_NEWS,
  stored,
  TESTS_DOCUMENT,
  tookDays,
  wish,
  writeDown,
} from "./testing/candidates"
import { blobLike } from "./testing/market"
import { clockAt } from "./testing/scores"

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

  it("reads nothing of a series before a candidate that names it has entered", async () => {
    const plain = blobLike()
    const days = [windowsOf(0), windowsOf(1), windowsOf(2)]
    await saveDays(plain, ONE.id, days)
    await saveDays(plain, OTHER.id, days)
    await writeDown(plain, momentOf(0), wish(ALWAYS))
    await writeDown(
      plain,
      momentOf(2, HOUR),
      wish(ALWAYS, { series: [OTHER.series] })
    )
    const { store, asked } = listening(plain)

    expect((await judge(store, momentOf(3, 5 * MINUTE))).did).toEqual(
      tookDays(3)
    )

    const shards = (await loadDataset(plain, OTHER.id))?.shards ?? []
    expect(
      shardsAmong(asked).filter((name) => name.includes(`/${OTHER.id}/`))
    ).toEqual([`datasets/shards/${OTHER.id}/${shards[2]?.name ?? ""}`])
    const { record } = await readCandidateTests(plain)
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([24, 4])
  })

  it("leaves a candidate out of the day that ends at the moment of its entry", async () => {
    const plain = blobLike()
    const days = [windowsOf(0), windowsOf(1), windowsOf(2)]
    await saveDays(plain, ONE.id, days)
    await saveDays(plain, OTHER.id, days)
    await writeDown(plain, momentOf(0), wish(ALWAYS))
    // Written down at the midnight that ends the second day: no market of that day opened at its entry or later.
    await writeDown(
      plain,
      momentOf(2),
      wish(ALWAYS, { series: [OTHER.series] })
    )
    const { store, asked } = listening(plain)

    expect((await judge(store, momentOf(3, 5 * MINUTE))).did).toEqual(
      tookDays(3)
    )

    // So nothing of its series is read for that day, and nothing of it could hold that day up.
    const shards = (await loadDataset(plain, OTHER.id))?.shards ?? []
    expect(
      shardsAmong(asked).filter((name) => name.includes(`/${OTHER.id}/`))
    ).toEqual([`datasets/shards/${OTHER.id}/${shards[2]?.name ?? ""}`])
    const { record } = await readCandidateTests(plain)
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([24, 8])
  })

  describe("with Bitcoin's 15-minute series, which counts from 18 January 2027 on", () => {
    const BITCOIN = BITCOIN_15M.series
    const DATASET = BITCOIN_15M.dataset
    /** The made-up day that begins with 18 January 2027. */
    const FIRST = 29
    const days = [27, 28, 29, 30].map((day) => windowsOf(day))
    const saved = async (): Promise<DocumentStore> => {
      const store = blobLike()
      for (const id of [ONE.id, DATASET])
        await saveDays(store, id, days, { from: 27 })
      return store
    }

    it("judges a candidate that names it from that day on, and reads nothing of it before", async () => {
      expect(momentOf(FIRST)).toBe(Date.UTC(2027, 0, 18))
      const plain = await saved()
      await writeDown(plain, momentOf(27), wish(ALWAYS))
      await writeDown(
        plain,
        momentOf(27, 1),
        wish(ALWAYS, { series: [BITCOIN] })
      )
      // A round is one market of each series, so the later day holds for both of them.
      await writeDown(
        plain,
        momentOf(27, 2),
        wish(ALWAYS_NO, { series: [ONE.series, BITCOIN] })
      )
      const { store, asked } = listening(plain)
      const ofBitcoin = () => asked.filter((name) => name.includes(DATASET))

      expect((await judge(store, momentOf(FIRST, 5 * MINUTE))).did).toEqual(
        tookDays(2)
      )
      expect(ofBitcoin()).toEqual([])
      const before = (await readCandidateTests(plain)).record
      expect(before?.judged.map(({ from }) => from)).toEqual([
        momentOf(27),
        momentOf(FIRST),
        momentOf(FIRST),
      ])
      expect(before?.judged.map(({ test }) => test.seen)).toEqual([16, 0, 0])

      expect((await judge(store, momentOf(31, 5 * MINUTE))).did).toEqual(
        tookDays(2)
      )
      const shards = (await loadDataset(plain, DATASET))?.shards ?? []
      const read = (at: number): string =>
        `datasets/shards/${DATASET}/${shards[at]?.name ?? ""}`
      // The first day of a run is read twice: once to see that there is a day to take.
      expect(shardsAmong(ofBitcoin())).toEqual([read(2), read(2), read(3)])
      const { record } = await readCandidateTests(plain)
      expect(record?.judged.map(({ test }) => test.seen)).toEqual([32, 16, 16])
      expect(record?.gaps).toEqual([])
    })

    it("has no day to take before that day has ended when no other candidate counts", async () => {
      const plain = await saved()
      await writeDown(plain, momentOf(27), wish(ALWAYS, { series: [BITCOIN] }))
      const { store, asked, changed } = listening(plain)

      expect((await judge(store, momentOf(FIRST + 1) - 1)).did).toEqual(
        tookDays(0)
      )
      expect(asked.sort()).toEqual([LIST_DOCUMENT, TESTS_DOCUMENT].sort())
      expect(changed).toEqual([])

      expect((await judge(store, momentOf(FIRST + 1))).did).toEqual(tookDays(1))
      const { record } = await readCandidateTests(plain)
      expect(record?.through).toBe(momentOf(FIRST + 1))
      expect(record?.judged.map(({ test }) => test.seen)).toEqual([8])
    })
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
    const days = [windowsOf(0), windowsOf(1)]
    await saveDays(store, ONE.id, days)
    await saveDays(store, OTHER.id, days)
    const entries = [
      await writeDown(store, momentOf(0), wish(ALWAYS)),
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [OTHER.series] })
      ),
    ]

    const first = await judge(store, momentOf(1, 5 * MINUTE), {
      judged: endsTheFirst,
    })

    expect(first.did).toEqual({ ...tookDays(1), stopped: [1] })
    expect(first).not.toHaveProperty("failed")
    const afterOne = (await readCandidateTests(store)).record?.judged
    expect(afterOne).toMatchObject([
      {
        stopped: { ts: momentOf(0, 8 * WINDOW), why: "below_least" },
        test: { seen: 8 },
      },
      { stopped: null, test: { seen: 8 } },
    ])

    const second = await judge(store, momentOf(2, 5 * MINUTE))

    // Told once, and the ended test stays as it was.
    expect(second.did).toEqual(tookDays(1))
    const { record } = await readCandidateTests(store)
    const goesOn = judgedByHand(
      entries,
      days.map((day) => [seriesDay(SERIES, day), seriesDay(OTHER.series, day)])
    )
    expect(record?.judged).toEqual([afterOne?.[0], goesOn[1]])
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([8, 16])
  })

  it("counts a rule that is entered twice as one idea in the bar of the others, also when the test of the first has ended", async () => {
    const store = blobLike()
    const won = (day: number) => windowsOf(day, 40, { result: "yes" })
    await saveDays(store, ONE.id, [won(0), won(1)])
    await saveDays(store, OTHER.id, [won(0), won(1)])
    await writeDown(store, momentOf(0), wish(ALWAYS))
    const first = await judge(store, momentOf(1), { judged: endsTheFirst })
    expect(first.did).toEqual({ ...tookDays(1), found: [1], stopped: [1] })
    // The same rule with another highest price, and the same rule on another series.
    const copyOfIt: Rule = {
      ...ALWAYS,
      filters: { ...ALWAYS.filters, price: { min: 1, max: 98 } },
    }
    await writeDown(store, momentOf(1), wish(copyOfIt))
    await writeDown(
      store,
      momentOf(1),
      wish(ALWAYS, { series: [OTHER.series] })
    )

    const second = await judge(store, momentOf(2, 5 * MINUTE))

    expect(second.did).toEqual({ ...tookDays(1), found: [2, 3] })
    const [, copy, other] =
      (await readCandidateTests(store)).record?.judged ?? []
    expect(copy?.earned).toMatchObject({
      found: 0,
      isNew: false,
      bar: candidateBar(2, 0, CANDIDATES_ACCEPTED),
    })
    expect(other?.earned).toMatchObject({
      found: 1,
      isNew: true,
      bar: candidateBar(3, 1, CANDIDATES_ACCEPTED),
    })
  })

  it("has no day to take once every test has ended, and takes up again with a new entry", async () => {
    const plain = blobLike()
    const days = [windowsOf(0), windowsOf(1), windowsOf(2)]
    await saveDays(plain, ONE.id, days)
    await writeDown(plain, momentOf(0), wish(ALWAYS))

    const first = await judge(plain, momentOf(2, 5 * MINUTE), {
      judged: endsTheFirst,
    })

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
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([8, 4])
  })
})

describe("runCandidates: a candidate that had its time", () => {
  /** A candidate whose markets count from day 1 on is dropped at the midnight that ends this one. */
  const LAST = CANDIDATE_DAYS

  it("is dropped with the last day that it had, and the others go on", async () => {
    const store = blobLike()
    const days = [LAST, LAST + 1, LAST + 2].map((day) => windowsOf(day))
    await saveDays(store, ONE.id, days, { from: LAST })
    const before = [
      await writeDown(store, momentOf(1), wish(ALWAYS)),
      await writeDown(store, momentOf(1), wish(ALWAYS_NO)),
      // One millisecond later: it has one more day.
      await writeDown(
        store,
        momentOf(1, 1),
        wish(ruleWith({ filters: { price: { min: 20, max: 80 } } }))
      ),
    ].map((entry) => startJudgedCandidate(entry, null))
    const earned = {
      ...{ ts: momentOf(LAST), found: 0, isNew: true },
      ...{ wealth: 99, bar: 50 },
    }
    await candidateTestsDocument.save(store, {
      ...startCandidateTests(),
      through: momentOf(LAST),
      judged: before.map((one) =>
        one.place === 2 ? { ...one, last: momentOf(LAST), earned } : one
      ),
    })

    const { did } = await judge(store, momentOf(LAST + 3, 5 * MINUTE))

    expect(did).toEqual({ ...tookDays(3), stopped: [1, 3] })
    const { record, problem } = await readCandidateTests(store)
    expect(problem).toBeNull()
    expect(
      record?.judged.map(({ stopped, test }) => [stopped, test.seen])
    ).toEqual([
      [{ ts: momentOf(LAST + 1), why: "time_over" }, 8],
      [null, 24],
      [{ ts: momentOf(LAST + 2), why: "time_over" }, 16],
    ])
  })

  it("ends the alarm about a part that never came when nobody is left who reads it", async () => {
    const store = blobLike()
    // The last saved day of the series. The eight days after it never come.
    const SAVED = LAST - 8
    await saveDays(store, ONE.id, [windowsOf(SAVED)], { from: SAVED })
    const entry = await writeDown(store, momentOf(1), wish(ALWAYS))
    await candidateTestsDocument.save(store, {
      ...startCandidateTests(),
      through: momentOf(SAVED),
      judged: [startJudgedCandidate(entry, null)],
    })
    const gap = {
      ...{ series: SERIES, who: "every", why: "no_days", waited: true },
      first: placeAt(SAVED + 1),
    }
    await judge(store, momentOf(SAVED + 2, 5 * MINUTE))

    // A week later the days are taken without the series, all but the last one.
    await judge(store, momentOf(LAST + 1, 5 * MINUTE))

    expect(
      await readCandidatesDue(store, momentOf(LAST + 1, 5 * MINUTE))
    ).toEqual({
      due: placeAt(LAST),
      ongoing: [{ ...gap, last: placeAt(LAST - 1) }],
    })

    const { did } = await judge(store, momentOf(LAST + 1, 12 * HOUR))

    expect(did).toEqual({ ...tookDays(1), stopped: [1], leftOut: 1 })
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([{ ...gap, last: placeAt(LAST) }])
    for (const day of [LAST + 10, LAST + 400])
      expect(await readCandidatesDue(store, momentOf(day))).toEqual({
        due: null,
        ongoing: [],
      })

    // Nor does a new candidate bring it back: it was not judged on those days.
    await writeDown(store, momentOf(LAST + 400), wish(ALWAYS_NO))
    expect(await readCandidatesDue(store, momentOf(LAST + 401))).toEqual({
      due: placeAt(LAST + 400),
      ongoing: [],
    })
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
  ) => ({ day: placeAt(day), series, why })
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

  /** When the runs of these tests first ask for a day: five minutes after its end. */
  const SOON = 5 * MINUTE

  /** A store with these days, a candidate that goes by the nightly numbers and one that reads none of our odds. */
  async function prepared(days: MarketBars[][]) {
    const store = blobLike()
    await saveDays(store, ONE.id, days)
    const entries = [
      await writeDown(store, momentOf(0), wish(BY_NIGHTLY)),
      await writeDown(store, momentOf(0), wish(ALWAYS)),
    ]
    return { store, entries }
  }

  it("waits for it without a word for half a day, and writes down once since when", async () => {
    const { store: plain } = await prepared(daysWithout(3, [1]))

    const first = await judge(plain, momentOf(2, SOON))

    expect(first.did).toEqual(waiting(1, waitsWith(1)))
    expect(first.left).toBe(WAITING)
    expect(first).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(plain)
    expect(record?.through).toBe(momentOf(1))
    expect(record?.waits).toEqual({ day: placeAt(1), since: momentOf(2, SOON) })

    const { store, changed } = listening(plain)
    const again = await judge(store, momentOf(2, SOON + 12 * HOUR) - 1)

    expect(again.did).toEqual(waiting(0, waitsWith(1)))
    expect(again).not.toHaveProperty("failed")
    expect(changed).toEqual([])
  })

  it("says so as a failed run from half a day on, with the moment from which it goes on without", async () => {
    const { store } = await prepared(daysWithout(3, [1]))
    const sentence = `The judge of the candidates waits with 2026-12-21 for ${SERIES}: its markets have no odds of the nightly numbers. From 2026-12-29, 00:05 UTC on it takes the day without the rules that read it.`
    await judge(store, momentOf(2, SOON))

    const report = await judge(store, momentOf(2, SOON + 12 * HOUR))

    expect(report.did).toEqual({
      ...waiting(0, waitsWith(1)),
      problem: sentence,
    })
    expect(report.failed).toBe(sentence)
    expect(report.left).toBe(WAITING)

    // To the last moment of the week.
    const last = await judge(store, momentOf(9, SOON) - 1)

    expect(last.did).toEqual({ ...waiting(0, waitsWith(1)), problem: sentence })
    expect(last.failed).toBe(sentence)
  })

  it("takes the day without the rules that read the part after a week, and writes the gap down", async () => {
    const days = daysWithout(9, [1])
    const { store, entries } = await prepared(days)
    await judge(store, momentOf(2, SOON))

    const report = await judge(store, momentOf(9, SOON))

    expect(report.did).toEqual({ ...tookDays(8), leftOut: 1 })
    expect(report).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(1), waited: true },
    ])
    // Nothing is waited for any more, and the document says nothing of a wait.
    expect(record).not.toHaveProperty("waits")
    expect(record?.judged).toEqual(judgedByHand(entries, taken(days, [1])))
    // The rule that goes by the nightly numbers took no round on that one day.
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([16, 18])
  })

  it("counts the week from its first run that asked, however long ago the day ended", async () => {
    // Every job was down for a month. The judge is the first that runs again.
    const back = momentOf(40)
    const days = daysWithout(9, [1, 2])
    const { store, entries } = await prepared(days)

    const first = await judge(store, back)

    expect(first.did).toEqual(waiting(1, waitsWith(1)))
    expect(first).not.toHaveProperty("failed")
    expect((await readCandidateTests(store)).record).toMatchObject({
      through: momentOf(1),
      gaps: [],
      waits: { day: placeAt(1), since: back },
    })

    // The history job gives the days their nightly odds, one an hour.
    await saveDays(store, ONE.id, daysWithout(9, [2]))
    const second = await judge(store, back + HOUR)

    expect(second.did).toEqual(waiting(1, waitsWith(2)))
    // The next day begins a wait of its own.
    expect((await readCandidateTests(store)).record?.waits).toEqual({
      day: placeAt(2),
      since: back + HOUR,
    })
    const whole = daysWithout(9, [])
    await saveDays(store, ONE.id, whole)
    // The history job itself has come no further than these nine days.
    expect((await judge(store, back + 2 * HOUR)).did).toEqual(
      waiting(7, waitsWith(9, "no_days"))
    )

    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([])
    expect(record?.judged).toEqual(judgedByHand(entries, taken(whole, [])))
  })

  it("begins a wait of its own beside one that was written down for another day", async () => {
    const { store } = await prepared(daysWithout(9, [1]))
    await judge(store, momentOf(1, SOON))
    const { record: before } = await readCandidateTests(store)
    // As a version of the code leaves it that came to a later day next.
    await store.write(
      TESTS_DOCUMENT,
      JSON.stringify({
        ...before,
        waits: { day: placeAt(5), since: momentOf(6) },
      })
    )

    const report = await judge(store, momentOf(20))

    expect(report.did).toEqual(waiting(0, waitsWith(1)))
    expect((await readCandidateTests(store)).record?.waits).toEqual({
      day: placeAt(1),
      since: momentOf(20),
    })
  })

  it("keeps the days that follow in the same gap, and waits half a day for each of them without failing", async () => {
    const missing = [1, 2, 3, 4, 5, 6, 7, 8]
    const days = daysWithout(9, missing)
    const { store, entries } = await prepared(days)
    await judge(store, momentOf(2, SOON))

    const first = await judge(store, momentOf(9, SOON))

    // The first of them after its week, and those after it at once. The last one ended
    // a moment ago, so it waits its half day like every day in a gap.
    expect(first.did).toEqual({ ...waiting(7, waitsWith(8)), leftOut: 7 })
    expect(first).not.toHaveProperty("failed")
    expect((await readCandidateTests(store)).record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(7), waited: true },
    ])

    const second = await judge(store, momentOf(9, 12 * HOUR))

    expect(second.did).toEqual({ ...tookDays(1), leftOut: 1 })
    expect((await readCandidateTests(store)).record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(8), waited: true },
    ])

    const more = [...days, windowsOf(9, 2)]
    await saveDays(store, ONE.id, more)
    for (const now of [momentOf(10, SOON), momentOf(10, 12 * HOUR) - 1]) {
      const early = await judge(store, now)
      expect(early.did).toEqual(waiting(0, waitsWith(9)))
      expect(early).not.toHaveProperty("failed")
    }
    const after = await judge(store, momentOf(10, 12 * HOUR))

    expect(after.did).toEqual({ ...tookDays(1), leftOut: 1 })
    expect(after).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(1), last: placeAt(9), waited: true },
    ])
    expect(record?.judged).toEqual(
      judgedByHand(entries, taken(more, [...missing, 9]))
    )
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([2, 20])
  })

  it("leaves a wait to the run that took the day while it looked", async () => {
    const days = daysWithout(3, [])
    const { store: plain } = await prepared(daysWithout(3, [1]))
    await judge(plain, momentOf(1, SOON))
    let isDone = false
    let left: string | null = null
    // The odds arrive and another run takes both days, after this one has seen that they
    // are missing and before it writes down since when it waits.
    const late: DocumentStore = {
      ...plain,
      async compareAndSwap(name, body, expected) {
        if (name === TESTS_DOCUMENT && !isDone) {
          isDone = true
          await saveDays(plain, ONE.id, days)
          expect((await judge(plain, momentOf(3, SOON))).did.days).toBe(2)
          left = await stored(plain, TESTS_DOCUMENT)
        }
        return plain.compareAndSwap(name, body, expected)
      },
    }

    const report = await judge(late, momentOf(2, SOON))

    expect(isDone).toBe(true)
    expect(report.did).toEqual(waiting(0, waitsWith(1)))
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(left)
  })

  it("does not wait for a part that cannot come", async () => {
    const days = daysWithout(1, [0])
    // The history job has been through the day with the nightly numbers of the coin: what
    // the markets have now is what they keep.
    const { store, entries } = await prepared(days)
    await sayNightlyThrough(store, ONE.id, 1)

    const report = await judge(store, momentOf(1, SOON))

    expect(report.did).toEqual({ ...tookDays(1), leftOut: 1 })
    expect(report).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(store)
    // The day did not wait, and the gap does not say that it did.
    expect(record?.gaps).toEqual([
      { ...NIGHTLY_GAP, first: placeAt(0), last: placeAt(0) },
    ])
    expect(record?.judged).toEqual(judgedByHand(entries, taken(days, [0])))
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([0, 2])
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

  it("does not wait for the series of a candidate whose test has ended", async () => {
    const store = blobLike()
    const others = [windowsOf(0), windowsOf(1), windowsOf(2)]
    // The test of its candidate ends on this day, and the history job saves no further one.
    await saveDays(store, ONE.id, [windowsOf(0)])
    await saveDays(store, OTHER.id, others)
    await writeDown(store, momentOf(0), wish(ALWAYS))
    await writeDown(
      store,
      momentOf(0),
      wish(ALWAYS, { series: [OTHER.series] })
    )

    const report = await judge(store, momentOf(3, 5 * MINUTE), {
      judged: endsTheFirst,
    })

    expect(report.did).toEqual({ ...tookDays(3), stopped: [1] })
    expect(report).not.toHaveProperty("failed")
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([])
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([8, 24])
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
      await judge(store, momentOf(2, SOON))

      // Half a day after the last of the nine days: none of them waits any longer.
      const report = await judge(store, momentOf(9, 12 * HOUR))

      expect(report.did).toEqual({ ...tookDays(8), leftOut: 8 })
      const without = days.map((markets, day) => [
        seriesDay(SERIES, markets),
        day === 0
          ? seriesDay(OTHER.series, markets)
          : seriesDay(OTHER.series, [], { leftOut: ["every"] }),
      ])
      const afterNine = (await readCandidateTests(store)).record
      expect(afterNine?.gaps).toEqual([
        { ...OTHER_GAP, first: placeAt(1), last: placeAt(8), waited: true },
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

    it("says so by a failed run only once the history job must have been past the day", async () => {
      const { store } = await stuck()
      // For more than a day that job asks again for a day that came back without a
      // market, and then it writes it down as one without: `EMPTY_WAIT_MS`, and an hour
      // for its next run.
      const quiet = 28 * HOUR
      await judge(store, momentOf(2, SOON))

      const before = await judge(store, momentOf(2, SOON + quiet) - 1)
      expect(before.did).toEqual(
        waiting(0, waitsWith(1, "no_days", OTHER.series))
      )
      expect(before).not.toHaveProperty("failed")

      const after = await judge(store, momentOf(2, SOON + quiet))
      expect(after.failed).toBe(
        `The judge of the candidates waits with 2026-12-21 for ${OTHER.series}: its saved day did not come. From 2026-12-29, 00:05 UTC on it takes the day without the rules that read it.`
      )
    })

    it("says so after half a day of a saved day that is gone", async () => {
      const { store } = await stuck()
      expect((await judge(store, momentOf(1, SOON))).did).toEqual(tookDays(1))
      // The history job is past the next day, and its list was lost and begun anew.
      await saveDays(store, OTHER.id, [windowsOf(8, 2)], { from: 8 })
      await judge(store, momentOf(2, SOON))

      const quiet = await judge(store, momentOf(2, SOON + 12 * HOUR) - 1)
      expect(quiet.did).toEqual(
        waiting(0, waitsWith(1, "lost_days", OTHER.series))
      )
      expect(quiet).not.toHaveProperty("failed")
      expect(
        (await judge(store, momentOf(2, SOON + 12 * HOUR))).failed
      ).toMatch(
        `waits with 2026-12-21 for ${OTHER.series}: its saved day is gone or damaged.`
      )
    })

    it("waits with a damaged day as well, and no test ends on one", async () => {
      const store = blobLike()
      // Two markets close at 00:30: more contracts than one order a round allows.
      const twin = { ...windowAt(momentOf(1, 2 * WINDOW)), ticker: "TWIN" }
      await saveDays(store, ONE.id, [days[0] ?? [], [...(days[1] ?? []), twin]])
      const entry = await writeDown(store, momentOf(0), wish(ALWAYS))

      expect((await judge(store, momentOf(2, SOON))).did).toEqual(
        waiting(1, waitsWith(1, "lost_days"))
      )
      // The history job saved the day anew, and it is whole now.
      await saveDays(store, ONE.id, days.slice(0, 2))
      expect((await judge(store, momentOf(2, SOON + HOUR))).did).toEqual(
        tookDays(1)
      )
      const { record } = await readCandidateTests(store)
      expect(record?.gaps).toEqual([])
      expect(record?.judged).toEqual(
        judgedByHand([entry], ofOne(days.slice(0, 2)))
      )
    })

    it("names the part that the day waits for the longest, and fails for the one that is late", async () => {
      // The other series has been missing since the day before, so its wait is half a
      // day. The nightly odds of this one are missing for the first time.
      const { store } = await stuck()
      await saveDays(store, ONE.id, daysWithout(9, [2]))
      await writeDown(store, momentOf(1), wish(BY_NIGHTLY))
      await judge(store, momentOf(2, SOON))

      const first = await judge(store, momentOf(9, SOON))

      expect(first.did).toEqual({ ...waiting(1, waitsWith(2)), leftOut: 1 })
      expect(first).not.toHaveProperty("failed")
      // Half a day later the odds are late too. The day waits a week for them from the
      // run that first asked.
      expect((await judge(store, momentOf(9, SOON + 12 * HOUR))).failed).toBe(
        `The judge of the candidates waits with 2026-12-22 for ${SERIES}: its markets have no odds of the nightly numbers. From 2027-01-05, 00:05 UTC on it takes the day without the rules that read it.`
      )
    })

    it("fails for a part that is late, also while the one that it names is not late yet", async () => {
      // Both are missing for the first time, so the day waits for both until the same
      // moment. Nothing is wrong with a saved day that comes more than a day late.
      const [first, last] =
        ONE.series < OTHER.series ? [ONE, OTHER] : [OTHER, ONE]
      const store = blobLike()
      await saveDays(store, first.id, days, { through: 1 })
      await saveDays(store, last.id, daysWithout(9, [1]))
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [first.series] })
      )
      await writeDown(
        store,
        momentOf(0),
        wish(BY_NIGHTLY, { series: [last.series] })
      )
      expect(await judge(store, momentOf(2, SOON))).not.toHaveProperty("failed")

      const report = await judge(store, momentOf(2, SOON + 12 * HOUR))

      expect(report.did.waitsFor).toEqual(waitsWith(1, "no_days", first.series))
      expect(report.failed).toBe(
        `The judge of the candidates waits with 2026-12-21 for ${last.series}: its markets have no odds of the nightly numbers. From 2026-12-29, 00:05 UTC on it takes the day without the rules that read it.`
      )
    })

    it("names the first series that is not there, in the order of their names", async () => {
      const store = blobLike()
      await saveDays(store, ONE.id, days, { through: 1 })
      await saveDays(store, OTHER.id, days, { through: 1 })
      const [first, last] = [SERIES, OTHER.series].sort()
      // The candidate at the first place names the series that comes last.
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [last ?? ""] })
      )
      await writeDown(
        store,
        momentOf(0),
        wish(ALWAYS, { series: [first ?? ""] })
      )

      const { did } = await judge(store, momentOf(2, 5 * MINUTE))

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
      waitsFor: { day: placeAt(0), series: SERIES, why: "no_trust" },
    })
    // Before a day was judged there are no tests, only the wait.
    expect((await readCandidateTests(store)).record).toEqual({
      ...startCandidateTests(),
      waits: { day: placeAt(0), since: momentOf(1, 5 * MINUTE) },
    })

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
    const { id, series } = NO_NIGHTS
    const markets = windowsOf(0, 8, sure(), 0.6)
    await saveDays(store, id, [markets])
    await leaveTrust(store, series, lastClose(0), since(FULL_TRUST))
    const entries = [
      await writeDown(store, momentOf(0), wish(BY_TRUST, { series: [series] })),
      await writeDown(
        store,
        momentOf(0),
        wish(BY_NIGHTLY_TRUST, { series: [series] })
      ),
      await writeDown(
        store,
        momentOf(0),
        wish(BY_NIGHTLY, { series: [series] })
      ),
      await writeDown(store, momentOf(0), wish(ALWAYS, { series: [series] })),
    ]

    const report = await judge(store, momentOf(1, 5 * MINUTE))

    expect(report.did).toEqual({ ...tookDays(1), leftOut: 1 })
    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      {
        series,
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
          seriesDay(series, markets, {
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
      await sayNightlyThrough(store, OTHER.id, 1)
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

describe("runCandidates: the times around news", () => {
  /** News for which a rule stays out from `quietFrom` to `quietTo`. */
  const news = (quietFrom: number, quietTo: number): CalendarEvent => ({
    id: "cpi",
    ts: quietFrom,
    title: "Consumer prices",
    source: "BLS",
    url: null,
    impact: 3,
    topic: "inflation",
    quietFrom,
    quietTo,
    exact: true,
  })
  /** The evening before the made-up day 0, when the news job writes down its calendar. */
  const evening = momentOf(-1, 18 * HOUR)

  it("keeps a rule that stays out around news from trading in those times, and no other", async () => {
    const store = blobLike()
    const markets = windowsOf(0)
    await saveDays(store, ONE.id, [markets])
    // All through the second and the third window of the day.
    const due = news(momentOf(0, WINDOW), momentOf(0, 3 * WINDOW))
    await keepNewsDays(store, evening, [due])
    const entries = [
      await writeDown(store, momentOf(0), wish(SKIPS_NEWS)),
      await writeDown(store, momentOf(0), wish(ALWAYS)),
    ]

    expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
      tookDays(1)
    )

    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([])
    const withQuiet = (isQuiet: SeriesDay["isQuiet"]) =>
      judgedByHand(entries, [[seriesDay(SERIES, markets, { isQuiet })]])
    expect(record?.judged).toEqual(
      withQuiet((ts) => due.quietFrom <= ts && ts < due.quietTo)
    )
    const [skips, always] = record?.judged ?? []
    const [asIfNone] = withQuiet(() => false)
    expect(skips?.test).not.toEqual(asIfNone?.test)
    // The two rules differ in nothing else.
    expect(always?.test).toEqual(asIfNone?.test)
  })

  it("leaves such a rule out on a day whose calendar nobody kept, waits for none, and judges the others", async () => {
    const store = blobLike()
    const markets = windowsOf(0)
    await saveDays(store, ONE.id, [markets])
    // Kept from the first hour of the day on: too late for its first windows.
    await keepNewsDays(store, momentOf(0, HOUR), [])
    const entries = [
      await writeDown(store, momentOf(0), wish(SKIPS_NEWS)),
      await writeDown(store, momentOf(0), wish(ALWAYS)),
    ]

    expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual({
      ...tookDays(1),
      leftOut: 1,
    })

    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([
      {
        series: SERIES,
        who: "skips_news",
        why: "no_calendar",
        first: placeAt(0),
        last: placeAt(0),
      },
    ])
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([0, 8])
    expect(record?.judged).toEqual(
      judgedByHand(entries, [
        [seriesDay(SERIES, markets, { leftOut: ["skips_news"] })],
      ])
    )
  })

  it("reads the calendar of the day no more often for two series than for one, and only for such a rule", async () => {
    const plain = blobLike()
    for (const { id } of [ONE, OTHER]) await saveDays(plain, id, [windowsOf(0)])
    await keepNewsDays(plain, evening, [])
    const daysAsked = async (
      rule: Rule,
      series: string[]
    ): Promise<string[]> => {
      const { store, asked } = listening(plain)
      await store.remove([LIST_DOCUMENT, TESTS_DOCUMENT])
      await writeDown(store, momentOf(0), wish(rule, { series }))
      expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
        tookDays(1)
      )
      return asked.filter((name) => name.startsWith("news/"))
    }

    const forOne = await daysAsked(SKIPS_NEWS, [ONE.series])
    expect([...new Set(forOne)]).toEqual([
      `news/days/${new Date(momentOf(0)).toISOString().slice(0, 10)}.json`,
    ])
    const both = [ONE.series, OTHER.series]
    expect(await daysAsked(SKIPS_NEWS, both)).toEqual(forOne)
    expect(await daysAsked(ALWAYS, both)).toEqual([])
  })

  it("does not ask a series for a calendar that only a rule of another one reads", async () => {
    const store = blobLike()
    for (const { id } of [ONE, OTHER]) await saveDays(store, id, [windowsOf(0)])
    await writeDown(store, momentOf(0), wish(SKIPS_NEWS))
    await writeDown(
      store,
      momentOf(0),
      wish(ALWAYS, { series: [OTHER.series] })
    )

    await judge(store, momentOf(1, 5 * MINUTE))

    const { record } = await readCandidateTests(store)
    expect(record?.gaps.map(({ series, who }) => [series, who])).toEqual([
      [ONE.series, "skips_news"],
    ])
  })
})

const BEHIND = "There are finished days left to judge. The next run carries on."

describe("runCandidates: something lost or broken", () => {
  const NOT_WRITTEN_OVER =
    "Nothing is judged until that is put right, and the document is not written over. Whoever removes it has every candidate judged again from its entry, on the saved days."
  const NOW = momentOf(2, 5 * MINUTE)

  /** Two saved days and one candidate, judged through the first of the days. */
  async function underWay() {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), windowsOf(1)])
    await writeDown(store, momentOf(0), wish(ALWAYS))
    expect((await judge(store, momentOf(1, 5 * MINUTE))).did).toEqual(
      tookDays(1)
    )
    return store
  }

  /** What a run answers that may judge nothing. It has read no saved day, and left every document as it was. */
  async function refused(plain: DocumentStore) {
    const before = await stored(plain, TESTS_DOCUMENT)
    const { store, asked, changed } = listening(plain)
    const report = await judge(store, NOW)
    expect(report.did).toEqual({
      ...tookDays(0),
      state: "behind",
      problem: report.did.problem,
    })
    expect(report.did.problem).not.toBeNull()
    expect(report.failed).toBe(report.did.problem)
    expect(report.left).toBe(BEHIND)
    expect(shardsAmong(asked)).toEqual([])
    expect(changed).toEqual([])
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(before)
    return report.did.problem
  }

  it("judges nothing of a list that cannot be read", async () => {
    const store = await underWay()
    await store.write(LIST_DOCUMENT, "{")

    const problem = await refused(store)

    expect(problem).toBe((await readCandidateList(store)).problem)
    expect(problem).toMatch(/^The stored list of candidates cannot be read\./)
  })

  it("judges nothing of a list that was changed by hand", async () => {
    const store = await underWay()
    const list = JSON.parse((await stored(store, LIST_DOCUMENT)) ?? "") as {
      entries: CandidateEntry[]
    }
    const [first] = list.entries
    await store.write(
      LIST_DOCUMENT,
      JSON.stringify({ entries: [{ ...first, line: 300 }] })
    )

    expect(await refused(store)).toMatch(
      /^The entry at place 1 of the list of candidates does not have the hash/
    )
  })

  it("judges nothing when the stored tests are those of another list", async () => {
    const store = await underWay()
    // The list was taken away, and another one begun.
    await store.remove([LIST_DOCUMENT])

    expect(await refused(store)).toBe(
      `The list of candidates ends before place 1, and a test was kept for that place. ${NOT_WRITTEN_OVER}`
    )

    await writeDown(store, momentOf(0), wish(ALWAYS_NO))

    expect(await refused(store)).toBe(
      `The entry at place 1 is not the one that its test was kept for. ${NOT_WRITTEN_OVER}`
    )
  })

  it("never writes over stored tests that it cannot use", async () => {
    const store = await underWay()
    const sound = JSON.parse((await stored(store, TESTS_DOCUMENT)) ?? "") as {
      through: number
    }

    await store.write(TESTS_DOCUMENT, "{")
    expect(await refused(store)).toBe(
      `The stored tests of the candidates cannot be read. ${NOT_WRITTEN_OVER}`
    )

    await store.write(
      TESTS_DOCUMENT,
      JSON.stringify({ ...sound, through: sound.through + 1 })
    )
    expect(await refused(store)).toBe(
      `The stored tests of the candidates end at a moment that is no midnight. ${NOT_WRITTEN_OVER}`
    )
  })

  it.each([{ form: "j1" }, { accepted: 0.2 }])(
    "judges every candidate again from its entry when its tests were counted with %o, and writes over them",
    async (other) => {
      const store = await underWay()
      expect((await judge(store, NOW)).did).toEqual(tookDays(1))
      const before = (await stored(store, TESTS_DOCUMENT)) ?? ""
      // The old tests say that the first candidate has its place.
      const old = JSON.parse(before) as { judged: JudgedCandidate[] }
      const judged = old.judged.map((one) => ({
        ...one,
        earned: { ts: one.last, found: 0, wealth: 99, bar: 20 },
      }))
      await store.write(
        TESTS_DOCUMENT,
        JSON.stringify({ ...old, judged, ...other })
      )

      const report = await judge(store, NOW)

      expect(report.did).toEqual(tookDays(2))
      expect(await stored(store, TESTS_DOCUMENT)).toBe(before)
    }
  )

  it("judges every candidate again from its entry when the stored tests were removed", async () => {
    const store = await underWay()
    expect((await judge(store, NOW)).did).toEqual(tookDays(1))
    const before = await stored(store, TESTS_DOCUMENT)
    await store.remove([TESTS_DOCUMENT])

    const report = await judge(store, NOW)

    expect(report.did).toEqual(tookDays(2))
    expect(await stored(store, TESTS_DOCUMENT)).toBe(before)
  })

  it("judges nobody while the list holds a rule that this version cannot read", async () => {
    const store = await underWay()
    const list = JSON.parse((await stored(store, LIST_DOCUMENT)) ?? "") as {
      entries: CandidateEntry[]
    }
    const [first] = list.entries
    if (!first) throw new Error("The list is empty.")
    // A kind of entry that a later version knows. Its name and every hash are sound.
    const body = { ...first.body, entry: { kind: "of_a_later_version" } }
    const later = {
      ...first,
      place: 2,
      ts: momentOf(1, HOUR),
      body,
      bodyHash: contentHash(body),
    } as unknown as CandidateEntry
    await store.write(
      LIST_DOCUMENT,
      JSON.stringify({ entries: rehashed([first, later]) })
    )
    expect((await readCandidateList(store)).problem).toBeNull()

    expect(await refused(store)).toBe(
      "The rule at place 2 of the list of candidates cannot be read by this version of ktrader. No candidate is judged until a version runs that reads it."
    )
  })

  it("answers with what went wrong when the file storage does not answer", async () => {
    const plain = await underWay()
    const silent: DocumentStore = {
      ...plain,
      read: (name) =>
        name === LIST_DOCUMENT
          ? Promise.reject(new Error("The file storage did not answer."))
          : plain.read(name),
    }

    const report = await judge(silent, NOW)

    expect(report.did).toEqual({
      ...tookDays(0),
      state: "behind",
      problem: "The file storage did not answer.",
    })
    expect(report.failed).toBe("The file storage did not answer.")
    expect((await judge(plain, NOW)).did).toEqual(tookDays(1))
  })

  it("gives the lease back when a saved day cannot be read on the way", async () => {
    const plain = blobLike()
    await saveDays(plain, ONE.id, [windowsOf(0), windowsOf(1), windowsOf(2)])
    await writeDown(plain, momentOf(0), wish(ALWAYS))
    let reads = 0
    // The first day is read to see that there is one, and once more to take it. The read after that fails.
    const failing: DocumentStore = {
      ...plain,
      read: (name) =>
        name.startsWith("datasets/shards/") && ++reads === 3
          ? Promise.reject(new Error("The file storage did not answer."))
          : plain.read(name),
    }
    const now = momentOf(3, 5 * MINUTE)

    const report = await judge(failing, now)

    // The day that was written down before stays written down.
    expect(report.did).toEqual({
      ...tookDays(1),
      state: "behind",
      problem: "The file storage did not answer.",
    })
    expect(report.failed).toBe("The file storage did not answer.")
    expect(report.left).toBe(BEHIND)
    expect((await readCandidateTests(plain)).record?.through).toBe(momentOf(1))
    // At the same moment: nothing holds the next run up.
    expect((await judge(plain, now)).did).toEqual(tookDays(2))
  })

  it("says so when its tests cannot be written, and counts no day", async () => {
    const plain = blobLike()
    await saveDays(plain, ONE.id, [windowsOf(0), windowsOf(1)])
    await writeDown(plain, momentOf(0), wish(ALWAYS))
    const full: DocumentStore = {
      ...plain,
      compareAndSwap: (name, body, expected) =>
        name === TESTS_DOCUMENT
          ? Promise.reject(new Error("The file storage is full."))
          : plain.compareAndSwap(name, body, expected),
    }

    const report = await judge(full, NOW)

    expect(report.did).toEqual({
      ...tookDays(0),
      state: "behind",
      problem: "The file storage is full.",
    })
    expect(report.failed).toBe("The file storage is full.")
    expect(await stored(plain, TESTS_DOCUMENT)).toBeNull()
    expect((await judge(plain, NOW)).did).toEqual(tookDays(2))
  })

  it("reads nothing without file storage, and says what is missing", async () => {
    const memory = memoryStore()
    const { store, asked, changed } = listening(memory)

    const report = await judge(store, NOW)

    expect(report.did).toEqual({ ...tookDays(0), state: "no_file_storage" })
    expect(report.missing).toEqual(["file_storage"])
    expect(report.left).toBe(
      "The judge of the candidates needs file storage. Nothing was read."
    )
    expect(report).not.toHaveProperty("failed")
    expect([asked, changed]).toEqual([[], []])
  })
})

describe("runCandidates: its time, and other runs", () => {
  const BUSY = "Another run is judging the candidates right now."
  const FIVE = [0, 1, 2, 3, 4].map((day) => windowsOf(day))
  const NOW = momentOf(5, 5 * MINUTE)

  /** Five saved days and one candidate that takes all of them. */
  async function fiveDays(): Promise<DocumentStore> {
    const store = blobLike()
    await saveDays(store, ONE.id, FIVE)
    await writeDown(store, momentOf(0), wish(ALWAYS))
    return store
  }

  /** The store, in which every saved day takes `ms` to read. */
  const slowly = (
    plain: DocumentStore,
    clock: ReturnType<typeof clockAt>,
    ms: number
  ): DocumentStore => ({
    ...plain,
    async read(name) {
      if (name.startsWith("datasets/shards/")) clock.pass(ms)
      return plain.read(name)
    },
  })

  /** The tests as a run without anything in its way leaves them after all five days. */
  async function wholeTests(): Promise<string | null> {
    const store = await fiveDays()
    expect((await judge(store, NOW)).did).toEqual(tookDays(5))
    return stored(store, TESTS_DOCUMENT)
  }

  it("stops before its time is over, and the next run carries on", async () => {
    const plain = await fiveDays()
    const clock = clockAt(NOW)

    const report = await judge(slowly(plain, clock, 57 * SECOND), clock)

    // One read to see that there is a day, and one for each of the three days it took.
    // 57 of its 285 seconds are left then: enough for a day like those, and not enough
    // to be sure of it.
    expect(report.did).toEqual({ ...tookDays(3), state: "behind" })
    expect(report.left).toBe(BEHIND)
    expect(report).not.toHaveProperty("failed")
    expect(report.tookMs).toBe(4 * 57 * SECOND)
    expect((await readCandidateTests(plain)).record?.through).toBe(momentOf(3))

    expect((await judge(plain, clock)).did).toEqual(tookDays(2))
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(await wholeTests())
  })

  it("begins a day only while twice the time of its longest day is left", async () => {
    // The read that looks for a day, and the days after it: 285 seconds are five reads.
    const daysIn = async (firstMs: number, otherMs: number) => {
      const plain = await fiveDays()
      const clock = clockAt(NOW)
      let reads = 0
      const store: DocumentStore = {
        ...plain,
        async read(name) {
          if (name.startsWith("datasets/shards/"))
            clock.pass(++reads === 2 ? firstMs : otherMs)
          return plain.read(name)
        },
      }
      return (await judge(store, clock)).did.days
    }

    // Exactly twice the time of a day is left after the second day, so a third begins.
    expect(await daysIn(57 * SECOND, 57 * SECOND)).toBe(3)
    expect(await daysIn(57 * SECOND + 1, 57 * SECOND + 1)).toBe(2)
    // The longest day of the run counts, and not the last one: 175 seconds are left after
    // the second day.
    expect(await daysIn(90 * SECOND, 10 * SECOND)).toBe(2)
    expect(await daysIn(80 * SECOND, 10 * SECOND)).toBe(5)
  })

  it("begins no day in its last 15 seconds, also when it has taken none", async () => {
    const plain = await fiveDays()
    for (const [ms, days] of [
      [285 * SECOND, 0],
      [285 * SECOND - 1, 1],
    ] as const) {
      const clock = clockAt(NOW)
      const report = await judge(slowly(plain, clock, ms), clock)
      expect(report.did).toEqual({ ...tookDays(days), state: "behind" })
      expect(report).not.toHaveProperty("failed")
    }
  })

  it("stops when its caller does, after the day that it had begun", async () => {
    const plain = await fiveDays()
    const caller = new AbortController()
    // The caller gives up while the first day is written down.
    const stopping: DocumentStore = {
      ...plain,
      compareAndSwap(name, body, expected) {
        if (name === TESTS_DOCUMENT) caller.abort()
        return plain.compareAndSwap(name, body, expected)
      },
    }

    const report = await judge(stopping, NOW, { signal: caller.signal })

    expect(report.did).toEqual({ ...tookDays(1), state: "behind" })
    expect(report).not.toHaveProperty("failed")
    expect((await readCandidateTests(plain)).record?.through).toBe(momentOf(1))
  })

  it("does not call it a failure when a read breaks off because its caller stopped", async () => {
    const plain = await fiveDays()
    const caller = new AbortController()
    let reads = 0
    const broken: DocumentStore = {
      ...plain,
      read(name) {
        if (!name.startsWith("datasets/shards/") || ++reads < 3)
          return plain.read(name)
        caller.abort()
        return Promise.reject(new Error("The request was stopped."))
      },
    }

    const report = await judge(broken, NOW, { signal: caller.signal })

    expect(report.did).toEqual({ ...tookDays(1), state: "behind" })
    expect(report).not.toHaveProperty("failed")
  })

  it("leaves the work to a run that is under way", async () => {
    const store = await fiveDays()
    const other = await takeLease(
      store,
      CANDIDATES_LEASE,
      NOW,
      NOW + 300 * SECOND
    )
    expect(other).not.toBeNull()

    const report = await judge(store, NOW)

    expect(report.did).toEqual({ ...tookDays(0), state: "busy" })
    expect(report.left).toBe(BUSY)
    expect(report).not.toHaveProperty("failed")
    expect(await stored(store, TESTS_DOCUMENT)).toBeNull()

    await other?.release()
    expect((await judge(store, NOW)).did).toEqual(tookDays(5))
  })

  it("looks again where the judge stands once it has the lease", async () => {
    const plain = await fiveDays()
    const whole = await wholeTests()
    let isDone = false
    // Another run takes all five days and gives the lease back, after this one has seen
    // that there is a day to take and before it has the lease.
    const late: DocumentStore = {
      ...plain,
      async compareAndSwap(name, body, expected) {
        if (name === LEASE_DOCUMENT && !isDone) {
          isDone = true
          await plain.write(TESTS_DOCUMENT, whole ?? "")
        }
        return plain.compareAndSwap(name, body, expected)
      },
    }

    const report = await judge(late, NOW)

    expect(isDone).toBe(true)
    expect(report.did).toEqual(tookDays(0))
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(whole)
  })

  it("is not thrown by a candidate that was written down, and met by another run, while it read", async () => {
    const plain = await fiveDays()
    const itsTwo = [LIST_DOCUMENT, TESTS_DOCUMENT]
    let first: string | null = null
    let isOver = false
    let left: string | null = null
    let hasEnded = (): void => undefined
    const ended = new Promise<void>((resolve) => {
      hasEnded = resolve
    })
    // Between the two documents that this run reads to see where the judge stands, a
    // second candidate is written down and another run takes all five days with it.
    // Whichever document is read second is read after all of that.
    const between: DocumentStore = {
      ...plain,
      async read(name) {
        if (isOver || !itsTwo.includes(name)) return plain.read(name)
        if (first === null) {
          first = name
          const found = await plain.read(name)
          await writeDown(plain, momentOf(0, HOUR), wish(ALWAYS_NO))
          expect((await judge(plain, NOW)).did).toEqual(tookDays(5))
          left = await stored(plain, TESTS_DOCUMENT)
          hasEnded()
          return found
        }
        if (name !== first) {
          await ended
          isOver = true
        }
        return plain.read(name)
      },
    }

    const report = await judge(between, NOW)

    expect(isOver).toBe(true)
    expect(report).not.toHaveProperty("failed")
    expect(report.did).toEqual(tookDays(0))
    const { record } = await readCandidateTests(plain)
    expect(record?.judged.map(({ place }) => place)).toEqual([1, 2])
    expect(left).not.toBeNull()
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(left)
  })

  it("gives the lease back, so the next run can start at once", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, FIVE, { through: 2 })
    await writeDown(store, momentOf(0), wish(ALWAYS))
    // The history job is two days in: the third is waited for, and the lease given back.
    expect((await judge(store, NOW)).did.days).toBe(2)
    await saveDays(store, ONE.id, FIVE)

    expect((await judge(store, NOW)).did).toEqual(tookDays(3))
  })

  it("takes no lease when it has no day to take", async () => {
    const plain = await fiveDays()
    await judge(plain, NOW)
    const { store, asked } = listening(plain)

    await judge(store, NOW)

    expect(asked.filter((name) => name.startsWith("jobs/leases/"))).toEqual([])
  })

  it("counts no day that another run wrote down first", async () => {
    const plain = await fiveDays()
    const whole = await wholeTests()
    let isWritten = false
    // Another run writes all five days down just before this one writes its first.
    const raced: DocumentStore = {
      ...plain,
      async compareAndSwap(name, body, expected) {
        if (name === TESTS_DOCUMENT && !isWritten) {
          isWritten = true
          await plain.write(TESTS_DOCUMENT, whole ?? "")
        }
        return plain.compareAndSwap(name, body, expected)
      },
    }

    const report = await judge(raced, NOW)

    expect(report.did).toEqual({ ...tookDays(0), state: "busy" })
    expect(report.left).toBe(BUSY)
    expect(report).not.toHaveProperty("failed")
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(whole)
  })

  it("counts its day once when the answer to its write was lost", async () => {
    const plain = await fiveDays()
    let lost = 0
    // The store takes the write of the second day, and the answer never arrives.
    const deaf: DocumentStore = {
      ...plain,
      async compareAndSwap(name, body, expected) {
        const answer = await plain.compareAndSwap(name, body, expected)
        if (name !== TESTS_DOCUMENT || ++lost !== 2) return answer
        return null
      },
    }

    const report = await judge(deaf, NOW)

    expect(lost).toBe(5)
    expect(report.did).toEqual(tookDays(5))
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(await wholeTests())
  })

  it("writes its tests down after each day, so a run that dies loses one day at most", async () => {
    const plain = await fiveDays()
    let reads = 0
    let reached = (): void => undefined
    const isGone = new Promise<void>((resolve) => (reached = resolve))
    // The machine is gone while it reads the third day: after the read that looks
    // whether there is a day, and the reads of the two days that it took.
    const dying: DocumentStore = {
      ...plain,
      read(name) {
        if (name.startsWith("datasets/shards/") && ++reads > 3) {
          reached()
          return new Promise(() => undefined)
        }
        return plain.read(name)
      },
    }
    // The run never ends, so its clock starts no timer that would outlive the test.
    const clock = { ...clockAt(NOW), after: () => () => undefined }

    void judge(dying, clock)
    await isGone

    expect((await readCandidateTests(plain)).record?.through).toBe(momentOf(2))
    // The dead run holds the others up until half a minute after its time, and no longer.
    for (const now of [NOW, NOW + 330 * SECOND - 1])
      expect((await judge(plain, now)).did).toEqual({
        ...tookDays(0),
        state: "busy",
      })
    expect((await judge(plain, NOW + 330 * SECOND)).did).toEqual(tookDays(3))
    expect(await stored(plain, TESTS_DOCUMENT)).toBe(await wholeTests())
  })

  it("writes nothing but its own document and its lease", async () => {
    const inner = await fiveDays()
    const own = [LEASE_DOCUMENT, TESTS_DOCUMENT].sort()
    /** Every document with its version, so that one that was written again would show. */
    const everything = async () => {
      const found: { name: string; etag: string }[] = []
      let next: string | null = null
      do {
        const page = await inner.list("", next)
        found.push(...page.documents)
        next = page.next
      } while (next !== null)
      return found
    }
    const before = await everything()
    const { store, changed } = listening(inner)

    expect((await judge(store, NOW)).did).toEqual(tookDays(5))

    expect([...new Set(changed)].sort()).toEqual(own)
    const after = await everything()
    expect(after.filter(({ name }) => !own.includes(name))).toEqual(before)
    expect(after.map(({ name }) => name)).toEqual(expect.arrayContaining(own))
  })
})

describe("runCandidates after runHistory", () => {
  it("takes the days as the history job saves them: each market on the UTC day it opened", async () => {
    const DAY = 24 * HOUR
    const NOON = Date.UTC(2026, 10, 20, 12)
    const load: BarsLoader = ({ from, to }) => {
      const bars: MarketBars[] = []
      const first = Math.ceil(from / WINDOW) * WINDOW
      for (let closeTs = first; closeTs <= to; closeTs += WINDOW)
        bars.push(windowAt(closeTs))
      return Promise.resolve(bars)
    }
    const store = blobLike()
    const clock = clockAt(NOON)
    const history = await runHistory({
      store,
      load,
      clock,
      deadline: clock.now() + 800 * SECOND,
    })
    expect(history.did.state).toBe("up_to_date")
    const { through } = await readHistoryState(store)
    const manifest = await loadDataset(store, ONE.id)
    const [firstDay, lastDay] = [
      (manifest?.info.from ?? NaN) / DAY,
      (through[ONE.id] ?? NaN) / DAY - 1,
    ]
    expect(lastDay - firstDay).toBeGreaterThan(30)
    // Written down at noon of a day that the history job has saved.
    const entryDay = firstDay + 5
    const entry = await writeDown(
      store,
      entryDay * DAY + 12 * HOUR,
      wish(ALWAYS)
    )

    const report = await judge(store, clock)

    const days = lastDay - entryDay + 1
    expect(report.did).toMatchObject({ state: "up_to_date", days, leftOut: 0 })
    expect(report).not.toHaveProperty("failed")
    // The same markets, put together without the store: the 96 windows that open on a day.
    const byPlace = Array.from({ length: days }, (_, at) => [
      seriesDay(
        SERIES,
        Array.from({ length: 96 }, (_unused, window) =>
          windowAt((entryDay + at) * DAY + (window + 1) * WINDOW)
        )
      ),
    ])
    const { record } = await readCandidateTests(store)
    expect(record?.through).toBe((lastDay + 1) * DAY)
    expect(record?.judged).toEqual(judgedByHand([entry], byPlace))
    // Half of the day of the entry, and every window of the days after it: also the
    // one that closes at the midnight which ends a day.
    expect(record?.judged[0]?.test.seen).toBe(48 + (days - 1) * 96)
    expect(record?.judged[0]?.last).toBe((lastDay + 1) * DAY)
  })
})
