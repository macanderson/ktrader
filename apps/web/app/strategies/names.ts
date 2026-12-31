/**
 * How the Strategies page and the commands name a strategy:
 *
 * - `version:learned-odds@2` is a version of the catalog,
 * - `saved:<id>` is a rule that the owner saved on the Backtest page,
 * - `run:<id>` is the rule that a run of one of the bots traded, and `run:<id>/<leg>`
 *   is one strategy of a run that traded several,
 * - `trial:<id>` is the rule of a backtest, also one that nobody saved.
 *
 * The server looks the rule up by this name, so a page never sends a rule.
 */
import type { Rule } from "@ktrader/core"
import { legsOf } from "@ktrader/core/plan-legs"
import { parseRule } from "@ktrader/core/rules/schema"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import { runAndLeg } from "@ktrader/core/strategy/run-legs"
import type { Db, Viewer } from "@ktrader/db"
import { getRun, listRules, listTrials } from "@ktrader/db"

export type StrategyRef = `${"version" | "saved" | "run" | "trial"}:${string}`

/** Backtests that are looked through for a rule. */
export const NEWEST_TRIALS = 500

/** Ids are short. Anything longer was not written by the page. */
const LONGEST = 200

export const isStrategyRef = (value: unknown): value is StrategyRef =>
  typeof value === "string" &&
  value.length <= LONGEST &&
  /^(?:version|saved|run|trial):[^\s]+$/.test(value)

/** The rule behind a name. Null when there is none that can trade. Rejects when the database does not answer. */
export async function ruleOf(
  strategy: string,
  sources: { viewer: Viewer; openDb: () => Promise<Db | null> }
): Promise<Rule | null> {
  const rule = await findRule(strategy, sources)
  return rule !== null && parseRule(rule).ok ? rule : null
}

async function findRule(
  strategy: string,
  { viewer, openDb }: { viewer: Viewer; openDb: () => Promise<Db | null> }
): Promise<Rule | null> {
  const at = strategy.indexOf(":")
  const id = strategy.slice(at + 1)
  if (strategy.startsWith("version:")) return findVersion(id)?.rule ?? null
  const db = await openDb()
  if (!db) return null
  if (strategy.startsWith("saved:"))
    return (
      (await listRules(db, viewer)).find((one) => one.id === id)?.rule ?? null
    )
  if (strategy.startsWith("trial:"))
    return (
      (await listTrials(db, viewer, { limit: NEWEST_TRIALS })).rows.find(
        (one) => one.id === id
      )?.rule ?? null
    )
  const { runId, leg } = runAndLeg(id)
  const run = await getRun(db, viewer, runId)
  if (run === null) return null
  // The name of a run alone is its first strategy.
  const legs = legsOf(run.plan, {})
  return legs.find((one) => leg === null || one.id === leg)?.rule ?? null
}

/** Null for a rule from long ago that this version cannot read. */
export function hashOf(rule: Rule): string | null {
  try {
    return bodyHash(rule)
  } catch {
    return null
  }
}
