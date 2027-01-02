/**
 * What is stored about every leg of the bench: a strategy version on one series of contracts.
 * `bench.ts` works out the state of each and answers with it.
 *
 * A leg is there when a bot has it in its plan or in its run (`bench-bots.ts`), when the judge
 * of the candidates has it (`bench-judge.ts`), or when a bot ever traded it. A version of the
 * catalog or of the Lab (`bench-versions.ts`) without any leg stands there once, without a
 * series: its tests alone name every series that it could trade, and make no leg.
 *
 * What arrived is from the trades of every run of every bot on a side (`readEverything`) and not
 * from the stored track (`@ktrader/live/track`): that one is written for the two bots from
 * before the list alone, and most legs are on a bot of their own.
 */
import type { BacktestStats } from "@ktrader/core"
import type { BenchEvidence } from "@ktrader/core/bench/leg-state"
import { BENCH_SOURCES, type BenchSource } from "@ktrader/core/bench/states"
import type { BenchListed } from "@ktrader/live/bench-moves-sealed"

import type { BotTools } from "../../app/api/bot/service"
import type { BotSide } from "../../app/bot/side"
import { readEverything, type StrategyRow } from "../../app/strategies/load"
import { readBotsOnLegs } from "./bench-bots"
import { furthestOf, readTrials } from "./bench-judge"
import {
  type NamedRule,
  readStored,
  unversioned,
  versionsOf,
} from "./bench-versions"

/** What a test makes one expect of a leg. */
export interface BenchExpected {
  /** The nightly test of a dataset, or the replay that follows a version day by day. */
  from: "nightly_test" | "followed_days"
  each: BacktestStats
  tradesADay: number | null
}

export interface FoundLeg extends Omit<NamedRule, "givenUp"> {
  /** `bodyHash` of the rule. With the series it is the leg, in the log of moves too. */
  hash: string
  /** Null for a version without a leg. */
  series: string | null
  evidence: BenchEvidence
  expected: BenchExpected | null
  arrived: Record<BotSide, BacktestStats | null>
}

const expectedOn = (
  row: StrategyRow | undefined,
  series: string
): BenchExpected | null => {
  const line = row?.nightly.find((one) => one.series === series)?.line
  // A test without a trade says nothing of what one makes.
  if (line && "stats" in line && line.stats.trades > 0)
    return {
      from: "nightly_test",
      each: line.stats,
      tradesADay: line.tradesADay,
    }
  const followed = row?.coins.find((one) => one.series === series)?.followed
  return followed && followed.stats.trades > 0
    ? {
        from: "followed_days",
        each: followed.stats,
        tradesADay: followed.tradesADay,
      }
    : null
}

export interface BenchRead {
  legs: FoundLeg[]
  /** What could not be read, or not all of it. What rests on it is not known, and no zero. */
  unread: BenchSource[]
  /** The same in words, and what else is missing. */
  problems: string[]
  /** `readTrials`: what of the list decides which moves an agent may hear of. */
  listed: BenchListed | null
}

/**
 * Every leg, those of the catalog first.
 *
 * @param bots The tools of the two bots from before the list, both of one owner. Whoever asks
 *   is their `caller`: an agent hears nothing of a trial on sealed markets.
 */
export async function benchLegsOf(
  bots: Record<BotSide, BotTools>
): Promise<BenchRead> {
  const [everything, onBots, trials, store] = await Promise.all([
    readEverything(bots, { everyRun: true }),
    readBotsOnLegs(bots.paper),
    readTrials(bots.paper),
    readStored(bots.paper),
  ])
  const { byHash, lacks } = everything
  const versions = versionsOf(byHash, store.stored)
  const tradedOn = (hash: string): string[] =>
    (byHash.get(hash)?.coins ?? []).flatMap(({ series, traded }) =>
      traded.paper || traded.real ? [series] : []
    )
  const hashes = new Set([
    ...versions.keys(),
    ...[...onBots.found, ...trials.found].map(({ hash }) => hash),
    ...byHash.keys(),
  ])
  const legs = [...hashes].flatMap((hash): FoundLeg[] => {
    const its = onBots.found.filter((one) => one.hash === hash)
    const judged = trials.found.filter((one) => one.hash === hash)
    const row = byHash.get(hash)
    const rule = [...its, ...judged].find((one) => one.rule)?.rule ?? null
    const { givenUp, ...about } = versions.get(hash) ?? unversioned(row, rule)
    const there = [
      ...new Set([
        ...[...its, ...judged].map(({ series }) => series),
        ...tradedOn(hash),
      ]),
    ].sort()
    if (there.length === 0)
      // A rule of the owner's that nobody trades or judges is a draft and no version.
      return about.version === null
        ? []
        : [
            {
              ...about,
              hash,
              series: null,
              evidence: { bots: [], candidate: null, givenUp },
              expected: null,
              arrived: { paper: null, real: null },
            },
          ]
    return there.map((series) => {
      const on = (one: { series: string }): boolean => one.series === series
      const traded = row?.coins.find(on)?.traded
      return {
        ...about,
        hash,
        rule: about.rule ?? rule,
        series,
        evidence: {
          bots: its.filter(on).map(({ bot }) => bot),
          candidate: furthestOf(judged.filter(on)),
          givenUp,
        },
        expected: expectedOn(row, series),
        arrived: {
          paper: traded?.paper?.each ?? null,
          real: traded?.real?.each ?? null,
        },
      }
    })
  })
  const unread = new Set<BenchSource>([
    ...[...onBots.unread, ...trials.unread, ...store.unread],
    ...(lacks.database || lacks.payouts ? (["trades"] as const) : []),
    ...(lacks.deleted ? (["versions"] as const) : []),
  ])
  return {
    ...{ legs, listed: trials.listed },
    unread: BENCH_SOURCES.filter((source) => unread.has(source)),
    // The same store that does not answer is asked more than once, and says it once.
    problems: [
      ...new Set([
        ...everything.problems,
        ...onBots.problems,
        ...trials.problems,
        ...store.problems,
      ]),
    ],
  }
}
