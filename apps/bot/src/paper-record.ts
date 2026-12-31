/** Counts what the paper run has shown, market by market, as the bot books the results. */
import type { PaperRecord } from "@ktrader/core/go-live/paper-record"
import { countMarket } from "@ktrader/core/go-live/paper-record"
import { isSaleOrder } from "@ktrader/core/risk/order-machine"

import type { Books } from "./saved"

/**
 * The record with a market whose result was just booked. Every order of the market is
 * over by then. The account is the run's own, so all that was bought there counts.
 */
export function recordWith(
  {
    paperRecord,
    mode,
    account,
    ledger,
    markets,
  }: Pick<Books, "paperRecord" | "mode" | "account" | "ledger" | "markets">,
  ticker: string,
  now: number
): PaperRecord | null {
  const position = account.positions[ticker]
  if (paperRecord === null || mode !== "paper" || !position) return paperRecord
  const bought = Object.values(ledger).filter(
    (tracked) =>
      tracked.order.ticker === ticker &&
      tracked.order.filledQty > 0 &&
      !isSaleOrder(tracked)
  )
  return countMarket(paperRecord, {
    ts: now,
    closeTs: markets[ticker]?.closeTs ?? now,
    orders: bought.length,
    qty: bought.reduce((sum, { order }) => sum + order.filledQty, 0),
    pnl: position.realized - position.fees,
  })
}
