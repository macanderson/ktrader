/**
 * How the Strategies page and the commands name a strategy:
 *
 * - `version:learned-odds@2` is a version of the catalog,
 * - `saved:<id>` is a rule that the owner saved on the Backtest page,
 * - `run:<id>` is the rule that a run of one of the bots traded.
 *
 * The server looks the rule up by this name, so a page never sends a rule.
 */
import type { Rule } from "@ktrader/core"
import { parseRule } from "@ktrader/core/rules/schema"
import { findVersion } from "@ktrader/core/strategy/catalog"
import type { Db, Viewer } from "@ktrader/db"
import { getRun, listRules } from "@ktrader/db"

export type StrategyRef = `${"version" | "saved" | "run"}:${string}`

/** Ids are short. Anything longer was not written by the page. */
const LONGEST = 200

export const isStrategyRef = (value: unknown): value is StrategyRef =>
  typeof value === "string" &&
  value.length <= LONGEST &&
  /^(?:version|saved|run):[^\s]+$/.test(value)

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
  return (await getRun(db, viewer, id))?.plan.rule ?? null
}
