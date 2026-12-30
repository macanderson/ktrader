/**
 * Tests the sets of strategies that the card "Our best setup" starts in one account
 * (`BEST_SETUPS`), as a bot trades them (`runSetBacktest`): the scores of its strategies
 * do not tell what a set makes. This is a part of the scores job: `score-strategies.ts`
 * runs it after the single strategies, under the same lease.
 *
 * A set is due by the same rule as a strategy (`isDue`), with all of its datasets in
 * place of one. `runSetBacktest` says which days are tested, and the line says from when
 * to when, and which strategies joined later. A setup of one strategy with a whole stake
 * is no set: the line of that strategy in the document of its dataset says what it makes.
 *
 * A change of a set gives it another key (`setKey`), so it is another line, and the line
 * of the old one is taken out.
 */
import type { MarketBars, Rule, TestMarket } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT, runMoneyOf } from "@ktrader/core/account"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import { isLadder } from "@ktrader/core/rules/ladder"
import { backtestProblem, runSetBacktest } from "@ktrader/core/sim/backtest"
import {
  BEST_SETUPS,
  setKey,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { updateDocument } from "@ktrader/db"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { isOneStrategy, partsOfSetup } from "@ktrader/kalshi/setup-parts"

import { type SetScore, type SetScorePart, setScoresDocument } from "../scores"
import { sentenceOf } from "./learn"
import {
  isDue,
  marketsOf,
  type ReadDays,
  type SeenDataset,
  testable,
  type Testable,
  testableHours,
} from "./score-days"

/** Raise this when the same days would give a set other results than before. `SCORING` is that of a strategy by itself. */
export const SET_SCORING = 2

/** One strategy of a set, with the series that it trades and its share. */
export interface ScoredSetPart {
  /** `bodyHash` of its rule. */
  hash: string
  rule: Rule
  market: PlanMarket
}
export interface ScoredSet {
  /** For the job's report. It is no part of the key: a setup with a new name keeps its line. */
  name: string
  parts: readonly ScoredSetPart[]
}

/** The sets among these setups, as a bot with the newest engine trades them. */
export const setsOf = (setups: readonly StrategySetup[]): ScoredSet[] =>
  setups.flatMap((setup) => {
    const parts = partsOfSetup(setup, null)
    if (parts === null || isOneStrategy(parts)) return []
    return {
      name: setup.name,
      parts: parts.map(({ version: { hash, rule }, market }) => ({
        hash,
        rule,
        market,
      })),
    }
  })

export const SCORED_SETS: readonly ScoredSet[] = setsOf(BEST_SETUPS)

const linePartsOf = ({ parts }: Pick<ScoredSet, "parts">): SetScorePart[] =>
  parts.map(({ hash, market }) => ({ hash, ...market }))
export const keyOfSet = (set: ScoredSet): string => setKey(linePartsOf(set))

/** A set whose test has to be made, each strategy with the dataset that it reads. */
export interface DueSet {
  key: string
  name: string
  parts: readonly (ScoredSetPart & SeenDataset)[]
}

/**
 * The sets that have to be tested, the longest waiting first. A set with a series that
 * has no saved day yet waits for it. Takes out the lines of sets that are not wanted any
 * more.
 */
export async function dueSets(
  store: DocumentStore,
  viewer: Viewer,
  sets: readonly ScoredSet[],
  /** By series. */
  datasets: ReadonlyMap<string, SeenDataset>,
  now: number
): Promise<DueSet[]> {
  const { value } = await setScoresDocument(viewer).load(store)
  const lines = value?.sets ?? {}
  const wanted = new Set(sets.map(keyOfSet))
  if (Object.keys(lines).some((key) => !wanted.has(key)))
    await saveSet(store, viewer, wanted, {})
  const testedTs = (key: string): number => lines[key]?.testedTs ?? 0
  return sets
    .flatMap((set) => {
      const parts = set.parts.flatMap((part) => {
        const read = datasets.get(part.market.series)
        return read
          ? { ...part, manifest: read.manifest, seenTs: read.seenTs }
          : []
      })
      return parts.length === set.parts.length
        ? { key: keyOfSet(set), name: set.name, parts }
        : []
    })
    .filter(({ key, parts }) =>
      isDue(lines[key] ?? null, parts, now, SET_SCORING)
    )
    .sort((a, b) => testedTs(a.key) - testedTs(b.key))
}

/** What a part reads: a ladder rule keeps a small part of a dataset, and the others share all of it. */
const readingOf = ({
  rule,
  manifest,
}: Pick<DueSet["parts"][number], "rule" | "manifest">): string =>
  `${manifest.info.id}${isLadder(rule) ? " hours" : ""}`

/**
 * Tests one set. All that it reads shares `maxMarkets`, so each part reaches equally far
 * back. Throws when a saved day cannot be read: the next run tries again.
 */
export async function testSet(
  store: DocumentStore,
  { parts }: DueSet,
  now: number,
  maxMarkets: number,
  signal: AbortSignal
): Promise<SetScore> {
  const readings = new Set(parts.map(readingOf)).size
  const newest = (manifest: ReadDays["manifest"]): ReadDays => ({
    store,
    manifest,
    maxMarkets: Math.floor(maxMarkets / readings),
    signal,
  })
  const contracts = new Map<string, MarketBars[]>()
  const found: Testable<TestMarket>[] = []
  for (const { rule, manifest } of parts) {
    if (isLadder(rule)) {
      found.push(await testableHours(rule, newest(manifest)))
      continue
    }
    const { id } = manifest.info
    const read = contracts.get(id) ?? (await marketsOf(newest(manifest)))
    contracts.set(id, read)
    found.push(testable(rule, read))
  }
  return {
    parts: linePartsOf({ parts }),
    testedTs: now,
    versions: Object.fromEntries(
      parts.map(({ manifest: { info } }) => [info.id, info.version])
    ),
    scoring: SET_SCORING,
    ...resultOf(parts, found),
  }
}

/**
 * What the set made, or in plain words why nobody can say. As in the test of one
 * strategy every day counts, and the days carry no list of news.
 */
function resultOf(
  parts: DueSet["parts"],
  /** In the order of the parts. */
  found: readonly Testable<TestMarket>[]
) {
  try {
    const { from, to, days, joined, account } = runSetBacktest({
      parts: parts.map(({ rule, market, manifest: { info } }, at) => {
        const { series, share, grows } = market
        const { markets = [], problem = null } = found[at] ?? {}
        const cannot =
          problem ?? backtestProblem(rule, markets, DEFAULT_ACCOUNT)
        if (cannot !== null)
          throw new Error(
            `On ${coinOfTicker(series)?.name ?? series}: ${cannot}`
          )
        return {
          rule,
          share,
          ...(grows && { grows }),
          dataset: { id: info.id, version: info.version, lockedFrom: Infinity },
          markets,
        }
      }),
      reaction: BOT_REACTION,
      locked: false,
      account: DEFAULT_ACCOUNT,
    })
    return { from, through: to, days, joined, account: runMoneyOf(account) }
  } catch (error) {
    // The same days would throw again, so it waits for a new one like any other.
    return { problem: sentenceOf(error) }
  }
}

/** Adds these lines to the document of the sets and takes out those of sets that are not wanted any more. A damaged one is written anew. */
export const saveSet = (
  store: DocumentStore,
  viewer: Viewer,
  wanted: ReadonlySet<string>,
  lines: Record<string, SetScore>
): Promise<void> =>
  updateDocument(store, setScoresDocument(viewer), (saved) => ({
    sets: {
      ...Object.fromEntries(
        Object.entries(saved?.sets ?? {}).filter(([key]) => wanted.has(key))
      ),
      ...lines,
    },
  }))
