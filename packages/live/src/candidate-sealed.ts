/**
 * What of the candidates' tests somebody may hear who may not know how those on sealed
 * markets stand (`jobs/seal.ts`). `readCandidatesStanding` asks it for every reader, so none
 * has to think of it.
 *
 * It is not enough to keep the test of a sealed candidate. The bar of every other one falls
 * once it earned its place, so each number that follows from a bar says whether it did: what
 * a place needs, the way to it, how many were found. And so does the state of a candidate
 * whose wealth lies between the two bars that it could have: it is on trial with the one
 * and has earned its place with the other.
 *
 * So for every candidate the lowest and the highest bar are worked out that it could have had
 * when it was last asked for its place, whoever of the hidden ones had earned one by then:
 *  - On trial with a wealth below the lowest bar, or with a place that it earned with a wealth
 *    at or above the highest: its state is the same either way, and it is told.
 *  - Anything else: its test is kept like a sealed one. Its own find is then as little known,
 *    and the others are looked at again.
 */
import { candidateBar, candidateWealth } from "@ktrader/core/watch/candidate"
import { candidatePlanOf, repeatsOf } from "@ktrader/core/watch/candidate-day"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { CandidateEntry } from "@ktrader/core/watch/candidate-list"
import { ideasFoundRange } from "@ktrader/core/watch/candidate-unknown"

import { entryCountsFrom } from "./candidate-door"
import type {
  CandidateTestsStanding,
  CandidateTestTold,
} from "./candidate-standing"
import {
  type CandidateTestsRecord,
  startCandidateTests,
} from "./candidate-tests"
import { type Caller, SEALED_WORDS, sealedAfter } from "./jobs/seal"

/** Why the test of a candidate on open markets is kept. */
export const TELLS_OF_SEALED = `How this rule stands would tell how a rule on sealed markets stands. ${SEALED_WORDS}`

/** Said beside the tests while a sealed candidate is on the list. */
export const BARS_TELL_OF_SEALED =
  "What a rule needs for its place falls with every idea that was found, so it would tell how a rule on sealed markets stands. While such a rule is on the list, these are left out: how many were found, and what a place needs wherever that rule could have changed it."

export interface CandidateTestsShown extends Omit<
  CandidateTestsStanding,
  "tests"
> {
  /** As in `CandidateTestsStanding`, and null for an entry whose test is kept: `whyNoTest`. */
  tests: (CandidateTestTold | null)[] | null
  /** For each entry, in the order of the list, why its test is kept from whoever asks. Null where none is. */
  whyNoTest: (string | null)[]
  /** `BARS_TELL_OF_SEALED` while numbers are left out for it. */
  sealed: string | null
}

/** A test without the numbers that follow from its bar. The way of one that has its place is whole, whatever the bar was. */
const withoutBar = (test: CandidateTestTold): CandidateTestTold => ({
  ...test,
  needs: null,
  wayToItsPlace: test.earned ? test.wayToItsPlace : null,
  earned: test.earned && {
    ...test.earned,
    ...{ needed: null, foundBefore: null, isNewIdea: null },
  },
})

/** The places of the candidates whose test nobody may hear who may not know how the sealed ones stand, and who of them may have been found by a moment. */
function hiddenAmong(
  entries: readonly CandidateEntry[],
  { judged, accepted }: Pick<CandidateTestsRecord, "judged" | "accepted">,
  isSealed: (entry: CandidateEntry) => boolean
) {
  const countsFrom = new Map(
    entries.map((entry, at) => [
      entry.place,
      judged[at]?.from ?? entryCountsFrom(entry),
    ])
  )
  const hidden = new Set(entries.filter(isSealed).map(({ place }) => place))
  /** Nobody earns a place before a market of theirs counts. */
  const mayBeFoundBy = (ts: number): number[] =>
    [...hidden].filter((place) => (countsFrom.get(place) ?? -Infinity) < ts)
  const isRepeat = repeatsOf(
    entries.flatMap((entry) => candidatePlanOf(entry) ?? [])
  )

  const isTheSameEitherWay = (one: JudgedCandidate): boolean => {
    const { place, test, earned, last } = one
    // A candidate is asked for its place at the close of its own rounds alone (`judgeMoment`).
    const asked = earned?.ts ?? last
    if (asked === null) return true
    const unknown = mayBeFoundBy(asked)
    if (unknown.length === 0) return true
    const finds = judged.flatMap(({ place: other, earned: found }) =>
      found && other !== place && !hidden.has(other)
        ? [{ place: other, isNew: found.isNew, ts: found.ts }]
        : []
    )
    const { least, most } = ideasFoundRange(
      place,
      finds.filter(({ ts }) => ts < asked),
      // Whoever was found at the same moment may have been found before it or after.
      [
        ...unknown,
        ...finds.filter(({ ts }) => ts === asked).map((find) => find.place),
      ],
      isRepeat
    )
    return earned
      ? earned.wealth >= candidateBar(place, least, accepted)
      : candidateWealth(test) < candidateBar(place, most, accepted)
  }

  for (let isAdded = true; isAdded;) {
    const more = judged.filter(
      (one) => !hidden.has(one.place) && !isTheSameEitherWay(one)
    )
    for (const { place } of more) hidden.add(place)
    isAdded = more.length > 0
  }
  return { hidden, mayBeFoundBy }
}

/**
 * @param standing How the tests stand, with everything: `candidateTestsStanding`.
 * @param entries The list that they belong to.
 * @param record The stored tests. Null while there are none.
 */
export function candidatesShownTo(
  caller: Caller,
  standing: CandidateTestsStanding,
  entries: readonly CandidateEntry[],
  record: CandidateTestsRecord | null
): CandidateTestsShown {
  // One trial is about all of its series at once, so one that is sealed is enough.
  const isSealed = ({ series }: CandidateEntry): boolean =>
    series.some((one) => sealedAfter(one, caller) < Infinity)
  const { tests } = standing
  const whyNoTest = entries.map((entry) =>
    isSealed(entry) ? SEALED_WORDS : null
  )
  if (!entries.some(isSealed) || tests === null)
    return { ...standing, whyNoTest, sealed: null }
  const kept = record ?? startCandidateTests()
  const { hidden, mayBeFoundBy } = hiddenAmong(entries, kept, isSealed)
  return {
    ...standing,
    found: null,
    tests: tests.map((test, at) => {
      if (hidden.has(at + 1)) return null
      const moment = kept.judged[at]?.earned?.ts ?? kept.through
      return moment === null || mayBeFoundBy(moment).length === 0
        ? test
        : withoutBar(test)
    }),
    whyNoTest: whyNoTest.map(
      (why, at) => why ?? (hidden.has(at + 1) ? TELLS_OF_SEALED : null)
    ),
    sealed: BARS_TELL_OF_SEALED,
  }
}
