/**
 * Which bot and which strategy placed each order of a statement, by name. An order carries the
 * id of its run, and the run says the bot and what it traded (`packages/core/src/bots/run-id.ts`).
 * So the bot of an order is known also when its run was deleted since, and its strategy is not.
 */
import type { ListedBot } from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { legIdOf, legsOf } from "@ktrader/core/plan-legs"
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import { type Db, listRules, type Viewer } from "@ktrader/db"
import type { BookedRun } from "@ktrader/db/statement-rows"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import { hashOf } from "../strategies/hash"

/** What the two bots from before the list and the others put at the front of an order's id. */
const RUN_IN_ORDER = /^(m[0-9a-z]{8}(?:b[0-9a-z]{5})?)x?-/

/** The id of the run that an order with this name belongs to. Null for an order of another program. */
export const runInOrder = (clientId: string): string | null =>
  RUN_IN_ORDER.exec(clientId)?.[1] ?? null

/** What strategies are called, by `bodyHash`: those of the catalog, and the owner's own rules. */
export async function strategyNames(
  db: Db,
  viewer: Viewer
): Promise<(hash: string) => string> {
  const names = new Map<string, string>()
  for (const { rule, name } of await listRules(db, viewer)) {
    const hash = hashOf(rule)
    if (hash !== null) names.set(hash, name)
  }
  for (const version of STRATEGY_VERSIONS)
    names.set(version.hash, versionName(version))
  return (hash) => names.get(hash) ?? "A rule of your own"
}

/** Who placed an order, for a fill of a statement. */
export interface PlacedOrder {
  bot: string | null
  strategy: string | null
}

/** Says of each order of these runs which bot and strategy it was. */
export function placedOrders(
  runs: readonly BookedRun[],
  nameOf: (hash: string) => string
): (order: { runId: string; clientId: string; ticker: string }) => PlacedOrder {
  const known = new Map(runs.map((run) => [run.id, run]))
  return ({ runId, clientId, ticker }) => {
    const run = known.get(runId)
    const bot = botOfRun({
      id: runId,
      mode: runId.startsWith("m") ? "live" : "paper",
    })
    if (!run) return { bot, strategy: null }
    const leg = legIdOf(
      clientId.replace(`${runId}x-`, `${runId}-`),
      runId,
      ticker
    )
    const legs = legsOf(run.plan, DEFAULT_SERIES)
    const rule = (
      legs.find(({ id }) => id === leg) ??
      (legs.length === 1 ? legs[0] : undefined)
    )?.rule
    const hash = rule ? hashOf(rule) : null
    return { bot, strategy: hash === null ? null : nameOf(hash) }
  }
}

/** What a bot is called on a statement. */
export function botNamer(
  bots: readonly Pick<ListedBot, "id" | "name">[]
): (id: string) => string {
  const names = new Map(bots.map(({ id, name }) => [id, name]))
  return (id) => names.get(id) ?? `Bot ${id}`
}
