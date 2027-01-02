/** Why a signal was missed: one of six causes, read off what the bot wrote down about it. */
import type { SignalLine } from "../bot"
import { isShortOfCash } from "../engine"
import type { TurnOutcome } from "../records/turn-counts"
import { bestOffer, onYesScale } from "../rules/side"

/**
 * From the one that is furthest from a trade to the nearest. Of several strategies that saw
 * the same signal, the one that came nearest says why it was missed (`ledger.ts`).
 */
export const MISS_CAUSES = [
  /** No bot ran the strategy on that series then, or it did not look. */
  "not_watched",
  /** The bot had no odds, or not the strike that the odds are for. */
  "no_model",
  /** The bot looked, and its own rule or a limit of the owner said no. */
  "filtered_out",
  /** The price was too old when it decided, or its order came when the offer was gone or its own time was over, or never left in time. */
  "too_slow",
  /** An order waited or was turned down, and nothing was bought. */
  "not_filled",
  /** The account could not pay for the smallest order. */
  "no_cash",
] as const

export type MissCause = (typeof MISS_CAUSES)[number]

/** A new reason of the bot does not compile here until somebody has said which cause it is. */
const CAUSES: Record<TurnOutcome, MissCause> = {
  off: "not_watched",
  not_seen: "not_watched",
  no_odds: "no_model",
  no_strike: "no_model",
  // It bought the other side then: on this one its rule said no. A rule without turns paused after its last try (`whyUnseenLook` in ledger.ts).
  bought: "filtered_out",
  fair: "filtered_out",
  small_edge: "filtered_out",
  large_edge: "filtered_out",
  no_signal: "filtered_out",
  early: "filtered_out",
  late: "filtered_out",
  news: "filtered_out",
  spread: "filtered_out",
  hours: "filtered_out",
  price: "filtered_out",
  size: "filtered_out",
  paused: "filtered_out",
  most_buys: "filtered_out",
  limit: "filtered_out",
  no_price: "too_slow",
  old_price: "too_slow",
  open_order: "not_filled",
  exchange: "not_filled",
}

/** The cause that a turn without a signal in the log stands for. */
export const causeOfTurn = (outcome: TurnOutcome): MissCause => CAUSES[outcome]

/** How the bot's texts say that money was missing: `afford` in apps/bot/src/trader.ts and `lossProblem` in risk/limits.ts. */
const NO_CASH = /\bcash\b|lack of money|The smallest order,/
/** `oldPriceProblem` in risk/limits.ts. */
const OLD_PRICE = /^The last price is .* seconds old/
/** `giveUpUnsent` in apps/bot/src/trader.ts, which ends an order up to a second before its time is over. A test in trader.test.ts holds the two together. */
const NOT_SENT_IN_TIME = /^It was never sent: .* in time\.$/

type Told = Pick<
  Extract<SignalLine, { kind: "signal" }>,
  "side" | "quote" | "order" | "refused"
>

/** How the order of a signal ended: its `order` line in the log. */
export type OrderEnd = Pick<
  Extract<SignalLine, { kind: "order" }>,
  "ts" | "status" | "error" | "times"
>

/**
 * Why nothing was bought on a signal that is in the log.
 *
 * @param outcome What the bot counted the turn as, where it kept that.
 * @param end How its order ended. Left out while that is not in the log.
 */
export function causeOfLine(
  { side, quote, order, refused }: Told,
  outcome?: TurnOutcome,
  end?: OrderEnd
): MissCause {
  if (order === null) {
    if (NO_CASH.test(refused ?? "")) return "no_cash"
    if (OLD_PRICE.test(refused ?? "")) return "too_slow"
    // The turn was "bought" when one of several orders of it left. This one did not.
    return outcome === undefined || outcome === "bought"
      ? "filtered_out"
      : causeOfTurn(outcome)
  }
  // An order that was turned down never met the offer, so the offer says nothing about it.
  if (end?.status === "rejected") {
    if (isShortOfCash(end.error)) return "no_cash"
    if (NOT_SENT_IN_TIME.test(end.error ?? "")) return "too_slow"
    const overTs = end.times?.answeredTs ?? end.ts
    return order.expiresTs !== null && overTs >= order.expiresTs
      ? "too_slow"
      : "not_filled"
  }
  const offer = bestOffer(side, quote)
  // Somebody offered at that price when the bot decided, and nobody any more when the order arrived. One below the offer waits.
  return offer !== null && offer <= onYesScale(side, order.price)
    ? "too_slow"
    : "not_filled"
}
