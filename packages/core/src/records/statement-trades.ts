/**
 * The trades of a statement: one line for each market that a bot traded, with when it was
 * entered and left, what it cost and what it gave back, and what was still held at a moment.
 *
 * `statement.ts` reads them for a period. A market that two bots traded is a trade of each,
 * and what no bot placed there is a trade of its own. The sums stay right: a YES and a NO of
 * one market pay a dollar together, whoever holds them.
 */
import type { Ending } from "../market"
import { PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import { tradeOf } from "./bot-trades"
import type { BotTrade, TradeTally } from "./bot-trades"
import type { LedgerFill, PlacedBy } from "./statement-cash"

/** One market. `both` when a bot and the owner traded it and nobody asked which bot. */
export interface StatementTrade extends BotTrade {
  by: PlacedBy | "both" | null
  /** The id of the bot. Null for a trade of no bot, and where nobody asked. */
  bot: string | null
  /** The strategies that bought or sold there, by name. Empty when they are not known. */
  strategies: string[]
  /** The orders that had a fill, in their order. */
  orders: string[]
  /** The first fill. */
  entryTs: number
  /** When nothing was held any more: the last fill of a trade that was sold, or the end of the market. Null while it is open. */
  exitTs: number | null
  /** What came back for the contracts, before fees: sales and payout. Null while it is open. */
  proceeds: Micros | null
  /** The same for one contract that was bought. */
  exitPrice: Price | null
}

/** What was still held at a moment. */
export interface OpenPosition {
  ticker: string
  bot: string | null
  by: StatementTrade["by"]
  side: "yes" | "no"
  qty: Qty
  /** What these contracts cost, without fees. */
  cost: Micros
  entryTs: number
  /** What they could have been sold for then, before fees. Null when no price of that moment is known. */
  value: Micros | null
}

/** The best YES bid and ask of a market at a moment. Null where nobody was there. */
export interface PositionMark {
  bid: Price | null
  ask: Price | null
}

interface Tally extends TradeTally {
  by: StatementTrade["by"]
  bot: string | null
  strategies: string[]
  orders: string[]
  entryTs: number
}

/** How a market ended, and when. */
export interface Ended {
  result: Ending | null
  ts: number
}

/** Who a fill is counted with. Where nobody asked for bots, the market alone. */
const ownerOf = ({ bot, by }: LedgerFill): string =>
  bot === undefined ? "" : (bot ?? `no bot, ${by}`)

const withOne = (list: string[], one: string | null | undefined): string[] =>
  !one || list.includes(one) ? list : [...list, one]

/** The fills of each trade added up, with the part that only closed what was held. */
function talliesOf(
  fills: readonly LedgerFill[],
  endOf: (ticker: string) => Ended | null
): Tally[] {
  const tallies = new Map<string, Required<Tally> & { held: number }>()
  for (const fill of [...fills].sort((a, b) => a.ts - b.ts)) {
    const { ticker, ts, qty, price, fee, by } = fill
    const key = `${ownerOf(fill)} ${ticker}`
    const tally = tallies.get(key) ?? {
      ...{ ticker, ts, result: endOf(ticker)?.result ?? null, fees: 0 },
      ...{ by, bot: fill.bot ?? null, strategies: [], orders: [] },
      ...{ entryTs: ts, held: 0 },
      ...{ yesQty: 0, yesValue: 0, noQty: 0, noValue: 0 },
      closed: { yesQty: 0, yesValue: 0, noQty: 0, noValue: 0 },
    }
    tallies.set(key, tally)
    const isYes = fill.book === "bid"
    const closes = Math.min(qty, Math.max(0, isYes ? -tally.held : tally.held))
    for (const [sums, part] of [
      [tally, qty],
      [tally.closed, closes],
    ] as const) {
      sums[isYes ? "yesQty" : "noQty"] += part
      sums[isYes ? "yesValue" : "noValue"] += part * price
    }
    tally.held += isYes ? qty : -qty
    tally.ts = ts
    tally.fees += fee
    tally.strategies = withOne(tally.strategies, fill.strategy)
    tally.orders = withOne(tally.orders, fill.orderId)
    if (tally.by !== by)
      tally.by = tally.by === null || by === null ? null : "both"
  }
  return [...tallies.values()].map(({ held: _, closed, ...tally }) =>
    closed.yesQty + closed.noQty > 0 ? { ...tally, closed } : tally
  )
}

/** A market that was sold again in full made what it made, whatever its result will be. */
function statementTrade(tally: Tally, end: Ended | null): StatementTrade {
  const { by, bot, strategies, orders, entryTs, ...sums } = tally
  const trade = tradeOf(sums)
  const isFlat = sums.yesQty === sums.noQty
  const pnl =
    isFlat && sums.result === null
      ? tradeOf({ ...sums, result: "yes" }).pnl
      : trade.pnl
  const proceeds = pnl === null ? null : pnl + trade.paid + trade.fees
  return {
    ...{ ...trade, pnl, by, bot, strategies, orders, entryTs, proceeds },
    exitTs:
      pnl === null
        ? null
        : isFlat
          ? trade.ts
          : Math.max(end?.ts ?? trade.ts, trade.ts),
    exitPrice:
      proceeds === null || trade.qty === 0
        ? null
        : Math.round(proceeds / trade.qty),
  }
}

/** Every trade of these fills, by its last fill. */
export const tradesOf = (
  fills: readonly LedgerFill[],
  endOf: (ticker: string) => Ended | null
): StatementTrade[] =>
  talliesOf(fills, endOf)
    .map((tally) => statementTrade(tally, endOf(tally.ticker)))
    .sort((a, b) => a.ts - b.ts)

/**
 * What these fills held when `atTs` came.
 *
 * @param markOf The offers in a market at that moment. Null when nobody knows them.
 */
export function openAt(
  fills: readonly LedgerFill[],
  endOf: (ticker: string) => Ended | null,
  atTs: number,
  markOf: (ticker: string) => PositionMark | null
): OpenPosition[] {
  const then = fills.filter(({ ts }) => ts <= atTs)
  return talliesOf(then, () => null).flatMap((tally): OpenPosition[] => {
    const { ticker, bot, by, entryTs, yesQty, noQty } = tally
    const held = yesQty - noQty
    const end = endOf(ticker)
    if (held === 0 || (end !== null && end.ts <= atTs)) return []
    const qty = Math.abs(held)
    const { paid, qty: bought } = tradeOf(tally)
    const mark = markOf(ticker)
    const side = held > 0 ? "yes" : "no"
    // Who holds YES sells at the bid, and who holds NO at what the ask leaves of a dollar.
    const offer = (side === "yes" ? mark?.bid : mark?.ask) ?? null
    return [
      {
        ...{ ticker, bot, by, side, qty, entryTs },
        cost: bought === 0 ? 0 : Math.round((paid * qty) / bought),
        value:
          offer === null
            ? null
            : qty * (side === "yes" ? offer : PRICE_ONE - offer),
      },
    ]
  })
}
