/**
 * A trading rule as plain data.
 *
 * The backtester, the paper account, the demo account and the live bot all run
 * the same rule through the same code, so what was tested is what trades. A rule
 * can hold to the final result or get out early: both are just an `ExitPlan`.
 *
 * Amounts in a rule are the units a person types: cents, dollars, seconds.
 */

import type { MarketKind } from "./market"

/**
 * What a rule trades.
 *
 * - `updown`, `above` and `range`: contracts of that `MarketKind`, each by itself.
 * - `ladder`: the strikes of one hourly event together, in the last quarter of its
 *   hour. The rule keeps one memory, makes one count of orders and has one stake for
 *   the hour, and a look buys the best strike at most. `rules/ladder.ts` has the rest.
 */
export type RuleMarket = "updown" | "above" | "range" | "ladder"

/** The kind of the contracts that the orders of a rule are for. */
export const contractKind = (
  market: RuleMarket
): Exclude<MarketKind, "other"> => (market === "ladder" ? "above" : market)

/** Follow a move, or bet that it snaps back. */
export type Stance = "follow" | "fade"

/** What makes the rule want to buy, and which side. */
export type Entry =
  /**
   * ktrader's odds beat the price by at least `minEdge` cents after the fee.
   *
   * `numbers` names where the numbers behind the odds come from: `"nightly"` are the
   * ones that are learned again each night. Left out, they are the fixed ones. A
   * rule that leaves it out keeps every hash it had: the field is then not written.
   *
   * With `"package"` the odds come from a package of contract types, which the bot asks
   * (`package-odds.ts` in `apps/bot/src`). `modelVersion` then names the version of the
   * model that the rule was made for (`ContractType.modelVersion`), and a package with any
   * other version has no odds for it: other odds would make it another strategy. No saved
   * day has such odds, so no test of this repository can answer the rule.
   *
   * With `"variables"` the odds come from a model over variables (`models/model.ts`), and
   * `modelVersion` is the hash of its document (`modelHash`): another model is another rule.
   * `odds` is `"model"` then, and the market `updown`: the bot hears the whole order book of
   * no others. The engine itself has no such odds (`onNight`), so a rule sees none until
   * whoever has scored the model puts them in place. Without odds it buys nothing, takes
   * back the bids that wait and still sells what it holds at its prices. No saved day has them.
   *
   * `maxEdge` is for a rule that leaves the larger edges to another one. It buys the
   * better side only while that side's edge is below so many cents, so a rule with
   * `maxEdge: 1` and one with `minEdge: 1` never want the same moment. That holds while
   * both read the same odds at the same look: with other `odds` or `numbers`, or with
   * `waitsForMinute` in only one of them, both can buy in one turn (`wantTheSame` in
   * `strategy/propose.ts`). Left out, there is no highest edge, and the field is not
   * written either.
   *
   * With `waitsForMinute` a turn that begins on the whole minute is decided once the odds
   * have the minute that ends there, one second later at most (`live/minute-wait.ts`).
   * Left out, it is decided at once, by odds that may still lack that minute. It changes
   * nothing in a backtest: there the minute is always in. Only a rule that buys in turns
   * can have it, and the field is not written where it is left out.
   */
  | {
      kind: "edge"
      minEdge: number
      maxEdge?: number
      odds: "blended" | "model"
      numbers?: "nightly" | "package" | "variables"
      modelVersion?: string
      waitsForMinute?: true
    }
  /** The contract itself moved at least `move` cents within `seconds`. */
  | { kind: "price_move"; move: number; seconds: number; stance: Stance }
  /** Bitcoin moved at least `bps` hundredths of a percent within `seconds`. */
  | { kind: "bitcoin_move"; bps: number; seconds: number; stance: Stance }
  /** Buy whichever side is ahead, or whichever is behind. */
  | { kind: "leader"; pick: "leader" | "trailer" }
  /** The previous window moved at least `sd` standard deviations: bet it reverses, or continues. */
  | { kind: "last_window"; sd: number; stance: Stance }
  /** Big orders bought at least `dollars` more of one side than the other within `seconds`. */
  | { kind: "big_orders"; dollars: number; seconds: number; stance: Stance }
  /** No signal: always want this side, or quote both sides at once (waiting orders only). */
  | { kind: "always"; side: "yes" | "no" | "both" }

export interface Filters {
  /** Only enter while this many seconds are left. */
  secondsLeft: { min: number; max: number }
  /** Only pay between these prices, in cents, for the side being bought. */
  price: { min: number; max: number }
  /** Skip when bid and ask are further apart than this, in cents. */
  maxSpread: number
  /** Hours of the day in New York time, 0 to 23, from (inclusive) to (exclusive). Null for all day. */
  hours: { from: number; to: number } | null
  /** Stay out around scheduled news. */
  skipNews: boolean
}

export type OrderStyle =
  /**
   * Buy at once. Pays the fee and the spread. The order's limit is the best price
   * on offer plus `maxSlippage` cents.
   *
   * With `upTo: "edge"` the limit is the highest price that still leaves the
   * entry's `minEdge` after the fee at that price. It stays within the price
   * filter and is never below the best price on offer. The order fills at what is
   * offered up to there, so it only pays more when the price has moved on the way.
   * Only an entry of the kind `edge` can have it, and `maxSlippage` is 0 then.
   *
   * With `bidFirst` an order waits at the best bid for that side first, for that
   * many seconds. There it costs less, and it pays no fee where the exchange
   * charges none for waiting orders. What it has not bought by then is bought at
   * once, with the limit that was decided before the bid went out: the price may
   * have run away by then, and the signal is not looked at again. The signal and
   * the filters are judged at the price on offer, so the bid can be a step below
   * the lowest price of the filter. Only a rule that buys in turns can have it.
   *
   * With `bidAt: "below_offer"` that first bid stands at the highest price below the
   * offer that the market takes, whatever others bid. Where the best bid is there
   * already, the two are the same. Where it is lower, or where nobody bids at all, the
   * bid stands alone and is the first in its line. Only an order with `bidFirst` can
   * have it. Left out, the bid stands at the best bid.
   */
  | {
      kind: "take"
      maxSlippage: number
      upTo?: "edge"
      bidFirst?: number
      bidAt?: "below_offer"
    }
  /** Leave an order waiting `offset` cents better than the best bid for that side. No fee on the Bitcoin series, but it may never fill. */
  | {
      kind: "wait"
      offset: number
      cancelAfter: number
      /** Pull the order when Bitcoin moves this many hundredths of a percent against it. Null to leave it. */
      cancelOnMove: number | null
    }

/** Whatever happens first ends the trade. With everything null it is held to the result. */
export interface ExitPlan {
  /** Sell once it is up this many cents. */
  target: number | null
  /** Sell once it is down this many cents. */
  stop: number | null
  /**
   * Sell everything once the best bid for the side held is at or below this many cents,
   * whatever was paid. The one way out that a rule that buys in turns can have: such a rule
   * then buys nothing more on that market. Left out, there is no such line.
   */
  stopLine?: number
  /** Sell after this many seconds. */
  after: number | null
  /** Sell this many seconds before the close, so the final result never matters. */
  beforeClose: number | null
  /** Sell when the entry signal points the other way. */
  onReversal: boolean
  /** Work the profit target as a waiting order (no fee, may miss) or sell at once when it is reached. */
  targetStyle: "wait" | "take"
}

export type Sizing =
  | { kind: "contracts"; contracts: number }
  | { kind: "dollars"; dollars: number }
  /**
   * A fraction of the Kelly stake for the current edge. The stake is a share of
   * `bankroll`, and one order never costs more than `cap`. Null for no cap.
   */
  | { kind: "kelly"; fraction: number; bankroll: number; cap: number | null }
  /** The same as it was saved before there was a cap. `maxDollars` has always been used as the bankroll. */
  | { kind: "kelly"; fraction: number; maxDollars: number }

/** The fewest orders and cancels a minute that leave room for a bid, its cancel, and what buys the rest with a cancel of its own. */
export const FEWEST_A_MINUTE = 4

/**
 * How often a rule decides. `turn`: once in every turn (`Rule.every`), as the tests replay it.
 * `change`: whenever the book, a trade or the index changes, by what is known then.
 *
 * Every bot can react to each change. The pace is part of the rule, because a rule earns what
 * it earned at the pace that it was tested at: the same rule at another pace is another version.
 *
 * A turn stays one purchase at most at either pace, and `maxEntries` and `cooldown` count as
 * before. With `entries: "change"` only the moment inside the turn is open: the first change
 * that the rule wants to buy at takes the turn. So both paces put the same stake on a window.
 */
export interface Pace {
  entries: "turn" | "change"
  /**
   * When it looks whether to sell at `exit.stopLine`, and whether to take back the first bid
   * of a turn (`order.bidFirst`) because the signal is gone. At `turn` that bid waits for all
   * of its time. Left out with the whole pace, the line acts at every look and the bid waits.
   */
  exits: "turn" | "change"
  /**
   * The most orders and cancels that the rule sends on one market in a minute. A new order goes
   * only while there is room for it and for its cancel. What gets out of the market always goes.
   */
  perMinute: number
  /**
   * A waiting order goes up to the price that the rule would bid now once others bid this many
   * cents more than it. Left out, it stays where it is. Only for an order of the kind `wait`.
   */
  moveBy?: number
}

export interface Rule {
  version: 1
  market: RuleMarket
  entry: Entry
  filters: Filters
  order: OrderStyle
  exit: ExitPlan
  size: Sizing
  /** Most entries per contract, for a ladder rule per hour, and the pause between them in seconds. */
  maxEntries: number
  cooldown: number
  /**
   * Buys in turns: every so many seconds, counted back from the close, the rule
   * looks once and may buy again, also while it holds what it bought before.
   * Then `maxEntries` counts the orders sent, filled or not, and `cooldown` counts
   * from the turn that sent one: turns within it are left out (`turnPause`). For a
   * rule with `bidFirst` both count only the turns that bought something. Left
   * out, the rule makes one trade after the other. Such a rule holds to the result,
   * or sells everything at `exit.stopLine` and is then done with that market.
   */
  every?: number
  /**
   * How often it decides. Left out, as in every rule from before 2 January 2027: once in every
   * turn, and a rule without turns at every look of the bot. The field is then not written, so
   * such a rule keeps every hash it had. With real money the bot refuses a rule that buys at
   * every change until that pace has passed its test: `strategy/pace-gate.ts`.
   */
  pace?: Pace
  /**
   * The Kelly stake is worked out by the odds of a model over variables and by nothing else:
   * the hash of its document (`modelHash` in `models/model.ts`). What is bought, at which
   * price and when stays with `entry`, of any kind, and selling is not touched. Whoever has
   * scored the model puts its odds in `MarketView.stakeOdds`. The edge that is measured for such a rule
   * (`expectedEdge`) goes by them too. Without them, or without an
   * edge by them at the price, the stake is nothing, and no contract is bought at a price much
   * dearer than the one that the size was worked out at (`stakeLimit`). A fixed stake does not look at it,
   * the rule's own or the one of the bot's money settings. No saved day has such odds.
   * A turn without these odds stays open, as one without the entry's. A bid that already
   * waits stays as it is when they go.
   * It is here and not in `size`, which no strategy keeps. Only `updown` rules can have
   * it. Left out, the field is not written.
   */
  stakeModelVersion?: string
}

/** Whether anything that this rule does follows each change, and not the turns alone. */
export const followsChanges = ({ pace }: Pick<Rule, "pace">): boolean =>
  pace !== undefined && (pace.entries === "change" || pace.exits === "change")

/** Whether whatever this rule buys is held until its result comes. */
export const holdsToResult = ({ exit }: Pick<Rule, "exit">): boolean =>
  leavesOnlyAtLine({ exit }) && exit.stopLine === undefined

/** Whether the stop line is the only way out before the result that this rule has, if it has that. */
export const leavesOnlyAtLine = ({
  exit: { target, stop, after, beforeClose, onReversal },
}: Pick<Rule, "exit">): boolean =>
  [target, stop, after, beforeClose].every((way) => way === null) && !onReversal

/**
 * How many seconds after a turn that bought a rule that buys in turns may buy
 * again: at the first turn that is no earlier than the pause. A pause that is no
 * longer than the time between two turns changes nothing.
 */
export const turnPause = (every: number, cooldown: number): number =>
  Math.max(1, Math.ceil(cooldown / every)) * every

/**
 * How many seconds before the next turn the wait at the bid has to end. A turn
 * may start 5 seconds late, the bid needs a moment to go, and the order for what
 * it left lives for up to 4 seconds and has to be over before the next turn is
 * decided.
 */
export const BID_FIRST_LEAD = 15

/** How quickly orders reach the exchange. Every result states the reaction time it assumed. */
export interface Reaction {
  kind: "bot" | "hand"
  /** Milliseconds from the signal to the order being live. */
  delayMs: number
}
export const BOT_REACTION: Reaction = { kind: "bot", delayMs: 250 }
export const HAND_REACTION: Reaction = { kind: "hand", delayMs: 6_000 }
