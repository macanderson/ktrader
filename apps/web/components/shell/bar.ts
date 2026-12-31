/**
 * What the bar at the top shows on a page, besides what it has on every one: both accounts and
 * the chip with the open markets (`call-and-totals.tsx`). Only a page about Bitcoin's live odds has its
 * price there: every other page is about all the asset classes, or about another one.
 */
import { BITCOIN_15M } from "@ktrader/kalshi/coins"

import { contractWith, hasLiveOdds } from "@/app/trading/contracts"
import { isCurrent } from "@/components/shell/sections"

export interface Bar {
  /** Bitcoin's price. */
  hasPrice: boolean
  /** The clock of the 15-minute contract, and whether the bot's rule would buy it now. */
  hasCall: boolean
}

export function barOf(pathname: string): Bar {
  // Money in the window that is open: the page is about that contract.
  if (isCurrent("/flow", pathname)) return { hasPrice: true, hasCall: true }
  const facts = contractWith(/^\/markets\/([^/]+)$/.exec(pathname)?.[1] ?? "")
  return {
    hasPrice: facts !== null && hasLiveOdds(facts),
    hasCall: facts?.series === BITCOIN_15M.series,
  }
}
