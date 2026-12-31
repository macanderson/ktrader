/** The sentences of the Live tab. The numbers come from `live.ts`. */
import type { MarketKind } from "@ktrader/core"
import { contractsText } from "@ktrader/core/orders"
import type { BotTrade } from "@ktrader/core/records/bot-trades"
import type { Decision } from "@ktrader/core/records/decisions"
import { paidMore } from "@ktrader/core/records/own-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import type { SideReading, TurnReading } from "@ktrader/core/sim/turn-reading"
import { noTradeWords } from "@ktrader/core/sim/turn-words"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import {
  bitcoin,
  cents,
  countdown,
  hourOfDay,
  timeOfDay,
  timeRange,
} from "@ktrader/ui/lib/format"
import { callWord } from "@ktrader/ui/lib/words"
import type { BuyNews } from "../../lib/live"
import { kindOf, levelOf, sideOn, tickerName } from "../../lib/records"
import { marketName, nameInSentence } from "../strategies/markets"

import type { Cell, Holding, LiveView, PartNow } from "./live"

const UPDOWN: MarketKind = "updown"

/** What a strategy decides on: one contract, or for a ladder rule one hour. */
const windowName = ({ kind }: Pick<LiveView, "kind">): string =>
  kind === UPDOWN ? "contract" : "hour"

/** Why nothing trades. A series without a row has no pause of its own. */
function pauseWords({ part, pause }: Pick<LiveView, "part" | "pause">): string {
  if (pause === null) return "ktrader does not know these contracts"
  const name = coinOfTicker(part.series)?.name
  return pause.why === "closed" && name !== undefined
    ? `${name} is closed now`
    : "Kalshi is closed for maintenance"
}

/** Beside the time that is left: what trades until then. */
export function windowWords(
  view: Pick<LiveView, "window" | "pause" | "part" | "kind">
): string {
  const { window, kind } = view
  if (window === null) return pauseWords(view)
  const { openTs, closeTs } = window
  return kind === UPDOWN
    ? `Contract ${timeRange(openTs, closeTs)}`
    : `Hourly levels of ${hourOfDay(closeTs)}`
}

/** What the card is about: when it trades, and where its first side wins. */
export function contractWords({
  window,
  kind,
  contract,
  target,
  decimals,
}: Pick<
  LiveView,
  "window" | "kind" | "contract" | "target" | "decimals"
>): string {
  if (window === null) return "No contract trades right now"
  const time = timeRange(window.openTs, window.closeTs)
  if (kind === UPDOWN)
    return `${time}${target === null ? "" : `, UP wins at ${bitcoin(target, decimals)} or above`}`
  const level = contract === null ? null : levelOf(contract)
  return `Hourly levels of ${hourOfDay(window.closeTs)}, traded ${time}${level === null ? "" : `. YES wins at ${level} or above`}`
}

/** Beside the newest buy of all strategies: when it was called, and on what where the side alone does not say it. */
export function calledWords({
  calls,
  parts,
}: Pick<LiveView, "calls" | "parts">): string | null {
  const [newest] = calls
  if (newest === undefined) return null
  const { ticker, turn } = newest
  const name =
    kindOf(ticker) !== UPDOWN
      ? tickerName(ticker)
      : parts.length > 1
        ? (coinOfTicker(ticker)?.name ?? null)
        : null
  const more = calls.length > 1 ? `, and ${calls.length - 1} more` : ""
  return `${name === null ? "Called" : `${name}, called`} at ${timeOfDay(turn)}${more}`
}

/** The title over the minutes of a window, and what each of their boxes shows. */
export function minuteWords(view: LiveView): {
  title: string
  description: string
} {
  const { kind, live, told, part, parts } = view
  const { needed = null, neededBelow } = live ?? told ?? {}
  const below =
    neededBelow === undefined ? "" : ` and stay below ${cents(neededBelow)}`
  const reach =
    needed === null ? "" : `, which has to reach ${cents(needed)}${below}`
  if (kind !== UPDOWN)
    return {
      title: "Every decision on this hour",
      description: `The bot looks at four levels once a minute. Each box shows the best of them, with its better side, its odds, its price and its edge after the fee${reach}`,
    }
  const name =
    parts.length > 1
      ? `${nameInSentence(marketName(part.series, part.rule))} contract`
      : "contract"
  return {
    title: `Every decision on this ${name}`,
    description: `The bot decides once a minute. Each box shows the better side, its odds, its price and its edge after the fee${reach}`,
  }
}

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
  const { ticker, outcome, side, limit, qty, why, turn } = decision
  const at = timeOfDay(turn)
  // An hour has several levels, so what the bot wanted says which one it was.
  const on = kindOf(ticker) === UPDOWN ? "" : ` on ${tickerName(ticker)}`
  const word = `${side === null ? "one side" : sideOn(ticker, side)}${on}`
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
  if (window === null)
    return view.pause?.why === "maintenance"
      ? "Kalshi is closed for its weekly maintenance."
      : `${pauseWords(view)}.`
  // A buy stays the news of the contract, whatever the bot passed on since.
  const told = bought ?? last
  if (told !== null) return decisionWords(told)
  return isDeciding
    ? `The bot has not decided on this ${windowName(view)} yet.`
    : `The bot is not running, so it makes no call on this ${windowName(view)}.`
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
    return "This page reads live prices of Bitcoin's 15-minute windows only. The numbers here are the ones that the bot itself saw."
  if (live === null)
    return "There are no live prices of this contract here yet."
  if (isOld) return "The newest price is too old for this page to judge."
  if (call.kind === "buy")
    return isDeciding
      ? "The rule buys at the price of this moment. The bot itself decides at its next minute."
      : "The rule buys at the price of this moment. The bot itself is not running."
  const why = noTradeWords(live)
  return why === null ? null : `Right now the rule would not buy: ${why}.`
}

/** What the rule makes of one side, beside its price and its edge. */
export function sideRuleWords(
  { edge, meets }: Pick<SideReading, "edge" | "meets">,
  { needed, neededBelow }: Pick<TurnReading, "needed" | "neededBelow">
): string {
  // Such a rule does not go by the price.
  if (needed === null) return meets ? "Wanted" : "Not wanted"
  if (edge === null) return "–"
  if (meets) return "Cheap enough"
  return neededBelow !== undefined && edge >= neededBelow
    ? "Edge too large"
    : "Too dear"
}

/** When the bot decides next. */
export function nextWords(
  view: Pick<LiveView, "nextTs" | "isDeciding" | "kind">,
  now: number
): string {
  const { nextTs, isDeciding } = view
  if (nextTs !== null)
    return `The bot decides next at ${timeOfDay(nextTs)}, in ${countdown(nextTs - now)}.`
  return isDeciding
    ? `The bot makes no more decisions on this ${windowName(view)}.`
    : "The bot is not deciding right now."
}

/** The big words of the card while there is no call, and the note beside "None". */
export const noCallWords = (
  view: Pick<LiveView, "call" | "kind">
): { title: string; note: string } =>
  view.call.kind === "none" && view.call.isOver
    ? {
        title: `No call on this ${windowName(view)}`,
        note: `Decides no more on this ${windowName(view)}`,
      }
    : { title: "No call yet", note: "Not deciding" }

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
export function buyNews(decision: Decision): BuyNews | null {
  const { ticker, leg, side, limit, qty } = decision
  if (side === null) return null
  return {
    ticker,
    leg,
    side,
    title: `The bot called ${sideOn(ticker, side)}`,
    detail:
      qty === null || limit === null
        ? `${tickerName(ticker)}.`
        : `${tickerName(ticker)}: buy ${contractsText(qty)} at ${cents(limit)} or better.`,
  }
}
