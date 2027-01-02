/**
 * The bench of strategies: every leg with its state, its evidence and what it still needs.
 * `bench_read` for an agent and `/lab/bench` for the owner, both with `strategyBenchOf`, so
 * they tell the same but for what the seal keeps from an agent. It only reads: the rule for
 * the state is `@ktrader/core/bench/leg-state`, what is known of a leg comes from
 * `bench-legs.ts`, and nothing acts on the answer.
 *
 * The state is worked out each time and never stored. Since when a leg has it, and the last moves,
 * come from the log that a job writes once an hour (`bench-moves.ts`).
 */
import type { BacktestStats } from "@ktrader/core"
import { type BenchBot, benchBotNote } from "@ktrader/core/bench/bots"
import {
  type BenchFact,
  benchLegState,
  type BenchNeed,
} from "@ktrader/core/bench/leg-state"
import { sharePercent, stakePercent } from "@ktrader/core/bench/stake"
import type { BenchSource, BenchState } from "@ktrader/core/bench/states"
import {
  type BenchArrived,
  type BenchTotals,
  benchTotals,
  furthestFirst,
} from "@ktrader/core/bench/totals"
import { listLabRecords, NO_EXPERIMENT_REGISTRY } from "@ktrader/db"
import { sealedNote } from "@ktrader/live/jobs/seal"

import type { BotTools } from "../../app/api/bot/service"
import type { BotSide } from "../../app/bot/side"
import { marketName } from "../../app/strategies/markets"
import { logError } from "../log"
import { benchLegsOf, type BenchExpected, type FoundLeg } from "./bench-legs"
import {
  type BenchLog,
  type BenchMoveTold,
  type BenchSinceTold,
  readBenchLog,
} from "./bench-moves"
import { type Reader, yes } from "./handler"
import { inCents } from "./plain"

/** What one contract made on average. Cents have two decimals. */
export interface BenchMade {
  trades: number
  days: number
  centsAContractAfterFees: number
  /** How far chance can move that, 95 times out of 100. Null before the second day: one day does not say. */
  plusOrMinusCents: number | null
}

export interface BenchBotTold extends Pick<
  BenchBot,
  "id" | "name" | "isOn" | "isRunning"
> {
  money: BotSide
  /** Of a whole stake, as the bot last said. Null while it does not say. */
  stakePercent: number | null
  stakeBeganAtPercent: number
  whyTheStake: string | null
  /** Why nobody can count on it trading now, such as no report for long. Null when it does, and when it is off. */
  note: string | null
}

export interface BenchLegTold extends BenchSinceTold {
  /** The name that `strategy_read` takes. Null for a rule that it does not know. */
  ref: string | null
  /** "learned-odds@2". Null for a rule that is no version. */
  version: string | null
  name: string
  /** Null for a version that is on no series yet. */
  series: string | null
  /** What a person calls them: "Ethereum". */
  contracts: string | null
  state: BenchState
  because: BenchFact
  also: BenchFact[]
  needs: BenchNeed[]
  bots: BenchBotTold[]
  /** What its test makes one expect. Null when no test of it had a trade there. */
  expected:
    | (BenchMade & { from: BenchExpected["from"]; tradesADay: number | null })
    | null
  /** What bots made with it. Null where none of their trades was read. While `unread` names the trades, some may be missing from it. */
  arrived: Record<BotSide, BenchMade | null>
}

export interface StrategyBench {
  /** What an agent may not see, in words. Left out when nothing is kept. */
  sealed?: string
  problems: string[]
  /** What could not be read, or not all of it. Every count and need that rests on it is null, and the state of a leg says what it leaves open. */
  unread: BenchSource[]
  /** Experiments have no version and no series, so they are no leg. Null when they could not be counted. */
  experiments: { planned: number; running: number } | null
  /** Of every leg, whatever was asked for. */
  totals: BenchTotals
  /** Every series with a leg. */
  series: string[]
  /** How many of the legs that were read fit what was asked for. `legs` has the first of them. */
  found: number
  legs: BenchLegTold[]
  /** The last ten into or out of the state and on the series that were asked for. Null: `movesNote`. */
  moves: BenchMoveTold[] | null
  movesNote: string | null
}

export interface BenchAsked {
  state: BenchState | null
  series: string | null
  most: number
}

const madeOf = ({ trades, days, net, margin }: BacktestStats): BenchMade => ({
  trades,
  days,
  centsAContractAfterFees: inCents(Math.round(net)),
  plusOrMinusCents: days < 2 ? null : inCents(Math.round(margin)),
})

const arrivedOf = (each: BacktestStats | null): BenchArrived | null =>
  each && each.trades > 0
    ? {
        ...{ trades: each.trades, days: each.days },
        ...{ net: each.net, margin: each.margin },
      }
    : null

const botTold = (bot: BenchBot): BenchBotTold => {
  const { id, name, side, isOn, isRunning, stake } = bot
  return {
    ...{ id, name, money: side, isOn, isRunning },
    stakePercent: stakePercent(stake),
    stakeBeganAtPercent: sharePercent(stake.began),
    whyTheStake: stake.why,
    note: benchBotNote(bot),
  }
}

const legTold = (leg: Judged, { sinceOf }: BenchLog): BenchLegTold => {
  const { ref, version, name, rule, series, evidence, expected, standing } = leg
  return {
    ...{ ref, version, name, series },
    contracts: series === null ? null : marketName(series, rule),
    ...standing,
    ...sinceOf(leg, standing.state),
    bots: evidence.bots.map(botTold),
    expected: expected && {
      ...madeOf(expected.each),
      from: expected.from,
      tradesADay: expected.tradesADay,
    },
    arrived: {
      paper: leg.arrived.paper && madeOf(leg.arrived.paper),
      real: leg.arrived.real && madeOf(leg.arrived.real),
    },
  }
}

interface Judged extends FoundLeg {
  standing: ReturnType<typeof benchLegState>
}

const EXPERIMENTS_PROBLEM =
  "The experiments could not be counted. Load the page again in a minute."

/** Counted as the Lab counts them (`labOverview`): a line of the old record that belongs to a study is none. */
async function openExperiments(
  { openDb, viewer }: Pick<BotTools, "openDb" | "viewer">,
  problems: string[]
): Promise<StrategyBench["experiments"]> {
  try {
    const db = await openDb()
    const records = db && (await listLabRecords(db, viewer))
    if (records === null || records === NO_EXPERIMENT_REGISTRY) return null
    const count = (status: "planned" | "running"): number =>
      records.filter(
        ({ experiment }) =>
          experiment.status === status &&
          experiment.imported?.partOf === undefined
      ).length
    return { planned: count("planned"), running: count("running") }
  } catch (error) {
    logError("counting the experiments for the bench", error)
    problems.push(EXPERIMENTS_PROBLEM)
    return null
  }
}

/** @param bots The tools of the two bots from before the list, both of one owner. */
export async function strategyBenchOf(
  bots: Record<BotSide, BotTools>,
  { state, series, most }: BenchAsked
): Promise<StrategyBench> {
  const uncounted: string[] = []
  const [found, experiments] = await Promise.all([
    benchLegsOf(bots),
    openExperiments(bots.paper, uncounted),
  ])
  const all = found.legs.map((leg): Judged => ({
    ...leg,
    standing: benchLegState(leg.evidence, found.unread),
  }))
  const log = await readBenchLog(bots.paper, found.listed, found.legs, {
    ...{ state, series },
  })
  const asked = all.filter(
    (leg) =>
      (state === null || leg.standing.state === state) &&
      (series === null || leg.series === series)
  )
  return {
    ...(bots.paper.caller === "agent" ? sealedNote() : {}),
    problems: [...found.problems, ...uncounted],
    unread: found.unread,
    experiments,
    totals: benchTotals(
      all.map(({ standing, arrived }) => ({
        state: standing.state,
        arrived: {
          paper: arrivedOf(arrived.paper),
          real: arrivedOf(arrived.real),
        },
      })),
      found.unread
    ),
    series: [...new Set(all.flatMap((leg) => leg.series ?? []))].sort(),
    found: asked.length,
    legs: furthestFirst(
      asked.map((leg) => ({ state: leg.standing.state, leg }))
    )
      .slice(0, most)
      .map(({ leg }) => legTold(leg, log)),
    ...{ moves: log.moves, movesNote: log.movesNote },
  }
}

export const readStrategyBench: Reader<"bench_read"> = async (
  asked,
  { tools }
) => {
  const [paper, real] = await Promise.all([
    tools.bot("paper"),
    tools.bot("real"),
  ])
  return yes(await strategyBenchOf({ paper, real }, asked))
}
