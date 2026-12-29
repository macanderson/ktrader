/**
 * What the owner paid when they bought by hand what the bot had called. They type
 * the price in, and it stands beside the bot's own.
 */
import type { Side } from "../market"
import type { Price } from "../units"
import type { BotTrade } from "./bot-trades"

export interface OwnTrade {
  ticker: string
  side: Side
  /** What one contract of that side cost them, before fees. */
  price: Price
  /** When it was written down. */
  ts: number
}

/** The oldest go once there are more than this. */
export const OWN_TRADES_KEPT = 1_000

const isSame = (
  a: Pick<OwnTrade, "ticker" | "side">,
  b: Pick<OwnTrade, "ticker" | "side">
): boolean => a.ticker === b.ticker && a.side === b.side

/** The price written down for one side of one market. */
export const ownTradeOf = (
  trades: readonly OwnTrade[],
  wanted: Pick<OwnTrade, "ticker" | "side">
): OwnTrade | null => trades.find((trade) => isSame(trade, wanted)) ?? null

/** The list without what was written down for this side of this market. */
export const withoutOwnTrade = (
  trades: readonly OwnTrade[],
  gone: Pick<OwnTrade, "ticker" | "side">
): OwnTrade[] => trades.filter((trade) => !isSame(trade, gone))

/** The list with one more, oldest first. It takes the place of an earlier price for the same side. */
export const withOwnTrade = (
  trades: readonly OwnTrade[],
  added: OwnTrade
): OwnTrade[] =>
  [...withoutOwnTrade(trades, added), added].slice(-OWN_TRADES_KEPT)

/**
 * How much more the owner paid for one contract than the bot, in price units.
 * Below zero when they paid less. Null when the bot did not buy that side alone:
 * its average then mixes both.
 */
export const paidMore = (
  own: Pick<OwnTrade, "side" | "price">,
  bot: Pick<BotTrade, "side" | "price">
): number | null => (own.side === bot.side ? own.price - bot.price : null)
