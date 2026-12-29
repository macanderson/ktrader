/** Tells of every turn of a rule once, in words and in numbers: what was decided and why, or that the turn was missed. */
import type { MarketView, Rule } from "@ktrader/core"
import { turnPause } from "@ktrader/core/rule"
import type { EntrySizer } from "@ktrader/core/rules/signal"
import { judgeTurn, sinceTurn, TURN_MS } from "@ktrader/core/sim/rule-engine"
import type { RuleState } from "@ktrader/core/sim/rule-engine"
import { emptyTurn, turnReading } from "@ktrader/core/sim/turn-reading"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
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

/** One turn, for the live log and for the status. */
export interface ToldTurn {
  words: string
  reading: TurnReading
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
  ): ToldTurn | null {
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
      const judged = judgeTurn(rule, view, turn, sizeOf)
      return {
        words: turnWords(rule, view, turn, judged),
        reading: turnReading(rule, view, turn, judged),
      }
    }
    const last = this.seen.get(spec.ticker)
    if (last?.turn === turn && last.isTold) return null
    const pause = turnPause(rule.every, rule.cooldown) * 1_000
    // The turn that bought is `pause` before the end of it. Those after it are left out.
    if (after.pausedUntil > ts && turn > after.pausedUntil - pause) {
      note(true)
      return {
        words: pausedWords(spec, turn),
        reading: emptyTurn(spec, turn, ts, "paused"),
      }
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
    const why = last?.turn === turn ? last.why : NOT_SEEN
    return {
      words: missedWords(spec, turn, why),
      reading: emptyTurn(spec, turn, ts, "missed"),
    }
  }
}
