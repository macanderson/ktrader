/** Tells of every turn of a rule once, in words and in numbers: what was decided and why, or that the turn was missed. */
import type { MarketView, Rule } from "@ktrader/core"
import { outcomeOf } from "@ktrader/core/records/turn-counts"
import type { TurnOutcome, Undecided } from "@ktrader/core/records/turn-counts"
import { turnPause } from "@ktrader/core/rule"
import { marketKey } from "@ktrader/core/rules/ladder"
import type { EntrySizer } from "@ktrader/core/rules/signal"
import { judgeTurn, sinceTurn, TURN_MS } from "@ktrader/core/sim/rule-engine"
import type { KeptOut, RuleState } from "@ktrader/core/sim/rule-engine"
import { emptyTurn, turnReading } from "@ktrader/core/sim/turn-reading"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import {
  keptOutWords,
  missedWords,
  pausedWords,
  turnWords,
  undecidedWords,
  whyUndecided,
} from "@ktrader/core/sim/turn-words"

interface Seen {
  turn: number
  isTold: boolean
  /** Why it was not decided, going by the last look in time. */
  why: Undecided | KeptOut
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

const isKeptOut = (why: Undecided | KeptOut | null): why is KeptOut =>
  why === "early" ||
  why === "late" ||
  why === "news" ||
  why === "spread" ||
  why === "hours"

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

  /** What to say about this look, which brought the rule from `before` to `after`. Null most of the time. `waitsFor` is what the bot itself waits for before it lets the rule decide. */
  look(
    rule: Rule,
    before: RuleState,
    after: RuleState,
    view: MarketView,
    sizeOf?: EntrySizer,
    waitsFor: Undecided | null = null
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
      note(false, whyUndecided(rule, after, view, turn, waitsFor))
      return null
    }
    note(true)
    const why = last?.turn === turn ? last.why : null
    if (isKeptOut(why))
      return {
        words: keptOutWords(spec, turn, why),
        reading: emptyTurn(spec, turn, ts, why),
        outcome: why,
      }
    return {
      words: missedWords(
        spec,
        turn,
        why === null ? NOT_SEEN : undecidedWords(why)
      ),
      reading: emptyTurn(spec, turn, ts, "missed"),
      outcome: why ?? "not_seen",
    }
  }
}
