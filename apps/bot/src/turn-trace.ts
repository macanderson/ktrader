/** Tells of every turn of a rule once, in words and in numbers: what was decided and why, or that the turn was missed. */
import type { MarketView, Rule } from "@ktrader/core"
import { outcomeOf } from "@ktrader/core/records/turn-counts"
import type { TurnOutcome, Undecided } from "@ktrader/core/records/turn-counts"
import { turnPause } from "@ktrader/core/rule"
import { marketKey } from "@ktrader/core/rules/ladder"
import type { EntrySizer } from "@ktrader/core/rules/signal"
import {
  buysAtChanges,
  isTurnOpen,
  judgedAt,
  judgeTurn,
  sinceTurn,
} from "@ktrader/core/sim/rule-engine"
import type { RuleState } from "@ktrader/core/sim/rule-engine"
import { emptyTurn, turnReading } from "@ktrader/core/sim/turn-reading"
import type { RuledOut, TurnReading } from "@ktrader/core/sim/turn-reading"
import {
  isRuledOut,
  lacksStakeOdds,
  missedWords,
  NO_STAKE_ODDS,
  pausedWords,
  ruledOutWords,
  turnWords,
  undecidedWords,
  whyUndecided,
  withoutPrices,
} from "@ktrader/core/sim/turn-words"

interface Seen {
  turn: number
  isTold: boolean
  /** Why it was not decided, going by the last look in time. */
  why: Undecided | RuledOut
  /** With `why` "no_odds": they are those of the model that sets the stake. */
  isByStake?: boolean
  /** That look as it was, also when the rule was shown it without its prices. */
  at?: MarketView
  /** What a rule that buys at every change saw at the last look that it could decide on. Its turn stays open then, and this is told when it is over. */
  looked?: MarketView
}

/** What the bot itself waited for at a look: the rule decided nothing, or went by what there was once the wait was over. */
export interface Waiting {
  why: Undecided
  /** What the bot knows of the market meanwhile. Prices that nobody can vouch for are left out: `withoutPrices`. */
  view: MarketView
  /** The look with all that it had. */
  whole: MarketView
}

/** One turn, for the live log and for the status. */
export interface ToldTurn {
  words: string
  reading: TurnReading
  /** What it is counted as. */
  outcome: TurnOutcome
  /**
   * The look that the turn came to this at, when it was an earlier one: a turn without a purchase is told when it is over, and the
   * market has moved on by then. Left out when it was the look that tells it.
   */
  earlier?: MarketView
}

/** Markets that are remembered. Old ones are long closed. */
const MOST_MARKETS = 100
const NOT_SEEN = "The bot could not see the market at that moment."

/** What is told of a turn without a decision: what the bot lacked, or why the rule would have bought nothing anyway. */
function undecidedTurn(
  { spec, ts }: MarketView,
  turn: number,
  why: Seen["why"],
  isUnseen = false,
  isByStake = false
): ToldTurn {
  if (isRuledOut(why)) {
    const reading = emptyTurn(spec, turn, ts, why)
    return {
      words: ruledOutWords(spec, turn, why),
      reading,
      outcome: outcomeOf(reading),
    }
  }
  const words = isByStake
    ? NO_STAKE_ODDS
    : isUnseen && why === "not_seen"
      ? NOT_SEEN
      : undecidedWords(why)
  return {
    words: missedWords(spec, turn, words),
    reading: emptyTurn(spec, turn, ts, "missed"),
    outcome: why,
  }
}

/** Whether a rule had all that it goes by at a look, and only found nothing to buy. */
const canDecide = (
  rule: Rule,
  { entries }: RuleState,
  view: MarketView,
  turn: number,
  sizeOf: EntrySizer | undefined
): boolean =>
  entries < rule.maxEntries &&
  !lacksStakeOdds(rule, view, turn, sizeOf) &&
  view.orders.length === 0 &&
  (view.bid !== null || view.ask !== null) &&
  (rule.entry.kind !== "edge" || view[rule.entry.odds] !== null)

export class TurnTracer {
  /** By `marketKey`. */
  private readonly seen = new Map<string, Seen>()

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
    const note = (
      isTold: boolean,
      why: Seen["why"] = "not_seen",
      more: Pick<Seen, "at" | "isByStake" | "looked"> = {}
    ): void => {
      this.seen.delete(market)
      this.seen.set(market, { turn, isTold, why, ...more })
      const [oldest] = this.seen.keys()
      if (this.seen.size > MOST_MARKETS && oldest !== undefined)
        this.seen.delete(oldest)
    }
    // A decision only ever sets it later. A turn that bid first and bought nothing sets it back when it is over.
    if (after.pausedUntil > before.pausedUntil) {
      note(true)
      const judged = judgeTurn(rule, view, judgedAt(rule, view), sizeOf)
      // The wait was over, and the rule went by a price that is too old, or by the other strikes of the hour.
      // That it buys nothing there says nothing about the price that nobody knows. An order that it wants is
      // checked before it goes.
      if (judged.request === null && waiting !== null)
        return undecidedTurn(
          view,
          turn,
          whyUndecided(rule, after, waiting.view, turn, waiting.why, sizeOf),
          false,
          lacksStakeOdds(rule, waiting.view, turn, sizeOf)
        )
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
    const isOpen = isTurnOpen(rule, late)
    if (ts < after.pausedUntil || (!last && !isOpen)) {
      note(true)
      return null
    }
    if (isOpen) {
      if (
        buysAtChanges(rule) &&
        waiting === null &&
        canDecide(rule, after, view, turn, sizeOf)
      ) {
        note(false, "not_seen", { looked: view })
        return null
      }
      // What it saw before still says more than why it sees nothing now.
      if (last?.turn === turn && last.looked) return null
      const known = waiting?.view ?? view
      const why = whyUndecided(rule, after, known, turn, waiting?.why, sizeOf)
      const isByStake =
        why === "no_odds" && lacksStakeOdds(rule, known, turn, sizeOf)
      note(false, why, {
        at: waiting?.whole ?? view,
        ...(isByStake && { isByStake }),
      })
      return null
    }
    note(true)
    const wasSeen = last?.turn === turn
    if (wasSeen && last.looked) {
      const { looked } = last
      const judged = judgeTurn(rule, looked, judgedAt(rule, looked), sizeOf)
      const reading = turnReading(rule, looked, turn, judged)
      return {
        words: turnWords(rule, looked, turn, judged),
        reading,
        outcome: outcomeOf(reading),
        earlier: looked,
      }
    }
    // Prices and orders of now say nothing about a turn that is over. The time, the news and the purchases still do.
    const unseen = { ...withoutPrices(view), orders: [] }
    const why = wasSeen
      ? last.why
      : whyUndecided(rule, after, unseen, turn, "not_seen", sizeOf)
    const isByStake = wasSeen && last.isByStake
    const told = undecidedTurn(view, turn, why, !wasSeen, isByStake)
    const at = wasSeen ? last.at : undefined
    // Of an hour the look before can have been about another strike. The turn is counted for the one of now.
    return at?.spec.ticker === spec.ticker ? { ...told, earlier: at } : told
  }
}
