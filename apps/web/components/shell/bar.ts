/**
 * What the bar at the top shows on a page. Only a page about Bitcoin's live odds has its
 * price there: every other page is about all the asset classes, or about another one.
 */
import { BITCOIN_15M } from "@ktrader/kalshi/coins"

import { contractWith, hasLiveOdds } from "@/app/trading/contracts"
import { isCurrent } from "@/components/shell/sections"

export interface Bar {
  /** Bitcoin's price. */
  hasPrice: boolean
  /** The clock and the call of the 15-minute contract. */
  hasCall: boolean
  /** What both accounts are worth. */
  hasTotals: boolean
}

export function barOf(pathname: string): Bar {
  // Money in the window that is open: the page is about that contract.
  if (isCurrent("/flow", pathname))
    return { hasPrice: true, hasCall: true, hasTotals: true }
  // These two pages say what an account is worth themselves.
  const hasTotals = pathname !== "/" && !isCurrent("/bots", pathname)
  const facts = contractWith(/^\/markets\/([^/]+)$/.exec(pathname)?.[1] ?? "")
  return {
    hasPrice: facts !== null && hasLiveOdds(facts),
    hasCall: facts?.series === BITCOIN_15M.series,
    hasTotals,
  }
}
