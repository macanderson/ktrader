/** The sentences about how often the bot looked and what came of it. The numbers come from the bot's status. */
import type { TallySums, TurnOutcome } from "@ktrader/core/records/turn-counts"

const count = (n: number): string => n.toLocaleString("en-US")
const counted = (n: number, one: string, many: string): string =>
  `${count(n)} ${n === 1 ? one : many}`

type Reason = Exclude<TurnOutcome, "bought" | "off">

/** Each one ends the sentence "12 times ...", and stands alone in the table. */
const REASONS: Record<Reason, string> = {
  fair: "the price was fair",
  small_edge: "the edge was smaller than the rule asks for",
  large_edge: "the edge was too large for this rule",
  no_signal: "the rule had no signal",
  price: "the price was outside the rule's range",
  spread: "the gap between the two prices was too wide",
  early: "it was too early in the window",
  late: "it was too close to the end of the window",
  hours: "it was outside the rule's hours",
  news: "news was due",
  paused: "the rule paused after its last order",
  most_buys: "the rule had bought as often as it may in the window",
  size: "the order would have been too small or too late, or the whole stake was already bought",
  no_odds:
    "there were no odds, as when the price of the coin is too old or missing",
  no_strike:
    "the hourly levels around the strike of the 15-minute window were not known",
  no_price: "the contract had no price",
  old_price: "the contract's price was too old",
  open_order: "an earlier order was still open",
  not_seen: "the bot could not look in time",
  limit: "one of your limits stopped the order",
  exchange: "no order could go to the exchange",
}

export const reasonTitle = (why: Reason): string => {
  const words = REASONS[why]
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

/** "46 orders sent, 37 filled, 9 did not fill. That makes 5 trades: one trade is one market, however many orders it took." */
export function orderWords({
  sent,
  filled,
  empty,
  markets,
}: TallySums): string {
  if (sent === 0) return "No order was sent."
  const waiting = Math.max(0, sent - filled - empty)
  const parts = [
    `${counted(sent, "order", "orders")} sent`,
    `${count(filled)} filled`,
    ...(empty > 0 ? [`${count(empty)} did not fill`] : []),
    ...(waiting > 0 ? [`${count(waiting)} still open`] : []),
  ]
  return `${parts.join(", ")}. That makes ${counted(markets, "trade", "trades")}: one trade is one market, however many orders it took.`
}

/** Reasons that the sentence names. The table has them all. */
const MOST_NAMED = 3

/** "1,248 minutes checked, 37 cheap enough. 1,102 times the price was fair. 61 times the contract's price was too old." */
export function lookWords({ looks, cheap, off, reasons }: TallySums): string {
  const idle =
    off === 0
      ? []
      : [
          `${counted(off, "minute was", "minutes were")} left out while the bot was not trading.`,
        ]
  if (looks === 0) return ["The bot has not checked yet.", ...idle].join(" ")
  return [
    `${counted(looks, "minute", "minutes")} checked, ${count(cheap)} cheap enough.`,
    ...reasons
      .slice(0, MOST_NAMED)
      .map(
        (one) => `${counted(one.count, "time", "times")} ${REASONS[one.why]}.`
      ),
    ...idle,
  ].join(" ")
}

/** What the number of trades counts, and how many markets are left out because their result is not there yet. */
export const resultWords = (waiting: number): string =>
  waiting === 0
    ? "Markets with a result"
    : `Markets with a result. ${counted(waiting, "more waits", "more wait")} for a result`
