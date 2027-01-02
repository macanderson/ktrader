/**
 * What a run did, in the four numbers that were once taken for each other: a bot that checks
 * 10,000 minutes, buys in 40 of them, sends 52 orders and holds 900 contracts is healthy, and
 * whoever reads only one of these thinks that it hardly trades.
 */
import type { Qty } from "../units"
import type { LedgerTrade } from "./run-ledger"
import { sumsOf } from "./turn-counts"
import type { Tally } from "./turn-counts"

export interface Activity {
  /** Looks at one market, once a minute for most rules. Of a rule without turns only those that sent an order. Null when the bot did not count this run. */
  checked: number | null
  /** Of those: the rule wanted to buy (`TallySums.cheap`). */
  cheap: number | null
  /** Orders that left the bot. */
  orders: number | null
  /** What the run bought, also what it sold again. */
  contracts: Qty
}

/** @param tally The counts of this run, from the status of its bot (`TurnReport.run`). Null when the status is about another run. */
export function activityOf(
  tally: Tally | null,
  trades: readonly Pick<LedgerTrade, "bought">[]
): Activity {
  const sums = tally && sumsOf(tally)
  return {
    checked: sums?.looks ?? null,
    cheap: sums?.cheap ?? null,
    orders: sums?.sent ?? null,
    contracts: trades.reduce((sum, { bought }) => sum + bought.qty, 0),
  }
}
