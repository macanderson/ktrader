/**
 * What is stored about every leg of the bench: a strategy version on one series of contracts.
 * `bench.ts` works out the state of each and answers with it.
 *
 * A leg is there when a bot has it in its plan or in its run, when the judge of the candidates
 * has it, or when a bot ever traded it. A version of the catalog or of the Lab without any
 * leg stands there once, without a series: its tests alone name every series that it could
 * trade, and make no leg.
 *
 * What arrived is from the trades of every bot on a side (`readEverything`) and not from the
 * stored track (`@ktrader/live/track`): that one is written for the two bots from before the
 * list alone, and most legs are on a bot of their own.
 *
 * In this order: the bots, the judge, the versions, and `benchLegsOf`, which puts them together.
 */
import type { BacktestStats, Rule } from "@ktrader/core"
import type {
  BenchBot,
  BenchCandidate,
  BenchEvidence,
  BenchGivenUp,
} from "@ktrader/core/bench/leg-state"
import { benchStakeOf } from "@ktrader/core/bench/stake"
import { inUse, isOldBot, OLD_BOTS } from "@ktrader/core/bots/list"
import type { ListedBot } from "@ktrader/core/bots/list"
import { legsOf } from "@ktrader/core/plan-legs"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import type { StrategyRecord } from "@ktrader/core/strategy/record"
import { listStrategies, NO_STRATEGY_STORE, readBotList } from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import {
  type CandidateTestTold,
  readCandidatesStanding,
} from "@ktrader/live/candidate-standing"
import { SEALED_WORDS, sealedAfter } from "@ktrader/live/jobs/seal"

import type { BotTools } from "../../app/api/bot/service"
import { readOne } from "../../app/api/bots/list"
import type { BotReading } from "../../app/bot/api"
import { isPlanUnknown } from "../../app/bot/reading"
import type { BotSide } from "../../app/bot/side"
import { hashOf } from "../../app/strategies/hash"
import { assignedPlan } from "../../app/strategies/held"
import {
  onDutyOf,
  readEverything,
  runningStatus,
  type StrategyRow,
} from "../../app/strategies/load"
import { logError } from "../log"
import { ruleOf } from "./candidates-read"

/** What a test makes one expect of a leg. */
export interface BenchExpected {
  /** The nightly test of a dataset, or the replay that follows a version day by day. */
  from: "nightly_test" | "followed_days"
  each: BacktestStats
  tradesADay: number | null
}

export interface FoundLeg {
  /** As the Strategies page names it. Null for a rule that has no page there. */
  ref: StrategyRow["ref"] | null
  /** "learned-odds@2". Null for a rule that is no version. */
  version: string | null
  name: string
  rule: Rule | null
  /** Null for a version without a leg. */
  series: string | null
  evidence: BenchEvidence
  expected: BenchExpected | null
  arrived: Record<BotSide, BacktestStats | null>
}

/** A rule by its `bodyHash`, with what is known of it whatever the series. */
type Named = Pick<FoundLeg, "ref" | "version" | "name" | "rule"> & {
  givenUp: BenchGivenUp | null
}

interface OnSeries {
  hash: string
  series: string
  /** The rule, where whoever names it has it. */
  rule: Rule | null
}
type OfBot = OnSeries & { bot: BenchBot }
type OfJudge = OnSeries & { candidate: BenchCandidate }

const LIST_PROBLEM =
  "The list of bots could not be read, so only the two bots from before the list are counted here. Load the page again in a minute."
const STORE_PROBLEM =
  "The strategies of the Lab could not be read, so it is not said which versions were withdrawn or given up. Load the page again in a minute."
const JUDGE_PROBLEM =
  "The list of the judge could not be read, so no candidate is shown. Load the page again in a minute."

/* Bots */

/** A strategy of a bot on one series, with where its stake stands. */
function benchBotOf(
  bot: ListedBot,
  reading: BotReading,
  one: Omit<OnSeries, "rule"> & { isRunning: boolean }
): OfBot {
  const plan = assignedPlan(reading)
  const status = runningStatus(reading)
  const isIt = ({ series }: PlanMarket): boolean => series === one.series
  const planned = (plan ? legsOf(plan, DEFAULT_SERIES) : []).find(
    ({ rule, markets }) => hashOf(rule) === one.hash && markets.some(isIt)
  )
  const running = status?.legs?.find(
    ({ strategy, markets }) => strategy === one.hash && markets.some(isIt)
  )
  const market = (planned ?? running)?.markets.find(isIt) ?? {
    series: one.series,
    share: 1,
  }
  const told = !one.isRunning
    ? null
    : status?.legs
      ? (running ?? null)
      : // A run of one rule trades it with the whole stake.
        { markets: [market], edge: status?.edge }
  return {
    hash: one.hash,
    series: one.series,
    rule: planned?.rule ?? null,
    bot: {
      ...{ id: bot.id, name: bot.name, side: bot.side },
      isOn: reading.permission.ok,
      isRunning: one.isRunning,
      stake: benchStakeOf(market, told),
    },
  }
}

async function readBotsOnLegs(
  tools: BotTools,
  problems: string[]
): Promise<OfBot[]> {
  const list = await readBotList(tools.store, tools.viewer).catch(
    (error: unknown) => {
      logError("reading the list of bots for the bench", error)
      problems.push(LIST_PROBLEM)
      return null
    }
  )
  const found = await Promise.all(
    inUse(list?.bots ?? OLD_BOTS).map(async (bot) => ({
      bot,
      reading: await readOne(tools, bot),
    }))
  )
  for (const { bot, reading } of found)
    // `readEverything` says it of the two bots from before the list.
    if (isPlanUnknown(reading) && !isOldBot(bot.id))
      problems.push(
        `The commands of the bot "${bot.name}" could not be read, so it is not known what it trades.`
      )
  return found.flatMap(({ bot, reading }) =>
    onDutyOf(reading).map((one) => benchBotOf(bot, reading, one))
  )
}

/* The judge */

/** The furthest first. A trial that ended says least. */
const FURTHEST: readonly BenchCandidate["standing"][] = [
  "earned",
  "running",
  "not_met",
  "withheld",
  "unknown",
  "ended",
]

function candidateOf(
  place: number,
  test: CandidateTestTold | null,
  isSealed: boolean,
  series: number
): BenchCandidate {
  const nothing = { place, wealth: null, needs: null }
  if (isSealed) return { ...nothing, standing: "withheld", why: SEALED_WORDS }
  if (test === null) return { ...nothing, standing: "unknown", why: null }
  const { state, wealth, needs, ended } = test
  // One trial is about all of its series at once, so it is no proof for one of them alone.
  const together =
    series > 1 ? `Its ${series.toString()} series are judged as one.` : null
  return {
    ...{ place, standing: state, wealth, needs },
    why: ended ? ended.inWords : together,
  }
}

async function readJudged(
  { store, caller }: Pick<BotTools, "store" | "caller">,
  problems: string[]
): Promise<OfJudge[]> {
  const read = await readCandidatesStanding(store).catch((error: unknown) => {
    logError("reading the candidates for the bench", error)
    problems.push(JUDGE_PROBLEM)
    return null
  })
  if (read === null) return []
  const { list, tests, problem } = read
  for (const one of [list.problem, problem])
    if (one !== null) problems.push(one)
  return list.entries.flatMap(({ place, body, series }, at) => {
    const rule = ruleOf(body)
    const hash = rule && hashOf(rule)
    if (hash === null) {
      problems.push(
        `The rule at place ${place.toString()} of the list of the judge cannot be read by this version of ktrader.`
      )
      return []
    }
    const isSealed = series.some((one) => sealedAfter(one, caller) < Infinity)
    const candidate = candidateOf(
      place,
      tests?.[at] ?? null,
      isSealed,
      series.length
    )
    return series.map((one) => ({ hash, series: one, rule, candidate }))
  })
}

/** Of several trials of one leg, the one that is furthest, and of those the newest. */
const furthestOf = (found: readonly OfJudge[]): BenchCandidate | null =>
  found
    .map(({ candidate }) => candidate)
    .sort(
      (a, b) =>
        FURTHEST.indexOf(a.standing) - FURTHEST.indexOf(b.standing) ||
        b.place - a.place
    )[0] ?? null

/* Versions */

/** The strategies of the Lab's store. None without a database: the catalog is in the code. */
async function readStored(
  { openDb, viewer }: Pick<BotTools, "openDb" | "viewer">,
  problems: string[]
): Promise<StrategyRecord[]> {
  try {
    const db = await openDb()
    const found = db && (await listStrategies(db, viewer))
    return found === null || found === NO_STRATEGY_STORE ? [] : found
  } catch (error) {
    logError("reading the strategies of the Lab for the bench", error)
    problems.push(STORE_PROBLEM)
    return []
  }
}

const VERSION = "version:"

/**
 * Every version by the hash of its rule: those of the code, and then those that the store has
 * beside them. Where the two hold another rule under one id, bots trade that of the code
 * (docs/agent.md, "Strategies in the store"), so the store's word is about that one.
 */
function versionsOf(
  rows: Iterable<[string, StrategyRow]>,
  stored: readonly StrategyRecord[]
): Map<string, Named> {
  const found = new Map<string, Named>()
  for (const [hash, { ref, title, rule, isDeleted }] of rows)
    if (ref.startsWith(VERSION))
      found.set(hash, {
        ...{ ref, name: title, rule, version: ref.slice(VERSION.length) },
        givenUp: isDeleted ? { how: "deleted", why: null } : null,
      })
  const inCode = new Map([...found].map(([hash, one]) => [one.version, hash]))
  for (const { name: strategy, retiredTs, retiredWhy, versions } of stored)
    for (const { id, n, name, contentHash, withdrawnTs } of versions) {
      const hash = inCode.get(id) ?? contentHash
      const known = found.get(hash)
      const givenUp: BenchGivenUp | null =
        withdrawnTs !== null
          ? { how: "withdrawn", why: null }
          : retiredTs !== null
            ? { how: "retired", why: retiredWhy }
            : (known?.givenUp ?? null)
      found.set(hash, {
        ...(known ?? {
          ...{ ref: null, version: id, rule: null },
          name: `${strategy} ${n.toString()}: ${name}`,
        }),
        givenUp,
      })
    }
  return found
}

/* Together */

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

/**
 * Every leg, those of the catalog first. What could not be read is in `problems`, and the
 * rest stands.
 *
 * @param bots The tools of the two bots from before the list, both of one owner. Whoever asks
 *   is their `caller`: an agent hears nothing of a trial on sealed markets.
 */
export async function benchLegsOf(
  bots: Record<BotSide, BotTools>
): Promise<{ legs: FoundLeg[]; problems: string[] }> {
  // A list for each, so that they stand in one order whoever answers first.
  const ofBots: string[] = []
  const ofJudge: string[] = []
  const ofStore: string[] = []
  const [everything, onBots, judged, stored] = await Promise.all([
    readEverything(bots),
    readBotsOnLegs(bots.paper, ofBots),
    readJudged(bots.paper, ofJudge),
    readStored(bots.paper, ofStore),
  ])
  const { byHash } = everything
  const versions = versionsOf(byHash, stored)
  const named = (hash: string, rule: Rule | null): Named => {
    const row = byHash.get(hash)
    return (
      versions.get(hash) ?? {
        ref: row?.ref ?? null,
        version: null,
        name: row?.title ?? "A rule of your own",
        rule: row?.rule ?? rule,
        givenUp: row?.isDeleted ? { how: "deleted", why: null } : null,
      }
    )
  }
  const tradedOn = (hash: string): string[] =>
    (byHash.get(hash)?.coins ?? []).flatMap(({ series, traded }) =>
      traded.paper || traded.real ? [series] : []
    )
  const hashes = new Set([
    ...versions.keys(),
    ...[...onBots, ...judged].map(({ hash }) => hash),
    ...byHash.keys(),
  ])
  const legs = [...hashes].flatMap((hash): FoundLeg[] => {
    const its = onBots.filter((one) => one.hash === hash)
    const trials = judged.filter((one) => one.hash === hash)
    const rule = [...its, ...trials].find((one) => one.rule)?.rule ?? null
    const { givenUp, ...about } = named(hash, rule)
    const row = byHash.get(hash)
    const there = [
      ...new Set([
        ...[...its, ...trials].map(({ series }) => series),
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
              series: null,
              evidence: { bots: [], candidate: null, givenUp },
              expected: null,
              arrived: { paper: null, real: null },
            },
          ]
    return there.map((series) => {
      const on = (one: OnSeries): boolean => one.series === series
      const traded = row?.coins.find((one) => one.series === series)?.traded
      return {
        ...about,
        series,
        evidence: {
          bots: its.filter(on).map(({ bot }) => bot),
          candidate: furthestOf(trials.filter(on)),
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
  // The same store that does not answer is asked more than once, and says it once.
  return {
    legs,
    problems: [
      ...new Set([...everything.problems, ...ofBots, ...ofJudge, ...ofStore]),
    ],
  }
}
