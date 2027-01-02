/**
 * Tests of candidate-standing.ts. In this order:
 *  1. "the test of one candidate, in plain words": `candidateTestTold`, each state.
 *  2. "the days on which a candidate took no round": `daysLeftOut` and `leftOutNow`.
 *  3. "the tests of a list": `candidateTestsStanding` and `readCandidatesStanding`,
 *     with tests that cannot be shown, and after a run of the judge itself.
 */
import type { Rule } from "@ktrader/core"
import { candidateBar, candidateWealth } from "@ktrader/core/watch/candidate"
import {
  startJudgedCandidate,
  wayToItsPlace,
} from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type {
  CandidateEntry,
  CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import {
  candidateTestsStanding,
  candidateTestTold,
  EARNED_NO_MORE,
  LIST_COMES_FIRST,
  readCandidatesStanding,
  STOP_IN_WORDS,
} from "./candidate-standing"
import type { CandidateTestTold } from "./candidate-standing"
import { readCandidateList } from "./candidate-store"
import { GAP_IN_WORDS } from "./candidate-gaps"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  readCandidateTests,
  startCandidateTests,
} from "./candidate-tests"
import type { CandidateGap } from "./candidate-gaps"
import {
  ALWAYS,
  ALWAYS_NO,
  BY_NIGHTLY,
  BY_TRUST,
  judge,
  LIST_DOCUMENT,
  listening,
  MINUTE,
  SKIPS_NEWS,
  TESTS_DOCUMENT,
  wish,
  writeDown,
} from "./jobs/testing/candidates"
import { blobLike } from "./jobs/testing/market"
import {
  momentOf,
  ONE,
  OTHER,
  WINDOW,
  windowsOf,
} from "./testing/candidate-days"
import { placeAt, saveDays } from "./testing/gap-days"

const ACCEPTED = CANDIDATES_ACCEPTED
const NOTHING_KEPT = { through: null, gaps: [] }

/** A moment as the reader tells it. */
const told = (ts: number): string => new Date(ts).toISOString()

/** Entries written down a minute apart from `ts` on, as the store holds them. */
async function listOf(
  wishes: readonly CandidateWish[],
  ts = momentOf(0)
): Promise<CandidateEntry[]> {
  const store = blobLike()
  for (const [at, one] of wishes.entries())
    await writeDown(store, ts + at * MINUTE, one)
  return (await readCandidateList(store)).entries
}

/** The only entry of a list. Fails the test when there is none. */
async function entryOf(one: CandidateWish, ts = momentOf(0)) {
  const [entry] = await listOf([one], ts)
  if (!entry) throw new Error("The entry was not written down.")
  return entry
}

/** As many parts as a stored test has. */
const PARTS = startJudgedCandidate({ place: 1, hash: "h", ts: 0 }, null).test
  .parts

/** A test in which every part holds this wealth. */
const testWith = (
  wealth: number,
  seen = 30,
  refused = 0
): JudgedCandidate["test"] => ({
  parts: PARTS.map(() => wealth),
  seen,
  refused,
})

describe("the test of one candidate, in plain words", () => {
  it("is not met while the judge has kept nothing for the entry, with the bar of its place", async () => {
    const [, second] = await listOf([wish(ALWAYS), wish(ALWAYS_NO)])
    if (!second) throw new Error("The second entry was not written down.")

    expect(candidateTestTold(second, null, NOTHING_KEPT, 0, ACCEPTED)).toEqual({
      state: "not_met",
      countsFrom: new Date(second.ts).toISOString(),
      lastRound: null,
      rounds: 0,
      roundsRefused: 0,
      wealth: 1,
      needs: candidateBar(2, 0, ACCEPTED),
      wayToItsPlace: 0,
      earned: null,
      ended: null,
      daysLeftOut: 0,
      leftOutNow: [],
    } satisfies CandidateTestTold)
    // One was found: it needs half as much.
    expect(
      candidateTestTold(second, null, NOTHING_KEPT, 1, ACCEPTED).needs
    ).toBe(candidateBar(2, 0, ACCEPTED) / 2)
    // One of its series counts from a later day: told before the judge meets it, too.
    expect(
      candidateTestTold(
        { ...second, series: [BITCOIN_15M.series, ONE.series] },
        null,
        NOTHING_KEPT,
        0,
        ACCEPTED
      ).countsFrom
    ).toBe("2027-01-18T00:00:00.000Z")
    // A rule that this version cannot read: what it lacks cannot be counted, met or not.
    const later = {
      ...second,
      body: { ...second.body, entry: { kind: "of_a_later_version" } },
    } as unknown as CandidateEntry
    expect(
      candidateTestTold(later, null, NOTHING_KEPT, 0, ACCEPTED)
    ).toMatchObject({ state: "not_met", daysLeftOut: null, leftOutNow: [] })
  })

  it("tells the rounds, the wealth and the way of a candidate whose test runs", async () => {
    const entry = await entryOf(wish(ALWAYS))
    const one: JudgedCandidate = {
      ...startJudgedCandidate(entry, null),
      last: momentOf(1, 3 * WINDOW),
      test: testWith(4, 30, 2),
    }

    const standing = candidateTestTold(
      entry,
      one,
      { through: momentOf(2), gaps: [] },
      0,
      ACCEPTED
    )

    expect(standing).toEqual({
      state: "running",
      countsFrom: "2026-12-20T00:00:00.000Z",
      lastRound: "2026-12-21T00:45:00.000Z",
      rounds: 30,
      roundsRefused: 2,
      wealth: candidateWealth(one.test),
      needs: candidateBar(1, 0, ACCEPTED),
      wayToItsPlace: wayToItsPlace(one, 0, ACCEPTED),
      earned: null,
      ended: null,
      daysLeftOut: 0,
      leftOutNow: [],
    } satisfies CandidateTestTold)
    expect(standing.wealth).toBeCloseTo(4, 12)
    expect(standing.wayToItsPlace).toBeCloseTo(
      Math.log(4) / Math.log(candidateBar(1, 0, ACCEPTED)),
      12
    )
    // With three found it needs what one test alone needs, and no less.
    expect(candidateTestTold(entry, one, NOTHING_KEPT, 3, ACCEPTED).needs).toBe(
      1 / ACCEPTED
    )
  })

  it("counts from where the judge stood when it met an entry that was written down late", async () => {
    const entry = await entryOf(wish(ALWAYS))
    const met = startJudgedCandidate(entry, momentOf(3))
    expect(
      candidateTestTold(entry, met, NOTHING_KEPT, 0, ACCEPTED)
    ).toMatchObject({
      state: "running",
      countsFrom: told(momentOf(3)),
      lastRound: null,
      rounds: 0,
      wealth: 1,
      wayToItsPlace: 0,
    })
  })

  it("tells a candidate whose bar fell to its wealth as running, with the whole way behind it", async () => {
    // It is asked for its place at the close of a round of its own, and has none until then.
    const entry = await entryOf(wish(ALWAYS))
    const one: JudgedCandidate = {
      ...startJudgedCandidate(entry, null),
      last: momentOf(1, 3 * WINDOW),
      test: testWith(candidateBar(1, 2, ACCEPTED) * 1.01),
    }
    const before = candidateTestTold(entry, one, NOTHING_KEPT, 0, ACCEPTED)
    expect(before.state).toBe("running")
    expect(before.wayToItsPlace).toBeLessThan(1)

    // Two others were found since its last round.
    expect(
      candidateTestTold(entry, one, NOTHING_KEPT, 2, ACCEPTED)
    ).toMatchObject({
      state: "running",
      needs: candidateBar(1, 2, ACCEPTED),
      wayToItsPlace: 1,
      earned: null,
    })
  })

  it("tells when a place was earned and with what, and what the rule has made since", async () => {
    const entry = await entryOf(wish(ALWAYS))
    const one: JudgedCandidate = {
      ...startJudgedCandidate(entry, null),
      last: momentOf(4, WINDOW),
      // It lost since: the place is not taken back.
      test: testWith(0.5, 400),
      earned: {
        ts: momentOf(0, 20 * WINDOW),
        found: 0,
        isNew: true,
        wealth: 31,
        bar: 27,
      },
    }

    expect(
      candidateTestTold(entry, one, NOTHING_KEPT, 5, ACCEPTED)
    ).toMatchObject({
      state: "earned",
      rounds: 400,
      wealth: candidateWealth(one.test),
      // What it needed at that moment, whatever others need now.
      needs: 27,
      wayToItsPlace: 1,
      earned: {
        at: "2026-12-20T05:00:00.000Z",
        wealth: 31,
        needed: 27,
        foundBefore: 0,
        isNewIdea: true,
      },
      ended: null,
    })
  })

  it.each(["more_contracts", "below_least", "no_number", "time_over"] as const)(
    "tells when a test ended by %s, and no way to a place from there",
    async (why) => {
      const entry = await entryOf(wish(ALWAYS))
      const one: JudgedCandidate = {
        ...startJudgedCandidate(entry, null),
        last: momentOf(1, 2 * WINDOW),
        test: testWith(6, 12),
        stopped: { ts: momentOf(1, 2 * WINDOW), why },
      }

      const standing = candidateTestTold(entry, one, NOTHING_KEPT, 0, ACCEPTED)

      expect(standing).toMatchObject({
        state: "ended",
        rounds: 12,
        wealth: candidateWealth(one.test),
        needs: null,
        wayToItsPlace: null,
        earned: null,
        ended: {
          at: "2026-12-21T00:30:00.000Z",
          why,
          inWords: STOP_IN_WORDS[why],
        },
      })
      expect(STOP_IN_WORDS[why]).toMatch(/^[A-Z].*\.$/)
    }
  )

  it("tells a candidate as ended when a round broke a limit after it had earned its place, and still shows the place", async () => {
    const entry = await entryOf(wish(ALWAYS))
    const one: JudgedCandidate = {
      ...startJudgedCandidate(entry, null),
      last: momentOf(6, WINDOW),
      test: testWith(80, 500),
      earned: {
        ts: momentOf(0, 20 * WINDOW),
        found: 0,
        isNew: false,
        wealth: 31,
        bar: 27,
      },
      stopped: { ts: momentOf(6, WINDOW), why: "below_least" },
    }

    expect(
      candidateTestTold(entry, one, NOTHING_KEPT, 1, ACCEPTED)
    ).toMatchObject({
      state: "ended",
      needs: 27,
      wayToItsPlace: 1,
      earned: { at: told(momentOf(0, 20 * WINDOW)), isNewIdea: false },
      ended: {
        at: told(momentOf(6, WINDOW)),
        why: "below_least",
        inWords: `${STOP_IN_WORDS.below_least} ${EARNED_NO_MORE}`,
      },
    })
  })

  it("holds only what JSON holds, also at a place that is none", async () => {
    const entry = await entryOf(wish(ALWAYS))
    const nowhere = candidateTestTold(
      { ...entry, place: 0 },
      null,
      NOTHING_KEPT,
      0,
      ACCEPTED
    )
    expect(nowhere.needs).toBeNull()
    expect(JSON.parse(JSON.stringify(nowhere))).toEqual(nowhere)

    const met = candidateTestTold(
      { ...entry, place: 0 },
      { ...startJudgedCandidate(entry, null), place: 0 },
      NOTHING_KEPT,
      0,
      ACCEPTED
    )
    expect(met).toMatchObject({ needs: null, wayToItsPlace: 0 })
    expect(JSON.parse(JSON.stringify(met))).toEqual(met)
  })
})

describe("the days on which a candidate took no round", () => {
  const gap = (
    series: string,
    first: number,
    last: number,
    who: CandidateGap["who"] = "every",
    why: CandidateGap["why"] = "no_days"
  ): CandidateGap => ({
    series,
    who,
    why,
    first: placeAt(first),
    last: placeAt(last),
  })

  /** Reads the trust in the odds of the fixed numbers, on two series, from the made-up day 2 on. */
  const onTwo = () =>
    entryOf(wish(BY_TRUST, { series: [ONE.series, OTHER.series] }), momentOf(2))

  const GAPS = [
    // Before its entry.
    gap(ONE.series, 0, 1),
    // The made-up days 3 and 4, and 4 to 6 on its other series: four days together.
    gap(ONE.series, 3, 4),
    gap(OTHER.series, 4, 6, "fixed_trust", "no_trust"),
    // For rules that go by the nightly numbers. Its rule goes by the fixed ones.
    gap(ONE.series, 7, 7, "nightly", "no_nightly_odds"),
    gap(OTHER.series, 7, 7, "nightly_trust", "no_trust"),
    // A series that it does not name.
    gap("NOT-ITS-OWN", 7, 8),
    // Goes on past the last day that the judge took: the made-up day 9.
    gap(OTHER.series, 9, 12, "every", "set_aside"),
  ]

  it("are the days of its series that were left out for its rule, each counted once", async () => {
    const entry = await onTwo()
    const one = startJudgedCandidate(entry, null)

    expect(
      candidateTestTold(
        entry,
        one,
        { through: momentOf(10), gaps: GAPS },
        0,
        ACCEPTED
      ).daysLeftOut
    ).toBe(5)
    // The judge has taken the made-up day 4 and no later one.
    expect(
      candidateTestTold(
        entry,
        one,
        { through: momentOf(5), gaps: GAPS },
        0,
        ACCEPTED
      ).daysLeftOut
    ).toBe(2)
    // It has taken no day at all.
    expect(
      candidateTestTold(entry, one, { through: null, gaps: GAPS }, 0, ACCEPTED)
        .daysLeftOut
    ).toBe(0)
  })

  it("are counted to the day on which a test ended, and no further", async () => {
    const entry = await onTwo()
    const endedAt = (ts: number): JudgedCandidate => ({
      ...startJudgedCandidate(entry, null),
      last: ts,
      stopped: { ts, why: "below_least" },
    })
    const kept = { through: momentOf(10), gaps: GAPS }

    // During the made-up day 5: the days 3, 4 and 5.
    expect(
      candidateTestTold(
        entry,
        endedAt(momentOf(5, 2 * WINDOW)),
        kept,
        0,
        ACCEPTED
      ).daysLeftOut
    ).toBe(3)
    // A round that closes at midnight belongs to the day that ends there.
    expect(
      candidateTestTold(entry, endedAt(momentOf(5)), kept, 0, ACCEPTED)
        .daysLeftOut
    ).toBe(2)
  })

  it("names what keeps it from a round on the last day that the judge took", async () => {
    const entry = await onTwo()
    const one = startJudgedCandidate(entry, null)
    const gaps = [
      // Ended the day before.
      gap(ONE.series, 3, 8),
      gap(ONE.series, 8, 9, "fixed_trust", "no_trust"),
      // Not for its rule, and not its series.
      gap(ONE.series, 9, 9, "nightly", "no_nightly_odds"),
      gap("NOT-ITS-OWN", 9, 9),
      // Set aside for a test: told to the candidate, though it is no alarm.
      gap(OTHER.series, 9, 9, "every", "set_aside"),
    ]

    const standing = candidateTestTold(
      entry,
      one,
      { through: momentOf(10), gaps },
      0,
      ACCEPTED
    )

    expect(standing.leftOutNow).toEqual([
      {
        series: ONE.series,
        since: "2026-12-28",
        why: "no_trust",
        inWords: GAP_IN_WORDS.no_trust,
      },
      {
        series: OTHER.series,
        since: "2026-12-29",
        why: "set_aside",
        inWords: GAP_IN_WORDS.set_aside,
      },
    ])
    expect(standing.daysLeftOut).toBe(7)
    // The judge has gone on a day, and both gaps have ended.
    expect(
      candidateTestTold(
        entry,
        one,
        { through: momentOf(11), gaps },
        0,
        ACCEPTED
      ).leftOutNow
    ).toEqual([])
    // A test that has ended takes no round anyway.
    expect(
      candidateTestTold(
        entry,
        {
          ...one,
          last: momentOf(9, WINDOW),
          stopped: { ts: momentOf(9, WINDOW), why: "no_number" },
        },
        { through: momentOf(10), gaps },
        0,
        ACCEPTED
      ).leftOutNow
    ).toEqual([])
  })

  it("counts the day of its entry whole, and no day before it", async () => {
    // Written down ten minutes before the end of the made-up day 2.
    const late = await entryOf(
      wish(ALWAYS, { series: [ONE.series] }),
      momentOf(3) - 10 * MINUTE
    )
    const one = startJudgedCandidate(late, null)
    const leftOut = (first: number, last: number) =>
      candidateTestTold(
        late,
        one,
        { through: momentOf(10), gaps: [gap(ONE.series, first, last)] },
        0,
        ACCEPTED
      ).daysLeftOut

    expect(leftOut(2, 2)).toBe(1)
    expect(leftOut(1, 1)).toBe(0)
    expect(leftOut(0, 3)).toBe(2)
  })

  it("names nothing that keeps a candidate from a round on a day on which it did not count yet", async () => {
    const gaps = [gap(ONE.series, 3, 9, "fixed_trust", "no_trust")]
    const kept = { through: momentOf(10), gaps }
    const toldFor = async (ts: number) => {
      const entry = await entryOf(wish(BY_TRUST, { series: [ONE.series] }), ts)
      return candidateTestTold(
        entry,
        startJudgedCandidate(entry, null),
        kept,
        0,
        ACCEPTED
      )
    }

    // Written down after the last day that the judge took: the gap may have ended by its first day.
    expect(await toldFor(momentOf(10))).toMatchObject({
      countsFrom: told(momentOf(10)),
      daysLeftOut: 0,
      leftOutNow: [],
    })
    expect((await toldFor(momentOf(12, 10 * MINUTE))).leftOutNow).toEqual([])
    // Written down a millisecond before the end of that day: the judge read it for the day.
    expect(await toldFor(momentOf(10) - 1)).toMatchObject({
      daysLeftOut: 1,
      leftOutNow: [
        { series: ONE.series, since: "2026-12-23", why: "no_trust" },
      ],
    })
  })

  it("counts a rule by what it reads", async () => {
    const kept = { through: momentOf(10), gaps: GAPS }
    // Reads none of our odds: only a series that is left out for every rule costs it a day.
    const plain = await entryOf(
      wish(ALWAYS, { series: [ONE.series, OTHER.series] }),
      momentOf(2)
    )
    expect(
      candidateTestTold(
        plain,
        startJudgedCandidate(plain, null),
        kept,
        0,
        ACCEPTED
      ).daysLeftOut
    ).toBe(3)
    // Goes by the nightly numbers, and does not read the trust.
    const nightly = await entryOf(
      wish(BY_NIGHTLY, { series: [ONE.series, OTHER.series] }),
      momentOf(2)
    )
    expect(
      candidateTestTold(
        nightly,
        startJudgedCandidate(nightly, null),
        kept,
        0,
        ACCEPTED
      ).daysLeftOut
    ).toBe(4)
  })

  it("tells only a rule that stays out around news of a day whose calendar nobody kept", async () => {
    const kept = {
      through: momentOf(10),
      gaps: [gap(ONE.series, 8, 9, "skips_news", "no_calendar")],
    }
    const toldFor = async (rule: Rule) => {
      const entry = await entryOf(wish(rule), momentOf(2))
      return candidateTestTold(
        entry,
        startJudgedCandidate(entry, null),
        kept,
        0,
        ACCEPTED
      )
    }

    expect(await toldFor(SKIPS_NEWS)).toMatchObject({
      daysLeftOut: 2,
      leftOutNow: [
        {
          series: ONE.series,
          since: "2026-12-28",
          why: "no_calendar",
          inWords: GAP_IN_WORDS.no_calendar,
        },
      ],
    })
    expect(await toldFor(ALWAYS)).toMatchObject({
      daysLeftOut: 0,
      leftOutNow: [],
    })
  })

  it("cannot say what a rule lacks that this version cannot read", async () => {
    const entry = await onTwo()
    const later = {
      ...entry,
      body: { ...entry.body, entry: { kind: "of_a_later_version" } },
    } as unknown as CandidateEntry

    expect(
      candidateTestTold(
        later,
        startJudgedCandidate(later, null),
        { through: momentOf(10), gaps: GAPS },
        0,
        ACCEPTED
      )
    ).toMatchObject({ state: "running", daysLeftOut: null, leftOutNow: [] })
  })
})

describe("the tests of a list", () => {
  it("shows every candidate as not met while the judge has kept nothing", async () => {
    const entries = await listOf([wish(ALWAYS), wish(ALWAYS_NO)])

    const standing = candidateTestsStanding(
      { entries, problem: null },
      { record: null, problem: null }
    )

    expect(standing).toMatchObject({
      lastDay: null,
      acceptedFalseShare: CANDIDATES_ACCEPTED,
      found: 0,
      problem: null,
    })
    expect(standing.tests?.map(({ state }) => state)).toEqual([
      "not_met",
      "not_met",
    ])
    expect(standing.tests?.map(({ needs }) => needs)).toEqual([
      candidateBar(1, 0, ACCEPTED),
      candidateBar(2, 0, ACCEPTED),
    ])
  })

  it("tells each entry its own test, with the candidates that were found", async () => {
    const entries = await listOf([
      wish(ALWAYS),
      wish(ALWAYS_NO),
      wish(BY_TRUST),
    ])
    const [first, second] = entries
    if (!first || !second) throw new Error("The entries were not written down.")
    const record = {
      ...startCandidateTests(),
      through: momentOf(3),
      judged: [
        {
          ...startJudgedCandidate(first, null),
          last: momentOf(2, 8 * WINDOW),
          test: testWith(40, 24),
          earned: {
            ts: momentOf(2, 8 * WINDOW),
            found: 0,
            isNew: true,
            wealth: 40,
            bar: candidateBar(1, 0, ACCEPTED),
          },
        },
        {
          ...startJudgedCandidate(second, null),
          last: momentOf(2, 8 * WINDOW),
          test: testWith(0.3, 24),
        },
      ],
    }

    const standing = candidateTestsStanding(
      { entries, problem: null },
      { record, problem: null }
    )

    expect(standing).toMatchObject({
      lastDay: "2026-12-22",
      acceptedFalseShare: CANDIDATES_ACCEPTED,
      found: 1,
      problem: null,
    })
    expect(standing.tests?.map(({ state }) => state)).toEqual([
      "earned",
      "running",
      // Written down, and the judge has not come to it.
      "not_met",
    ])
    // One was found, so a rule of another idea needs half of what its place asks alone.
    expect(standing.tests?.[2]?.needs).toBe(candidateBar(3, 1, ACCEPTED))
    // The second repeats it: it buys the other side of the same series at any price.
    expect(standing.tests?.[1]?.needs).toBe(candidateBar(2, 0, ACCEPTED))
    expect(standing.tests?.[1]?.wayToItsPlace).toBe(0)
    expect(JSON.parse(JSON.stringify(standing))).toEqual(standing)
  })

  it("counts every candidate that earned its place, and the ideas among them for a bar", async () => {
    const entries = await listOf([
      wish(ALWAYS),
      wish(ALWAYS_NO),
      wish(BY_TRUST),
    ])
    const earned = (place: number, isNew: boolean) => ({
      last: momentOf(2, 8 * WINDOW),
      test: testWith(400, 24),
      earned: {
        ts: momentOf(2, 8 * WINDOW),
        found: 0,
        isNew,
        wealth: 400,
        bar: candidateBar(place, 0, ACCEPTED),
      },
    })
    const record = {
      ...startCandidateTests(),
      through: momentOf(3),
      // The second is the first in other words, and both earned their place.
      judged: entries.slice(0, 2).map((entry, at) => ({
        ...startJudgedCandidate(entry, null),
        ...earned(entry.place, at === 0),
      })),
    }

    const standing = candidateTestsStanding(
      { entries, problem: null },
      { record, problem: null }
    )

    expect(standing.problem).toBeNull()
    expect(standing.found).toBe(2)
    expect(standing.tests?.[2]?.needs).toBe(candidateBar(3, 1, ACCEPTED))
  })

  it("shows no test, and says why, when the stored tests cannot be used", async () => {
    const store = blobLike()
    await writeDown(store, momentOf(0), wish(ALWAYS))
    await store.write(TESTS_DOCUMENT, "{")

    const standing = await readCandidatesStanding(store, "person")

    expect(standing).toEqual({
      list: await readCandidateList(store),
      lastDay: null,
      acceptedFalseShare: CANDIDATES_ACCEPTED,
      found: null,
      problem: (await readCandidateTests(store)).problem,
      tests: null,
      ...{ whyNoTest: [null], sealed: null, sealedOpens: Infinity },
    })
    expect(standing.list.entries).toHaveLength(1)
    expect(standing.problem).toMatch(/cannot be read/)
  })

  it("shows no test beside a list that cannot be read, and gives no second reason", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), windowsOf(1)])
    await writeDown(store, momentOf(0), wish(ALWAYS))
    await judge(store, momentOf(1, 5 * MINUTE))
    await store.write(LIST_DOCUMENT, "{")

    const lost = await readCandidatesStanding(store, "person")

    expect(lost.list.entries).toEqual([])
    expect(lost.list.problem).toMatch(/cannot be read/)
    // Not "the list ends before place 1": it did not end, and whoever removed the
    // tests on that advice would remove the one document that still holds each entry's hash.
    expect(lost).toMatchObject({
      lastDay: null,
      found: null,
      problem: LIST_COMES_FIRST,
      tests: null,
    })
    // The list comes first, as for the judge, also when the tests cannot be read either.
    await store.write(TESTS_DOCUMENT, "{")
    expect((await readCandidateTests(store)).problem).toMatch(/cannot be read/)
    expect((await readCandidatesStanding(store, "person")).problem).toBe(
      LIST_COMES_FIRST
    )
  })

  it("shows no test beside a list whose entry was changed, also when its place and its hash still fit", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), windowsOf(1)])
    await writeDown(store, momentOf(0), wish(ALWAYS))
    await judge(store, momentOf(1, 5 * MINUTE))
    const { entries } = await readCandidateList(store)
    const [entry] = entries
    if (!entry) throw new Error("The entry was not written down.")
    const other = await entryOf(wish(ALWAYS_NO))
    // Another rule under the hashes of the first: the tests still fit by place and hash.
    await store.write(
      LIST_DOCUMENT,
      JSON.stringify({ entries: [{ ...entry, body: other.body }] })
    )

    const changed = await readCandidatesStanding(store, "person")

    expect(changed.list.entries).toHaveLength(1)
    expect(changed.list.problem).toMatch(/place 1\b/)
    expect(changed).toMatchObject({
      lastDay: null,
      found: null,
      problem: LIST_COMES_FIRST,
      tests: null,
    })
    // The same tests are shown beside the list as it was written down.
    await store.write(LIST_DOCUMENT, JSON.stringify({ entries }))
    expect(await readCandidatesStanding(store, "person")).toMatchObject({
      problem: null,
      tests: [{ state: "running", rounds: 8 }],
    })
  })

  it("reads the tests before the list, so that no entry can be newer than the list", async () => {
    const plain = blobLike()
    await writeDown(plain, momentOf(0), wish(ALWAYS))
    const { store, asked, changed } = listening(plain)

    await readCandidatesStanding(store, "person")

    expect(asked).toEqual([TESTS_DOCUMENT, LIST_DOCUMENT])
    expect(changed).toEqual([])
  })

  it("shows no test, and says why, when the tests are not those of the list", async () => {
    const [first, second] = await listOf([wish(ALWAYS), wish(ALWAYS_NO)])
    if (!first || !second) throw new Error("The entries were not written down.")
    const record = {
      ...startCandidateTests(),
      through: momentOf(1),
      judged: [startJudgedCandidate(first, null)],
    }

    // The list was cut short, and then another entry took the first place.
    for (const entries of [[], [{ ...second, place: 1 }]]) {
      const standing = candidateTestsStanding(
        { entries, problem: null },
        { record, problem: null }
      )
      expect(standing).toMatchObject({
        lastDay: null,
        found: null,
        tests: null,
      })
      expect(standing.problem).toMatch(/place 1\b/)
      expect(standing.problem).toMatch(/is not written over/)
    }
  })

  it("is what the judge wrote, after a run of the judge", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), windowsOf(1)])
    await writeDown(store, momentOf(0), wish(ALWAYS))
    await judge(store, momentOf(1, 5 * MINUTE))
    // Written down after the judge took the day.
    await writeDown(store, momentOf(1, 10 * MINUTE), wish(ALWAYS_NO))

    const standing = await readCandidatesStanding(store, "person")

    expect(standing.list).toEqual(await readCandidateList(store))
    const { record } = await readCandidateTests(store)
    const [judged] = record?.judged ?? []
    if (!judged) throw new Error("The judge kept no test.")
    expect(standing).toMatchObject({
      lastDay: "2026-12-20",
      found: 0,
      problem: null,
    })
    expect(standing.tests).toHaveLength(2)
    expect(standing.tests?.[0]).toEqual({
      state: "running",
      countsFrom: "2026-12-20T00:00:00.000Z",
      // Eight windows, and the last one closes at two in the morning.
      lastRound: "2026-12-20T02:00:00.000Z",
      rounds: 8,
      roundsRefused: 0,
      wealth: candidateWealth(judged.test),
      needs: candidateBar(1, 0, ACCEPTED),
      wayToItsPlace: wayToItsPlace(judged, 0, ACCEPTED),
      earned: null,
      ended: null,
      daysLeftOut: 0,
      leftOutNow: [],
    } satisfies CandidateTestTold)
    expect(standing.tests?.[1]?.state).toBe("not_met")
    // Nothing was written by reading.
    expect((await readCandidateTests(store)).record).toEqual(record)
    expect(await candidateTestsDocument.load(store)).toMatchObject({
      value: record,
    })
  })
})
