/** The sentences of the Live tab. The numbers come from `live.ts`. */
import type { MarketKind } from "@ktrader/core"
import type { Decision } from "@ktrader/core/records/decisions"
import { paidMore } from "@ktrader/core/records/own-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import { noTradeWords } from "@ktrader/core/sim/turn-words"
import {
  cents,
  contracts,
  odds,
  signedCents,
  strike,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { callWord } from "@ktrader/ui/lib/words"
import type { BuyNews } from "@/lib/live"
import { tickerName } from "@/lib/records"

import type { Cell, Holding, LiveView } from "./live"

const UPDOWN: MarketKind = "updown"

/** "none", "1¢ more", "0.5¢ less" than the bot. */
export function comparedWords(
  own: OwnTrade,
  decision: Decision
): string | null {
  const { side, paid } = decision
  if (side === null || paid === null) return null
  const more = paidMore(own, { side, price: paid })
  if (more === null) return null
  // Less than a tenth of a cent is the rounding of an average.
  if (Math.abs(more) < 10) return "the same as the bot"
  return `${cents(Math.abs(more), 1)} ${more > 0 ? "more" : "less"} than the bot`
}

/** What the order of a buy brought. Null while that is not known. */
function filledWords({ filled, paid, qty }: Decision): string | null {
  if (filled === null) return null
  if (filled === 0) return "Nothing was filled."
  const share =
    qty === null || filled === qty
      ? contracts(filled)
      : `${contracts(filled)} of ${contracts(qty)}`
  return `${share} filled${paid === null ? "" : ` at ${cents(paid, 1)}`}.`
}

/** One decision of the bot, as a sentence or two. */
export function decisionWords(decision: Decision): string {
  const { outcome, side, limit, qty, why, turn } = decision
  const at = timeOfDay(turn)
  const word = side === null ? null : callWord(UPDOWN, side)
  switch (outcome) {
    case "bought": {
      const order =
        qty === null || limit === null
          ? "."
          : `: buy ${contracts(qty)} at ${cents(limit, 1)} or better.`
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
  const { last, bought, isDeciding, rule, window } = view
  if (window === null) return "Kalshi is closed for its weekly maintenance."
  // A buy stays the news of the contract, whatever the bot passed on since.
  const told = bought ?? last
  if (told !== null) return decisionWords(told)
  if (isDeciding) return "The bot has not decided on this contract yet."
  return rule === null
    ? "The playbook picks its rule before each window, so there is no call to follow here."
    : "The bot is not running, so it makes no call on this contract."
}

/** Why the big words above it are what they are, by the prices of this moment. */
export function liveWords({
  live,
  isOld,
  rule,
  call,
}: LiveView): string | null {
  if (rule === null) return null
  if (live === null)
    return "There are no live prices of this contract here yet."
  if (isOld) return "The newest price is too old to act on."
  if (call.kind === "buy")
    return "The rule buys at the price of this moment. The bot itself decides at its next minute."
  const why = noTradeWords(live)
  return why === null ? null : `Right now the rule would not buy: ${why}.`
}

/** What has to happen for a position to pay. */
export function goalWords({ kind, worth, target }: Holding): string {
  if (kind !== UPDOWN)
    return `Pays $1 a contract if the result is ${callWord(kind, worth.side)}.`
  const level = target === null ? "the target" : strike(target)
  return worth.side === "yes"
    ? `Pays $1 a contract if Bitcoin ends at ${level} or above.`
    : `Pays $1 a contract if Bitcoin ends below ${level}.`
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

/** The numbers behind one decision: "UP 63%, costs 55¢, edge +6.3¢". */
export function cellDetail({
  decision,
}: Pick<Cell, "decision">): string | null {
  if (decision === null || decision.side === null) return null
  const { side, odds: chance, price, edge } = decision
  return [
    `${callWord(UPDOWN, side)}${chance === null ? "" : ` ${odds(chance)}`}`,
    price === null ? null : `costs ${cents(price)}`,
    edge === null ? null : `edge ${signedCents(edge)}`,
  ]
    .filter((part) => part !== null)
    .join(", ")
}

/** What an alert says about a buy. */
export function buyNews(decision: Decision): BuyNews | null {
  const { ticker, side, limit, qty } = decision
  if (side === null) return null
  return {
    ticker,
    side,
    title: `The bot called ${callWord(UPDOWN, side)}`,
    detail:
      qty === null || limit === null
        ? `${tickerName(ticker)}.`
        : `${tickerName(ticker)}: buy ${contracts(qty)} at ${cents(limit, 1)} or better.`,
  }
}
