/**
 * Which strategies pass the bar of `@ktrader/core/strategy/proven`, by what the nights
 * made of them (`scores.ts`): each version against the others on its series, and each
 * setup against the other setups of its class.
 */
import {
  type SetupScore,
  type Standing,
  standingsOf,
  type VersionScore,
} from "@ktrader/core/strategy/proven"
import { factsOf } from "@ktrader/kalshi/contract-kinds"

import { keyOfSet, SCORED_SETS } from "./jobs/score-sets"
import type { SetScore, SetScoresRecord, StrategyScore } from "./scores"

/** The nightly tests on the days of one series, by the `bodyHash` of each strategy. */
export interface ScoredSeries {
  series: string
  lines: Readonly<Record<string, StrategyScore>>
}

const profitOf = (score: StrategyScore | SetScore): number | null =>
  "problem" in score ? null : (score.account?.kScores?.profit ?? null)

const nameOfSet = (key: string): string =>
  SCORED_SETS.find((set) => keyOfSet(set) === key)?.name ?? key

/** @param sets What `readSetScores` gave. Null when there is none: then a strategy passes alone or not at all. */
export function standingsFrom(
  scored: readonly ScoredSeries[],
  sets: SetScoresRecord | null
): (hash: string, series: string) => Standing {
  const versions = scored.flatMap(({ series, lines }) =>
    Object.entries(lines).map(([hash, line]): VersionScore => ({
      hash,
      series,
      profit: profitOf(line),
    }))
  )
  const setups = Object.entries(sets?.sets ?? {}).map(
    ([key, set]): SetupScore => ({
      name: nameOfSet(key),
      // The strategies of one setup are of one class. The first one names it.
      group: factsOf(set.parts[0]?.series ?? "").class.id,
      profit: profitOf(set),
      parts: set.parts.map(({ hash, series }) => ({ hash, series })),
    })
  )
  return standingsOf(versions, setups)
}
