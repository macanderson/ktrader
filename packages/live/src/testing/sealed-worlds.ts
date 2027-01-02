/**
 * Made-up worlds for the tests of what an agent hears beside a candidate on sealed markets
 * (`../candidate-sealed.ts`). They hold one list and the same rounds on open markets, and the
 * real judge (`judgeMoment`) took them: how the sealed candidates did changes the bar of the
 * others, and so when and whether those earned a place. A record written by hand misses that.
 *
 * Every world has taken the same days. The job takes none once all tests have ended
 * (`nextPlaceOf` in `../jobs/candidates.ts`), and no world shows that.
 */
import type { Rule } from "@ktrader/core"
import { createRandom } from "@ktrader/core/math/random"
import type { Random } from "@ktrader/core/math/random"
import { CONTRACT } from "@ktrader/core/units"
import { candidatePlanOf, repeatsOf } from "@ktrader/core/watch/candidate-day"
import {
  dropOverdue,
  judgeMoment,
  startJudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import type { CandidateRound } from "@ktrader/core/watch/candidate-judge"
import type { CandidateEntry } from "@ktrader/core/watch/candidate-list"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"

import { entryCountsFrom, entryDropsAt } from "../candidate-door"
import { candidateListDocument, readCandidateList } from "../candidate-store"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  startCandidateTests,
} from "../candidate-tests"
import {
  ALWAYS,
  ALWAYS_NO,
  BY_TRUST,
  SKIPS_NEWS,
  wish,
  writeDown,
} from "../jobs/testing/candidates"
import { ONE, OTHER, WINDOW } from "./candidate-days"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Three weeks before the first sealed market counts (`seriesCountsFrom`). */
const BEGIN = Date.UTC(2026, 11, 29)
const MOMENTS = 60
/** Even, so that it is at the end of a day also where two moments lie in one. */
const LOOK_EVERY = 6

const RULES = [ALWAYS, ALWAYS_NO, SKIPS_NEWS, BY_TRUST]
const SEALED = [[BITCOIN_15M.series], [BITCOIN_15M.series, ONE.series]]
const OPEN = [[ONE.series], [OTHER.series], [ONE.series, OTHER.series]]

const isSealed = ({ series }: Pick<CandidateEntry, "series">): boolean =>
  series.includes(BITCOIN_15M.series)

/** One contract at 30 cents that is won or lost after fees. A cheap one, so that a good rule has its place after some twenty rounds. */
const roundOf = (
  { place, line }: CandidateEntry,
  isWon: boolean
): CandidateRound => ({
  ...{ place, line, mostOrders: 1 },
  trades: [{ qty: CONTRACT, pnl: (isWon ? 6_800 : -3_200) * CONTRACT }],
})

/** What a world is made from. */
export interface SealedWorlds {
  /** Gives the list, its rounds and how far apart they lie: from a month to more than the year that a test has. */
  seed: number
  /** The rules that the candidates are picked from, each another signal or a repeat. */
  rules?: readonly Rule[]
  /**
   * Called some ten times for each store, an hour after a day that the judge took, and then
   * once more with all days taken. The store holds what it held at that moment, `now`: the
   * entries of by then and how their tests stood. For what follows the judge and keeps what it
   * saw, such as the log of moves of the bench.
   */
  look?: (store: DocumentStore, now: number) => Promise<void>
}

/**
 * Writes one list into each of these stores, and the tests that the judge came to with the
 * same open rounds. The rounds of the sealed candidates are others in each store: they earn
 * their places in the first of two, and hardly ever in the second.
 */
export async function writeSealedWorlds(
  stores: readonly DocumentStore[],
  { seed, rules = RULES, look }: SealedWorlds
): Promise<void> {
  const random = createRandom(seed)
  const pick = <One>(from: readonly One[]): One =>
    from[Math.floor(random.uniform() * from.length)] as One

  const size = 2 + Math.floor(random.uniform() * 5)
  const wishes = new Map<string, ReturnType<typeof wish>>()
  while (wishes.size < size) {
    // One of each kind at least.
    const kinds =
      wishes.size === 0
        ? SEALED
        : wishes.size === 1
          ? OPEN
          : [...SEALED, ...OPEN]
    const one = [pick(rules), pick(kinds)] as const
    wishes.set(JSON.stringify(one), wish(one[0], { series: one[1] }))
  }
  const inOrder = [...wishes.values()]
    .map((one) => ({ one, at: random.uniform() }))
    .sort((a, b) => a.at - b.at)
  let ts = BEGIN
  for (const { one } of inOrder) {
    for (const store of stores) await writeDown(store, ts, one)
    // Most are written down in one go, and some weeks later.
    ts +=
      random.uniform() < 0.7 ? 60_000 : Math.floor(random.uniform() * 40) * DAY
  }

  const [first] = stores
  if (!first) return
  const { entries } = await readCandidateList(first)
  const step = pick([0.5, 1, 2, 7]) * DAY
  const moments = Array.from(
    { length: MOMENTS },
    (_, n) => BEGIN + (n + 1) * step
  )
  /** Every round of these candidates by its moment, whether or not its test goes on. */
  const roundsOf = (
    some: readonly CandidateEntry[],
    from: Random,
    [least, most]: readonly [number, number]
  ) => {
    const skills = some.map(() => least + (most - least) * from.uniform())
    return moments.map((close) =>
      some.flatMap((entry, at) => {
        const [takes, wins] = [from.uniform() < 0.8, from.uniform()]
        return takes && close - WINDOW >= entryCountsFrom(entry)
          ? [roundOf(entry, wins < (skills[at] ?? 0))]
          : []
      })
    )
  }
  const open = roundsOf(
    entries.filter((entry) => !isSealed(entry)),
    random,
    [0.3, 0.8]
  )
  const through = Math.ceil((moments.at(-1) ?? BEGIN) / DAY) * DAY
  const isRepeat = repeatsOf(
    entries.flatMap((entry) => candidatePlanOf(entry) ?? [])
  )
  const dropsAt = (place: number): number => {
    const entry = entries[place - 1]
    return entry ? entryDropsAt(entry) : Infinity
  }

  for (const [at, store] of stores.entries()) {
    const sealed = roundsOf(
      entries.filter(isSealed),
      createRandom(seed * 1_000 + at),
      // Good in every second store, and bad in the others.
      at % 2 === 0 ? [0.7, 1] : [0, 0.5]
    )
    let judged = entries
      .filter((entry) => entry.ts < through)
      .map((entry) => startJudgedCandidate(entry, entryCountsFrom(entry)))
    /** What the store held once the days before `end` were taken, with the entries of by then. Nothing was judged of a later one. */
    const save = async (
      end: number,
      then: readonly CandidateEntry[]
    ): Promise<void> => {
      await candidateListDocument.save(store, { entries: [...then] })
      await candidateTestsDocument.save(store, {
        ...startCandidateTests(),
        through: end,
        judged: dropOverdue(judged, end, dropsAt).slice(0, then.length),
      })
      await look?.(store, Math.max(end, then.at(-1)?.ts ?? end) + HOUR)
    }
    for (const [n, close] of moments.entries()) {
      // The days before this one are over.
      judged = dropOverdue(judged, Math.floor((close - 1) / DAY) * DAY, dropsAt)
      const rounds = [...(open[n] ?? []), ...(sealed[n] ?? [])]
      judged = judgeMoment(judged, rounds, close, CANDIDATES_ACCEPTED, isRepeat)
      if (look && n % LOOK_EVERY === LOOK_EVERY - 1 && close + DAY < through)
        await save(
          close,
          entries.filter((entry) => entry.ts < close)
        )
    }
    await save(through, entries)
  }
}
