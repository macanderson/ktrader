/**
 * What the tests of strategy versions made day by day on a series (`strategies.ts`), for
 * whoever holds a bot against them.
 */
import type { BotPlan } from "@ktrader/core"
import { legsOf } from "@ktrader/core/plan-legs"
import type { DayTally } from "@ktrader/core/sim/stats"
import type { TestedPart } from "@ktrader/core/strategy/against-test"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import { PAST_SERIES } from "./bars"
import type { Caller } from "./jobs/seal"
import { readStrategies } from "./strategies"

export interface VersionTest {
  /** Everything that closed after `from` and until `through` was replayed. */
  from: number
  through: number
  /** The days it traded on, the first one first. */
  days: readonly DayTally[]
}

/** The test of a version on a series. Null when it was never followed there. `hash` is `bodyHash` of its rule. */
export type TestOn = (hash: string, series: string) => VersionTest | null

/** @param series Only these are read. One that nobody follows has no tests. */
export async function readVersionTests(
  store: DocumentStore,
  viewer: Viewer,
  series: Iterable<string>,
  caller: Caller
): Promise<TestOn> {
  const wanted = new Set(series)
  const found = new Map<string, VersionTest>()
  await Promise.all(
    PAST_SERIES.filter((one) => wanted.has(one)).flatMap((one) =>
      // A version is in one of the two documents, by the numbers that its rule goes by.
      ([undefined, "nightly"] as const).map(async (numbers) => {
        const record = await readStrategies(store, viewer, one, caller, numbers)
        for (const { hash, from, days } of record?.versions ?? [])
          found.set(`${hash} ${one}`, {
            from,
            through: record?.through ?? from,
            days,
          })
      })
    )
  )
  return (hash, one) => found.get(`${hash} ${one}`) ?? null
}

/** Each strategy of a plan on each series that it names, with its test there: what `againstTest` asks for. */
export const testedParts = (plan: BotPlan, testOn: TestOn): TestedPart[] =>
  legsOf(plan, DEFAULT_SERIES).flatMap(({ id, rule, markets }) =>
    markets.map(({ series }) => ({
      leg: id,
      series,
      market: rule.market,
      test: testOn(bodyHash(rule), series),
    }))
  )
