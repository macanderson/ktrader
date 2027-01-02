/**
 * What of the candidates' tests somebody may hear who may not know how those on sealed
 * markets stand (`jobs/seal.ts`). `readCandidatesStanding` asks it for every reader, so none
 * has to think of it.
 *
 * It is not enough to keep the test of a sealed candidate. The bar of every other one falls
 * once it earned its place. So whatever followed from a bar since then says whether it did:
 * what a place needs, how many were found, and when and whether another one earned its own.
 *
 * It goes by time alone. No sealed candidate can have earned a place before markets began to
 * count for one (`sealedOpens`), so until then all is as if there were none:
 *  - A test that took its last round by then is told, and so is a place that was earned by
 *    then. What the bar of a test that goes on is today is left out.
 *  - A test that took a round since, without a place from before, is kept like a sealed one.
 *
 * Its wealth cannot decide it. A candidate is asked at each of its rounds, and the lower bar
 * may have been met by a wealth that the higher one would have let grow or fall: two bars that
 * are compared with the wealth of one moment leave out the way to it. `testing/sealed-worlds.ts`
 * has such ways.
 */
import type { CandidateEntry } from "@ktrader/core/watch/candidate-list"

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
export const TELLS_OF_SEALED = `This rule took a round after markets began to count for a rule on sealed markets. Whether it has earned a place since could tell how that rule stands. ${SEALED_WORDS}`

/** Said beside the tests from the first day on that could tell how a sealed candidate stands. */
export const BARS_TELL_OF_SEALED =
  "What a rule needs for its place falls with every idea that was found, so it could tell how a rule on sealed markets stands. Since markets began to count for such a rule, these are left out: how many were found, what a place needs, and the test of every rule that took a round since and had no place before. So earnedPlaces names only the places from before."

/** One trial is about all of its series at once, so one that is sealed is enough. */
export const isSealedEntry = (
  { series }: Pick<CandidateEntry, "series">,
  caller: Caller
): boolean => series.some((one) => sealedAfter(one, caller) < Infinity)

/**
 * The first moment at which a market of a sealed candidate can open and count. Every round that
 * closed by then came before any of theirs. Infinite while none is on the list, and for whoever
 * may know how they stand.
 */
const sealedOpensAt = (
  caller: Caller,
  entries: readonly CandidateEntry[],
  { judged }: Pick<CandidateTestsRecord, "judged">
): number =>
  Math.min(
    ...entries.flatMap((entry, at) =>
      isSealedEntry(entry, caller)
        ? [judged[at]?.from ?? entryCountsFrom(entry)]
        : []
    )
  )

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
  /** `sealedOpensAt`. For what else follows from a place (`bench-moves-sealed.ts`), and for no answer. */
  sealedOpens: number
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
  const sealedOnly = entries.map((entry) =>
    isSealedEntry(entry, caller) ? SEALED_WORDS : null
  )
  const kept = record ?? startCandidateTests()
  const sealedOpens = sealedOpensAt(caller, entries, kept)
  const { tests } = standing
  if (tests === null)
    return {
      ...standing,
      tests,
      whyNoTest: sealedOnly,
      sealed: null,
      sealedOpens,
    }

  const { judged, through } = kept
  const whyNoTest = sealedOnly.map((why, at) => {
    const one = judged[at]
    // A candidate is asked for its place at the close of its own rounds alone (`judgeMoment`).
    const asked = one?.earned?.ts ?? one?.last ?? -Infinity
    return why ?? (asked > sealedOpens ? TELLS_OF_SEALED : null)
  })
  const isBarKept = through !== null && through > sealedOpens
  return {
    ...standing,
    found: isBarKept ? null : standing.found,
    tests: tests.map((test, at) =>
      whyNoTest[at] !== null
        ? null
        : // A place that was earned has the numbers of its own moment.
          isBarKept && !test.earned
          ? { ...test, needs: null, wayToItsPlace: null }
          : test
    ),
    whyNoTest,
    sealed: isBarKept ? BARS_TELL_OF_SEALED : null,
    sealedOpens,
  }
}
