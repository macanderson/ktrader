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
import { readCandidateList } from "../candidate-store"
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

const DAY = 86_400_000
/** Three weeks before the first sealed market counts (`seriesCountsFrom`). */
const BEGIN = Date.UTC(2026, 11, 29)
const MOMENTS = 60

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
}

/**
 * Writes one list into each of these stores, and the tests that the judge came to with the
 * same open rounds. The rounds of the sealed candidates are others in each store: they earn
 * their places in the first of two, and hardly ever in the second.
 */
export async function writeSealedWorlds(
  stores: readonly DocumentStore[],
  { seed, rules = RULES }: SealedWorlds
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
    for (const [n, close] of moments.entries()) {
      // The days before this one are over.
      judged = dropOverdue(judged, Math.floor((close - 1) / DAY) * DAY, dropsAt)
      const rounds = [...(open[n] ?? []), ...(sealed[n] ?? [])]
      judged = judgeMoment(judged, rounds, close, CANDIDATES_ACCEPTED, isRepeat)
    }
    await candidateTestsDocument.save(store, {
      ...startCandidateTests(),
      ...{ through, judged: dropOverdue(judged, through, dropsAt) },
    })
  }
}
