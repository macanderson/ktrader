/**
 * The versions of a strategy.
 *
 * A version is never edited. Another body is another version, so whoever follows a
 * strategy can say exactly what their bot trades, and a track record belongs to
 * exactly one body.
 */
import type { Rule } from "../rule"
import type { StrategyBody } from "./body"
import { contentHash } from "./canonical"

/**
 * What the engine can do, as a number. It goes up by one when a body can ask for
 * something that an older engine would leave out.
 *
 * 2: an order that buys at once can pay up to the edge (`order.upTo`).
 * 3: an order can wait at the best bid first (`order.bidFirst`).
 */
export const ENGINE_VERSION = 3

/**
 * The lowest engine that trades these settings as they are written. An older one
 * refuses a rule with a field it does not know, and would trade a body as if the
 * field were not there. So ask this before a bot gets a rule or a body.
 */
export function engineNeeded({ order }: Pick<Rule, "order">): number {
  if (order.kind !== "take") return 1
  if (order.bidFirst !== undefined) return 3
  return order.upTo === undefined ? 1 : 2
}

export interface StrategyVersion {
  /** Names this version everywhere: on bots, orders, fills and results. */
  id: string
  /** The same for all versions of one strategy. */
  strategyId: string
  /** Counts from 1. */
  n: number
  /** The shape in which the body is stored. */
  schemaVersion: number
  /** `contentHash` of the body as it is stored. */
  contentHash: string
  contractTypeId: string
  /** An engine with a lower `ENGINE_VERSION` must not trade this version. */
  minEngineVersion: number
  /** Null while it is a draft. Set once. */
  publishedTs: number | null
  /** From then on nobody new gets it. Set once. */
  withdrawnTs: number | null
}

export type NextVersion =
  { ok: true; version: StrategyVersion } | { ok: false; problem: string }

/** The first version of a new strategy, not published yet. */
export const firstVersion = (
  strategyId: string,
  body: StrategyBody
): StrategyVersion => draft(strategyId, 1, body)

/**
 * The version after `previous`, the newest one of its strategy. It is not published yet.
 * To go back to an older version, point the channel at it: that makes no new one.
 */
export function nextVersion(
  previous: StrategyVersion,
  body: StrategyBody
): NextVersion {
  if (body.contractTypeId !== previous.contractTypeId)
    return {
      ok: false,
      problem: `This strategy trades ${previous.contractTypeId}. One for ${body.contractTypeId} is a strategy of its own.`,
    }
  const version = draft(previous.strategyId, previous.n + 1, body)
  return version.contentHash === previous.contentHash
    ? {
        ok: false,
        problem: `Nothing has changed since version ${previous.n}.`,
      }
    : { ok: true, version }
}

const draft = (
  strategyId: string,
  n: number,
  body: StrategyBody
): StrategyVersion => ({
  id: `${strategyId}@${n}`,
  strategyId,
  n,
  schemaVersion: body.schemaVersion,
  contentHash: contentHash(body),
  contractTypeId: body.contractTypeId,
  minEngineVersion: ENGINE_VERSION,
  publishedTs: null,
  withdrawnTs: null,
})
