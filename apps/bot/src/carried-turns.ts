/**
 * What a new run knows of the turns of the last one. A rule that buys in turns
 * (`takeTurn` in the core) counts its buys of a window in its memory and not by
 * what is held. A run that began inside a window with an empty memory would buy
 * that window again, as often as runs begin there.
 */
import type { Rule } from "@ktrader/core"
import { turnPause } from "@ktrader/core"
import { ruleKey, tickerOfRuleKey } from "@ktrader/core/plan-legs"
import { isSaleOrder } from "@ktrader/core/risk/order-machine"
import { marketKey } from "@ktrader/core/rules/ladder"
import { ruleHash } from "@ktrader/core/rules/schema"
import { NEW_RULE_STATE, sinceTurn } from "@ktrader/core/sim/rule-engine"
import type { RuleState } from "@ktrader/core/sim/rule-engine"

import { isOrderOf, legOfOrder } from "./legs"
import type { Books } from "./saved"

/** One rule of a run: a strategy of a set, or with a null id the only one. */
interface Leg {
  id: string | null
  rule: Rule
}

type Kept = Pick<Books, "rules" | "ledger" | "markets">

/**
 * The memories that the next run starts with: how often a rule that buys in
 * turns has bought a market, and until when it pauses there. A strategy of the
 * next run takes over from the one of its name when that had the same rule, and
 * else from all that had it. A rule without turns counts what it finds held, so
 * it starts over.
 *
 * @param last The run before. Null for the first one.
 * @param next The strategies of the run that starts.
 */
export function carriedTurns(
  books: Kept,
  last: Books["run"],
  next: readonly Leg[]
): Record<string, RuleState> {
  if (last === null) return {}
  const before: readonly Leg[] = last.legs ?? [{ id: null, rule: last.rule }]
  const inTurns = before.filter(({ rule }) => rule.every !== undefined)
  const carried: Record<string, RuleState> = {}
  for (const { id, rule } of next) {
    const same = ruleHash(rule)
    const alike = inTurns.filter((leg) => ruleHash(leg.rule) === same)
    const named = alike.filter((leg) => leg.id === id)
    for (const leg of named.length > 0 ? named : alike)
      for (const [memory, state] of Object.entries(books.rules)) {
        const market = tickerOfRuleKey(memory)
        if (ruleKey(leg.id, market) !== memory) continue
        const found = counted(books, last.id, leg, market, state)
        const key = ruleKey(id, market)
        const soFar = carried[key] ?? NEW_RULE_STATE
        carried[key] = {
          ...NEW_RULE_STATE,
          entries: Math.max(soFar.entries, found.entries),
          pausedUntil: Math.max(soFar.pausedUntil, found.pausedUntil),
        }
      }
  }
  return carried
}

/**
 * The memory with a turn that bid first counted. Such a turn counts once its
 * orders are over (`afterBid` in the core), and its run can end before that.
 */
function counted(
  { ledger, markets }: Kept,
  runId: string,
  { id, rule }: Leg,
  market: string,
  state: RuleState
): Pick<RuleState, "entries" | "pausedUntil"> {
  const { attempt } = state
  const { every } = rule
  if (attempt?.from === undefined || every === undefined) return state
  const set = id === null ? undefined : [{ id }]
  for (const { order, isSale } of Object.values(ledger)) {
    if (order.filledQty === 0 || order.createdTs < attempt.ts) continue
    if (isSaleOrder({ order, isSale })) continue
    if (!isOrderOf(runId, order.clientId)) continue
    if (legOfOrder({ id: runId, legs: set }, order) !== id) continue
    const spec = markets[order.ticker]
    if (!spec || marketKey(rule, spec) !== market) continue
    const turn = attempt.ts - sinceTurn(every * 1_000, spec.closeTs, attempt.ts)
    return {
      entries: state.entries + 1,
      pausedUntil: turn + turnPause(every, rule.cooldown) * 1_000,
    }
  }
  return state
}
