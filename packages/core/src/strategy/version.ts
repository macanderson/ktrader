/**
 * The versions of a strategy.
 *
 * A version is never edited. Another body is another version, so whoever follows a
 * strategy can say exactly what their bot trades, and a track record belongs to
 * exactly one body.
 */
import type { Rule, Sizing } from "../rule"
import { kellyMoney } from "../rules/size"
import type { StrategyBody } from "./body"
import { contentHash } from "./canonical"

/**
 * What the engine can do, as a number. It goes up by one when a body can ask for
 * something that an older engine would leave out.
 *
 * 2: an order that buys at once can pay up to the edge (`order.upTo`).
 * 3: an order can wait at the best bid first (`order.bidFirst`).
 * 4: how much a rule buys, and how often, ends only where counting does
 *    (`rules/schema.ts`). The engines before it stop at `isSizeOfEngine3` and at
 *    `MOST_BUYS_OF_ENGINE_3`.
 * 5: the odds can come from the numbers that are learned again each night
 *    (`entry.numbers`).
 * 6: a rule can trade all strikes of an hour as one market (`"ladder"` in `RuleMarket`).
 * 7: the first bid of an order can stand one price step below the offer (`order.bidAt`),
 *    and a rule can leave the larger edges to another one (`entry.maxEdge`).
 * 8: a turn can wait until the odds have the minute that ends with it
 *    (`entry.waitsForMinute`).
 * 9: a rule can sell everything once the bid is at a line or below it (`exit.stopLine`),
 *    also a rule that buys in turns.
 * 10: a rule can say how often it decides: in its turns, or at every change (`pace`).
 * 11: the odds can come from a package of contract types, by one version of its model
 *    (`entry.numbers` "package" and `entry.modelVersion`).
 * 12: the odds can come from a model over variables, named by its hash
 *    (`entry.numbers` "variables" and `entry.modelVersion`), and the Kelly stake of a
 *    rule of any kind can go by such a model alone (`stakeModelVersion`).
 *
 * This code says 11 although `engineNeeded` knows 12: nothing here scores a model over
 * variables yet, so every bot, one of this code too, refuses those rules. The change that
 * fills `MarketView.stakeOdds` and the odds of such a model raises it to 12.
 */
export const ENGINE_VERSION = 11

/** What engines 1 to 3 can read. Never change these numbers: they are in the code of bots that run. */
const MOST_BUYS_OF_ENGINE_3 = 100
function isSizeOfEngine3(size: Sizing): boolean {
  switch (size.kind) {
    case "contracts":
      return size.contracts <= 10_000
    case "dollars":
      return size.dollars <= 10_000
    case "kelly": {
      const { bankroll, cap } = kellyMoney(size)
      const { fraction } = size
      return (
        fraction >= 0.01 &&
        fraction <= 1 &&
        bankroll <= 10_000 &&
        (cap === null || cap <= 10_000)
      )
    }
  }
}

/** What decides which engine a rule needs. The body of a strategy version has no size. */
type Asks = Pick<Rule, "entry" | "order"> &
  Partial<
    Pick<
      Rule,
      "market" | "maxEntries" | "size" | "exit" | "pace" | "stakeModelVersion"
    >
  >

/**
 * The lowest engine that trades these settings as they are written. An older one
 * refuses a rule with a field or a number that it does not know, and cannot read any
 * of its commands while such a rule is in them. A body it would trade as if the field
 * were not there. So the web app asks `engineGap` before a bot gets a rule and before
 * it is started on one.
 */
export function engineNeeded({
  market,
  entry,
  order,
  maxEntries = 1,
  size,
  exit,
  pace,
  stakeModelVersion,
}: Asks): number {
  if (stakeModelVersion !== undefined) return 12
  if (entry.kind === "edge" && entry.numbers === "variables") return 12
  if (entry.kind === "edge" && entry.numbers === "package") return 11
  if (pace !== undefined) return 10
  if (exit?.stopLine !== undefined) return 9
  if (entry.kind === "edge" && entry.waitsForMinute !== undefined) return 8
  if (order.kind === "take" && order.bidAt !== undefined) return 7
  if (entry.kind === "edge" && entry.maxEdge !== undefined) return 7
  if (market === "ladder") return 6
  if (entry.kind === "edge" && entry.numbers !== undefined) return 5
  if (maxEntries > MOST_BUYS_OF_ENGINE_3) return 4
  if (size !== undefined && !isSizeOfEngine3(size)) return 4
  if (order.kind !== "take") return 1
  if (order.bidFirst !== undefined) return 3
  return order.upTo === undefined ? 1 : 2
}

/** The engine of a bot that does not say which one it has: it is from before there was a second one. */
const FIRST_ENGINE = 1

/** The engine that `rule` needs, and the older one that the bot has. */
export interface EngineGap {
  needed: number
  has: number
}

/**
 * What stands between a bot and `rule`. Null when the bot's engine is the one that
 * the rule needs or a newer one, and while no bot has reported: then nobody has to
 * read the rule yet. A bot says which engine it has in its status (`engine`).
 */
export function engineGap(
  status: { engine?: number } | null,
  rule: Asks
): EngineGap | null {
  if (status === null) return null
  const { engine } = status
  // The status is a document, so the number is checked like anything else that was read.
  const has =
    typeof engine === "number" && Number.isInteger(engine)
      ? engine
      : FIRST_ENGINE
  const needed = engineNeeded(rule)
  return has >= needed ? null : { needed, has }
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
  minEngineVersion: engineNeeded(body),
  publishedTs: null,
  withdrawnTs: null,
})
