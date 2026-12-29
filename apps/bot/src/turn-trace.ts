/** Tells of every turn of a rule once: what was decided and why, or that the turn was missed. */
import type { MarketView, Rule } from "@ktrader/core"
import { turnPause } from "@ktrader/core/rule"
import type { EntrySizer } from "@ktrader/core/rules/signal"
import { judgeTurn, sinceTurn, TURN_MS } from "@ktrader/core/sim/rule-engine"
import type { RuleState } from "@ktrader/core/sim/rule-engine"
import {
  missedWords,
  pausedWords,
  turnWords,
  undecidedWords,
} from "@ktrader/core/sim/turn-words"

interface Seen {
  turn: number
  isTold: boolean
  /** Why it was not decided, going by the last look in time. */
  why: string
}

/** Markets that are remembered. Old ones are long closed. */
const MOST_MARKETS = 100
const NOT_SEEN = "The bot could not see the market at that moment."

export class TurnTracer {
  private readonly seen = new Map<string, Seen>()

  /** For a new run. */
  clear(): void {
    this.seen.clear()
  }

  /** What to say about this look, which brought the rule from `before` to `after`. Null most of the time. */
  look(
    rule: Rule,
    before: RuleState,
    after: RuleState,
    view: MarketView,
    sizeOf?: EntrySizer
  ): string | null {
    if (rule.every === undefined) return null
    const { spec, ts } = view
    const late = sinceTurn(rule.every * 1_000, spec.closeTs, ts)
    const turn = ts - late
    const note = (isTold: boolean, why = ""): void => {
      this.seen.delete(spec.ticker)
      this.seen.set(spec.ticker, { turn, isTold, why })
      const [oldest] = this.seen.keys()
      if (this.seen.size > MOST_MARKETS && oldest !== undefined)
        this.seen.delete(oldest)
    }
    if (after.pausedUntil !== before.pausedUntil) {
      note(true)
      return turnWords(rule, view, turn, judgeTurn(rule, view, turn, sizeOf))
    }
    const last = this.seen.get(spec.ticker)
    if (last?.turn === turn && last.isTold) return null
    const pause = turnPause(rule.every, rule.cooldown) * 1_000
    // The turn that bought is `pause` before the end of it. Those after it are left out.
    if (after.pausedUntil > ts && turn > after.pausedUntil - pause) {
      note(true)
      return pausedWords(spec, turn)
    }
    // Decided by an earlier process, or under way when this one came.
    if (ts < after.pausedUntil || (!last && late > TURN_MS)) {
      note(true)
      return null
    }
    if (late <= TURN_MS) {
      note(false, undecidedWords(rule, after, view))
      return null
    }
    note(true)
    return missedWords(spec, turn, last?.turn === turn ? last.why : NOT_SEEN)
  }
}
