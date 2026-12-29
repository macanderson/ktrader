/**
 * What each strategy did when a bot traded it. A run belongs to the version whose rule
 * it traded, whatever the size, so runs from before the version had a name count too.
 */
import {
  mergeTallies,
  tradeOf,
  tradeStats,
  type TradeStats,
  type TradeTally,
} from "../records/bot-trades"
import type { Rule } from "../rule"
import { parseRule } from "../rules/schema"
import { bodyHash } from "./catalog"

export interface StrategyRun {
  id: string
  rule: Rule
  startedTs: number
}

export interface RunsOfStrategy {
  /** `bodyHash` of the rule. */
  hash: string
  rule: Rule
  /** How many runs traded it, and the newest of them. */
  runs: number
  newestRun: string
  newestTs: number
  stats: TradeStats
}

const DAY = 86_400_000

/** How often a strategy trades. Null while nothing was followed. */
export const tradesADay = (
  trades: number,
  from: number,
  through: number
): number | null => (through > from ? (trades * DAY) / (through - from) : null)

/** One entry for every rule that was traded, the one of the newest run first. Runs whose rule cannot be read are left out. */
export function runsByStrategy(
  runs: readonly StrategyRun[],
  tallies: readonly (TradeTally & { runId: string })[]
): RunsOfStrategy[] {
  const groups = new Map<string, StrategyRun[]>()
  for (const run of runs) {
    if (!parseRule(run.rule).ok) continue
    const hash = bodyHash(run.rule)
    groups.set(hash, [...(groups.get(hash) ?? []), run])
  }
  return [...groups]
    .flatMap(([hash, group]) => {
      const [newest] = group.sort((a, b) => b.startedTs - a.startedTs)
      if (!newest) return []
      const ids = new Set(group.map(({ id }) => id))
      const trades = mergeTallies(
        tallies.filter(({ runId }) => ids.has(runId))
      ).map(tradeOf)
      return {
        hash,
        rule: newest.rule,
        runs: group.length,
        newestRun: newest.id,
        newestTs: newest.startedTs,
        stats: tradeStats(trades),
      }
    })
    .sort((a, b) => b.newestTs - a.newestTs)
}
