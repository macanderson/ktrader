/** Tells of every turn of a rule once, in words and in numbers: what was decided and why, or that the turn was missed. */
import type { MarketView, Rule } from "@ktrader/core"
import { outcomeOf } from "@ktrader/core/records/turn-counts"
import type { TurnOutcome, Undecided } from "@ktrader/core/records/turn-counts"
import { turnPause } from "@ktrader/core/rule"
import { marketKey } from "@ktrader/core/rules/ladder"
import type { EntrySizer } from "@ktrader/core/rules/signal"
import { judgeTurn, sinceTurn, TURN_MS } from "@ktrader/core/sim/rule-engine"
import type { RuleState } from "@ktrader/core/sim/rule-engine"
import { emptyTurn, turnReading } from "@ktrader/core/sim/turn-reading"
import type { RuledOut, TurnReading } from "@ktrader/core/sim/turn-reading"
import {
  isRuledOut,
  missedWords,
  pausedWords,
  ruledOutWords,
  turnWords,
  undecidedWords,
  whyUndecided,
} from "@ktrader/core/sim/turn-words"

interface Seen {
  turn: number
  isTold: boolean
  /** Why it was not decided, going by the last look in time. */
  why: Undecided | RuledOut
}

/** What the bot itself waited for at a look, so that the rule decided nothing. */
export interface Waiting {
  why: Undecided
  /** What the bot knows of the market meanwhile. Prices that nobody can vouch for are left out: `withoutPrices`. */
  view: MarketView
}

/** One turn, for the live log and for the status. */
export interface ToldTurn {
  words: string
  reading: TurnReading
  /** What it is counted as. */
  outcome: TurnOutcome
}

/** Markets that are remembered. Old ones are long closed. */
const MOST_MARKETS = 100
const NOT_SEEN = "The bot could not see the market at that moment."

export const withoutPrices = (view: MarketView): MarketView => ({
  ...view,
  bid: null,
  ask: null,
})

export class TurnTracer {
  /** By `marketKey`. */
  private readonly seen = new Map<string, Seen>()

  /** For a new run. */
  clear(): void {
    this.seen.clear()
  }

  /** Whether this turn of a market was told, or is known to have been decided before. `market` is its `marketKey`. */
  knows(market: string, turn: number): boolean {
    const last = this.seen.get(market)
    return last?.turn === turn && last.isTold
  }

  /** What to say about this look, which brought the rule from `before` to `after`. Null most of the time. `view` is what the rule saw. */
  look(
    rule: Rule,
    before: RuleState,
    after: RuleState,
    view: MarketView,
    sizeOf?: EntrySizer,
    waiting: Waiting | null = null
  ): ToldTurn | null {
    if (rule.every === undefined) return null
    const { spec, ts } = view
    const market = marketKey(rule, spec)
    const late = sinceTurn(rule.every * 1_000, spec.closeTs, ts)
    const turn = ts - late
    const note = (isTold: boolean, why: Seen["why"] = "not_seen"): void => {
      this.seen.delete(market)
      this.seen.set(market, { turn, isTold, why })
      const [oldest] = this.seen.keys()
      if (this.seen.size > MOST_MARKETS && oldest !== undefined)
        this.seen.delete(oldest)
    }
    if (after.pausedUntil !== before.pausedUntil) {
      note(true)
      const judged = judgeTurn(rule, view, turn, sizeOf)
      const reading = turnReading(rule, view, turn, judged)
      return {
        words: turnWords(rule, view, turn, judged),
        reading,
        outcome: outcomeOf(reading),
      }
    }
    const last = this.seen.get(market)
    if (last?.turn === turn && last.isTold) return null
    const pause = turnPause(rule.every, rule.cooldown) * 1_000
    // The turn that bought is `pause` before the end of it. Those after it are left out.
    if (after.pausedUntil > ts && turn > after.pausedUntil - pause) {
      note(true)
      return {
        words: pausedWords(spec, turn),
        reading: emptyTurn(spec, turn, ts, "paused"),
        outcome: "paused",
      }
    }
    // Decided by an earlier process, or under way when this one came.
    if (ts < after.pausedUntil || (!last && late > TURN_MS)) {
      note(true)
      return null
    }
    if (late <= TURN_MS) {
      const known = waiting?.view ?? view
      note(false, whyUndecided(rule, after, known, turn, waiting?.why))
      return null
    }
    note(true)
    const wasSeen = last?.turn === turn
    // Prices and orders of now say nothing about a turn that is over. The time, the news and the purchases still do.
    const unseen = { ...withoutPrices(view), orders: [] }
    const why = wasSeen
      ? last.why
      : whyUndecided(rule, after, unseen, turn, "not_seen")
    if (isRuledOut(why)) {
      const reading = emptyTurn(spec, turn, ts, why)
      return {
        words: ruledOutWords(spec, turn, why),
        reading,
        outcome: outcomeOf(reading),
      }
    }
    return {
      words: missedWords(
        spec,
        turn,
        !wasSeen && why === "not_seen" ? NOT_SEEN : undecidedWords(why)
      ),
      reading: emptyTurn(spec, turn, ts, "missed"),
      outcome: why,
    }
  }
}
