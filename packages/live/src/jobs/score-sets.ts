/**
 * Tests the sets of strategies that a setup starts in one account
 * (`BEST_SETUPS`), as a bot trades them (`runSetBacktest`): the scores of its strategies
 * do not tell what a set makes. This is a part of the scores job: `score-strategies.ts`
 * runs it after the single strategies, under the same lease.
 *
 * A set is due by the same rule as a strategy (`isDue`), with all of its datasets in
 * place of one. `SET_DAYS` and `runSetBacktest` say which days are tested, and the line
 * says from when to when, and which strategies joined later.
 *
 * A change of a set gives it another key (`setKey`), so it is another line, and the line
 * of the old one is taken out.
 */
import type { MarketBars, Rule, TestMarket } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import {
  type AccountSettings,
  DEFAULT_ACCOUNT,
  runMoneyOf,
} from "@ktrader/core/account"
import { calendarOf } from "@ktrader/core/live/calendar"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import { isLadder } from "@ktrader/core/rules/ladder"
import { backtestProblem, runSetBacktest } from "@ktrader/core/sim/backtest"
import {
  BEST_SETUPS,
  setKey,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { updateDocument } from "@ktrader/db"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { partsOfSetup } from "@ktrader/kalshi/setup-parts"

import {
  SET_SCORING,
  type SetScore,
  type SetScorePart,
  setScoresDocument,
} from "../scores"
import { sentenceOf } from "./learn"
import {
  isDue,
  marketsOf,
  type SavedDays,
  type SeenDataset,
  testable,
  type Testable,
  testableHours,
} from "./score-days"

const DAY = 86_400_000
/**
 * Every setup is tested on the same newest days, so that their scores can be compared. So
 * a setup of one strategy has a test here too, beside the one of that strategy, which takes
 * all days. A set holds the days of all of its coins at once: a year of five series takes
 * about 1 GB at its peak (measured with a purchase in every window), in a function of 2 GB.
 * Rules that ask in every minute add 0.4 GB: `sim/day-book.ts` of the core keeps every ask.
 */
export const SET_DAYS = 365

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

const linePartsOf = ({ parts }: Pick<ScoredSet, "parts">): SetScorePart[] =>
  parts.map(({ hash, market }) => ({ hash, ...market }))
export const keyOfSet = (set: ScoredSet): string => setKey(linePartsOf(set))

/**
 * The sets that these setups are, for a bot with the newest engine first. One with an older
 * engine trades older versions of a setup, and its card shows the test of those.
 */
export function setsOf(setups: readonly StrategySetup[]): ScoredSet[] {
  const found = new Map<string, ScoredSet>()
  for (let engine = ENGINE_VERSION; engine > 0; engine--)
    for (const setup of setups) {
      const parts = partsOfSetup(setup, { engine }) ?? []
      const set = {
        name: setup.name,
        parts: parts.map(({ version: { hash, rule }, market }) => ({
          hash,
          rule,
          market,
        })),
      }
      const key = keyOfSet(set)
      if (parts.length > 0 && !found.has(key)) found.set(key, set)
    }
  return [...found.values()]
}

export const SCORED_SETS: readonly ScoredSet[] = setsOf(BEST_SETUPS)

/** A set whose test has to be made, each strategy with the dataset that it reads. */
export interface DueSet {
  key: string
  name: string
  /** Whether it has a test of an older `SET_SCORING`. */
  isOutdated: boolean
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
      const key = keyOfSet(set)
      const { scoring = SET_SCORING } = lines[key] ?? {}
      const isOutdated = scoring !== SET_SCORING
      return parts.length === set.parts.length
        ? { key, name: set.name, isOutdated, parts }
        : []
    })
    .filter(({ key, parts }) =>
      isDue(lines[key] ?? null, parts, now, SET_SCORING)
    )
    .sort((a, b) => testedTs(a.key) - testedTs(b.key))
}

/**
 * Tests one set on the newest days of its first strategy, so many of them. Throws when a
 * saved day cannot be read: the next run tries again.
 *
 * @param offers What order books really offered (`../book-offers.ts`).
 */
export async function testSet(
  store: DocumentStore,
  { parts }: DueSet,
  now: number,
  newest: number,
  offers: AccountSettings["offers"],
  signal: AbortSignal
): Promise<SetScore> {
  const since = (parts[0]?.manifest.info.to ?? 0) - newest * DAY
  const contracts = new Map<string, MarketBars[]>()
  const found: Testable<TestMarket>[] = []
  for (const { rule, manifest } of parts) {
    const saved: SavedDays = { store, manifest, signal }
    const days = manifest.shards.filter(({ to }) => to > since)
    if (isLadder(rule)) {
      found.push(await testableHours(rule, saved, days))
      continue
    }
    const { id } = manifest.info
    const read = contracts.get(id) ?? (await marketsOf(saved, days))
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
    ...resultOf(parts, found, { ...DEFAULT_ACCOUNT, offers }),
  }
}

/**
 * What the set made, or in plain words why nobody can say. As in the test of one
 * strategy every day counts, and a day that knows its news has its calendar.
 */
function resultOf(
  parts: DueSet["parts"],
  /** In the order of the parts. */
  found: readonly Testable<TestMarket>[],
  money: AccountSettings
) {
  try {
    const { from, to, days, joined, account } = runSetBacktest({
      parts: parts.map(({ rule, market, manifest: { info, shards } }, at) => {
        const { series, share, grows } = market
        const { markets = [], problem = null } = found[at] ?? {}
        const cannot = problem ?? backtestProblem(rule, markets, money)
        const coin = coinOfTicker(series)?.name ?? series
        const where = isLadder(rule) ? `${coin} (hourly levels)` : coin
        if (cannot !== null) throw new Error(`On ${where}: ${cannot}`)
        return {
          rule,
          share,
          ...(grows && { grows }),
          dataset: { id: info.id, version: info.version, lockedFrom: Infinity },
          markets,
          calendar: calendarOf(shards),
        }
      }),
      reaction: BOT_REACTION,
      locked: false,
      account: money,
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
