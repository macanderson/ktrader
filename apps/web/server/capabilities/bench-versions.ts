/** Every strategy version that the bench has a row for (`bench-legs.ts`): those of the code, and those of the Lab's store beside them. */
import type { Rule } from "@ktrader/core"
import type { BenchGivenUp } from "@ktrader/core/bench/leg-state"
import type { BenchSource } from "@ktrader/core/bench/states"
import type { StrategyRecord } from "@ktrader/core/strategy/record"
import { listStrategies, NO_STRATEGY_STORE } from "@ktrader/db"

import type { BotTools } from "../../app/api/bot/service"
import type { StrategyRow } from "../../app/strategies/load"
import { logError } from "../log"

/** A rule with what is known of it whatever the series. */
export interface NamedRule {
  /** As the Strategies page names it. Null for a rule that has no page there. */
  ref: StrategyRow["ref"] | null
  /** "learned-odds@2". Null for a rule that is no version. */
  version: string | null
  name: string
  rule: Rule | null
  /** The experiment that its strategy came from, as the Lab's store has it. */
  experiment: string | null
  givenUp: BenchGivenUp | null
}

const STORE_PROBLEM =
  "The strategies of the Lab could not be read, so it is not said which versions were withdrawn or given up. Load the page again in a minute."

/** The strategies of the Lab's store. None without a database: the catalog is in the code. */
export async function readStored({
  openDb,
  viewer,
}: Pick<BotTools, "openDb" | "viewer">): Promise<{
  stored: StrategyRecord[]
  unread: BenchSource[]
  problems: string[]
}> {
  try {
    const db = await openDb()
    const found = db && (await listStrategies(db, viewer))
    const stored = found === null || found === NO_STRATEGY_STORE ? [] : found
    return { stored, unread: [], problems: [] }
  } catch (error) {
    logError("reading the strategies of the Lab for the bench", error)
    return { stored: [], unread: ["versions"], problems: [STORE_PROBLEM] }
  }
}

const VERSION = "version:"

const DELETED: BenchGivenUp = { how: "deleted", why: null }

/** A rule that is no version, as the Strategies page has it. */
export const unversioned = (
  row: StrategyRow | undefined,
  rule: Rule | null
): NamedRule => ({
  ref: row?.ref ?? null,
  version: null,
  name: row?.title ?? "A rule of your own",
  rule: row?.rule ?? rule,
  experiment: null,
  givenUp: row?.isDeleted ? DELETED : null,
})

/**
 * Every version by the hash of its rule: those of the code, and then those that the store has
 * beside them. Where the two hold another rule under one id, bots trade that of the code
 * (docs/agent.md, "Strategies in the store"), so the store's word is about that one.
 */
export function versionsOf(
  rows: ReadonlyMap<string, StrategyRow>,
  stored: readonly StrategyRecord[]
): Map<string, NamedRule> {
  const found = new Map<string, NamedRule>()
  for (const [hash, row] of rows)
    if (row.ref.startsWith(VERSION))
      found.set(hash, {
        ...unversioned(row, null),
        version: row.ref.slice(VERSION.length),
      })
  const inCode = new Map([...found].map(([hash, one]) => [one.version, hash]))
  for (const { name: strategy, versions, ...about } of stored) {
    const { retiredTs, retiredWhy, originExperimentId: experiment } = about
    for (const { id, n, name, contentHash, withdrawnTs } of versions) {
      const hash = inCode.get(id) ?? contentHash
      const known = found.get(hash) ?? {
        // One that only the store has is known to the pages by what a bot or a test did with it.
        ...unversioned(rows.get(hash), null),
        version: id,
        name: `${strategy} ${n.toString()}: ${name}`,
      }
      found.set(hash, {
        ...known,
        // Two strategies can hold one rule, and one of them can name no experiment.
        experiment: experiment ?? known.experiment,
        givenUp:
          withdrawnTs !== null
            ? { how: "withdrawn", why: null }
            : retiredTs !== null
              ? { how: "retired", why: retiredWhy }
              : known.givenUp,
      })
    }
  }
  return found
}
