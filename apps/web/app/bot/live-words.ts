/** The sentences of the Live tab. The numbers come from `live.ts`. */
import type { MarketKind } from "@ktrader/core"
import { contractsText } from "@ktrader/core/orders"
import type { BotTrade } from "@ktrader/core/records/bot-trades"
import type { Decision } from "@ktrader/core/records/decisions"
import { paidMore } from "@ktrader/core/records/own-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import { noTradeWords } from "@ktrader/core/sim/turn-words"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { bitcoin, cents, countdown, timeOfDay } from "@ktrader/ui/lib/format"
import { callWord } from "@ktrader/ui/lib/words"
import type { BuyNews } from "../../lib/live"
import { tickerName } from "../../lib/records"

import type { Buy, Cell, Holding, LiveView, PartNow } from "./live"

const UPDOWN: MarketKind = "updown"

/** "1¢ more than the bot". Null while the bot's own price is not known. */
export function comparedWords(
  own: OwnTrade,
  bot: Pick<BotTrade, "side" | "price">
): string | null {
  const more = paidMore(own, bot)
  if (more === null) return null
  // Less than a tenth of a cent is the rounding of an average.
  if (Math.abs(more) < 10) return "the same as the bot"
  return `${cents(Math.abs(more))} ${more > 0 ? "more" : "less"} than the bot`
}

/** What the order of a buy brought. Null while that is not known. */
function filledWords({ filled, paid, qty }: Decision): string | null {
  if (filled === null) return null
  if (filled === 0) return "Nothing was filled."
  const share =
    qty === null || filled === qty
      ? contractsText(filled)
      : `${contractsText(filled)} of ${contractsText(qty)}`
  return `${share} filled${paid === null ? "" : ` at ${cents(paid)}`}.`
}

/** One decision of the bot, as a sentence or two. */
export function decisionWords(decision: Decision): string {
  const { outcome, side, limit, qty, why, turn } = decision
  const at = timeOfDay(turn)
  const word = side === null ? "one side" : callWord(UPDOWN, side)
  switch (outcome) {
    case "bought": {
      const order =
        qty === null || limit === null
          ? "."
          : `: buy ${contractsText(qty)} at ${cents(limit)} or better.`
      return [`At ${at} the bot called ${word}${order}`, filledWords(decision)]
        .filter((part) => part !== null)
        .join(" ")
    }
    case "held_back":
      return `At ${at} the rule wanted ${word}, but the order was not sent. ${why ?? ""}`.trimEnd()
    case "passed":
      return `At ${at} the bot passed${why === null ? "" : `: ${why}`}.`
  }
}

/** What the bot has done about this contract so far, and why there is nothing if there is nothing. */
export function botWords(view: LiveView): string {
  const { last, bought, isDeciding, window } = view
  if (window === null) return "Kalshi is closed for its weekly maintenance."
  // A buy stays the news of the contract, whatever the bot passed on since.
  const told = bought ?? last
  if (told !== null) return decisionWords(told)
  return isDeciding
    ? "The bot has not decided on this contract yet."
    : "The bot is not running, so it makes no call on this contract."
}

/** What one strategy did on its contract, in a few words. Its side stands beside them. */
export function partWords({ bought, last }: Omit<PartNow, "part">): string {
  if (bought !== null) {
    const at = timeOfDay(bought.turn)
    const { filled, paid, price } = bought
    if (filled === 0) return `ordered at ${at}, nothing filled`
    const each = paid ?? price
    return `bought at ${at}${each === null ? "" : ` for ${cents(each)}`}`
  }
  if (last === null) return "Nothing decided yet"
  const at = timeOfDay(last.turn)
  return last.outcome === "held_back"
    ? `Order not sent at ${at}`
    : `No buy at ${at}`
}

/** Why the big words above it are what they are, by the prices of this moment. */
export function liveWords({
  live,
  isOld,
  call,
  isDeciding,
  readsPrices,
}: LiveView): string | null {
  if (!readsPrices)
    return "This page reads live prices of Bitcoin only. The numbers here are the ones that the bot itself saw."
  if (live === null)
    return "There are no live prices of this contract here yet."
  if (isOld) return "The newest price is too old to act on."
  if (call.kind === "buy")
    return isDeciding
      ? "The rule buys at the price of this moment. The bot itself decides at its next minute."
      : "The rule buys at the price of this moment. The bot itself is not running."
  const why = noTradeWords(live)
  return why === null ? null : `Right now the rule would not buy: ${why}.`
}

/** When the bot decides next. */
export function nextWords(
  { nextTs, isDeciding }: Pick<LiveView, "nextTs" | "isDeciding">,
  now: number
): string {
  if (nextTs !== null)
    return `The bot decides next at ${timeOfDay(nextTs)}, in ${countdown(nextTs - now)}.`
  return isDeciding
    ? "The bot makes no more decisions on this contract."
    : "The bot is not deciding right now."
}

/** What has to happen for a position to pay. */
export function goalWords({
  ticker,
  kind,
  worth,
  target,
  decimals,
}: Holding): string {
  if (kind !== UPDOWN)
    return `Pays $1 a contract if the result is ${callWord(kind, worth.side)}.`
  const coin = coinOfTicker(ticker)?.name ?? "the price"
  // A target is a price that was read, not a level of a ladder: `strike` would add a cent to one that ends in 99.
  const level = target === null ? "the target" : bitcoin(target, decimals)
  return worth.side === "yes"
    ? `Pays $1 a contract if ${coin} ends at ${level} or above.`
    : `Pays $1 a contract if ${coin} ends below ${level}.`
}

const STATES: Record<Cell["state"], string> = {
  bought: "Bought",
  held_back: "Not sent",
  passed: "No buy",
  deciding: "Deciding",
  unknown: "No record",
  ahead: "To come",
}
export const cellWord = ({ state }: Pick<Cell, "state">): string =>
  STATES[state]

/** What an alert says about a buy. */
export function buyNews({ leg, decision }: Buy): BuyNews | null {
  const { ticker, side, limit, qty } = decision
  if (side === null) return null
  return {
    ticker,
    leg,
    side,
    title: `The bot called ${callWord(UPDOWN, side)}`,
    detail:
      qty === null || limit === null
        ? `${tickerName(ticker)}.`
        : `${tickerName(ticker)}: buy ${contractsText(qty)} at ${cents(limit)} or better.`,
  }
}
