/**
 * The reader behind `account_statement`: the statement of the Reports page for an agent,
 * with money in dollars, prices in cents and times as ISO 8601. `app/reports/load.ts` reads
 * it for both.
 */
import { PULSE_KEYS } from "@ktrader/core/records/pulse"
import type { PulseKey } from "@ktrader/core/records/pulse"
import type { Statement } from "@ktrader/core/records/statement"
import type { CashLine } from "@ktrader/core/records/statement-cash"

import { readStatement } from "../../app/reports/load"
import { statementTools } from "../../app/reports/tools"

import { no, yes } from "./handler"
import type { Readers } from "./handler"
import {
  at,
  inCents,
  inContracts,
  inDollars,
  inPercent,
  plainTrade,
  plainTradeStats,
} from "./plain"
import { askedPeriod } from "../../app/api/bot/period"

/** The numbers of the pulse that are a share from 0 to 1, and the one that is a count. The rest is money. */
const SHARES: ReadonlySet<PulseKey> = new Set(["return", "winRate"])
const COUNTS: ReadonlySet<PulseKey> = new Set(["trades"])

const plainAmount = (key: PulseKey, value: number | null): number | null =>
  value === null
    ? null
    : SHARES.has(key)
      ? inPercent(value)
      : COUNTS.has(key)
        ? value
        : inDollars(value)

const unitOf = (key: PulseKey): "percent" | "count" | "dollars" =>
  SHARES.has(key) ? "percent" : COUNTS.has(key) ? "count" : "dollars"

const plainPulse = ({ period, before, metrics }: Statement["pulse"]) => ({
  period,
  // Null when the period begins with the account: there is nothing to hold it against.
  heldAgainst: before,
  numbers: Object.fromEntries(
    PULSE_KEYS.map((key) => {
      const { value, before: was, change, verdict } = metrics[key]
      return [
        key,
        {
          unit: unitOf(key),
          now: plainAmount(key, value),
          before: plainAmount(key, was),
          change: plainAmount(key, change),
          verdict,
        },
      ]
    })
  ),
})

const plainConfirm = (line: Statement["confirms"][number]) => ({
  time: at(line.ts),
  ...{ fill: line.id, order: line.orderId, ticker: line.ticker },
  ...{ action: line.action, side: line.side },
  contracts: inContracts(line.qty),
  priceCents: inCents(line.price),
  isMaker: line.maker,
  placedBy: line.by,
  cashDollars: inDollars(line.cash),
  feeDollars: inDollars(line.fee),
  balanceAfterDollars: inDollars(line.balance),
})

const plainLine = (line: CashLine) =>
  line.kind === "trade"
    ? { kind: "trade" as const, ...plainConfirm(line) }
    : {
        kind: line.kind,
        time: at(line.ts),
        ...(line.kind === "settlement"
          ? { ticker: line.ticker, result: line.result }
          : { method: line.method, state: line.state }),
        cashDollars: inDollars(line.cash),
        feeDollars: inDollars(line.fee),
        balanceAfterDollars: inDollars(line.balance),
      }

/** The newest `most` of a list that has the oldest first, the newest first. */
const newest = <T>(list: readonly T[], most: number): T[] =>
  list.slice(Math.max(0, list.length - most)).reverse()

export const statementReaders: Pick<Readers, "account_statement"> = {
  async account_statement(
    { from = null, to = null, manual, balances, most },
    { viewer, tools: { openDb } }
  ) {
    const period = askedPeriod(from, to)
    if (!period.ok) return period
    const answer = await readStatement(
      await statementTools({ viewer, openDb }),
      {
        ...period.value,
        manual,
        balances,
      }
    )
    if (answer.state !== "ready") return no(503, answer.state, answer.problem)
    const { statement, today, readTs } = answer
    const { trades, confirms, ledger, cash, fall } = statement
    return yes({
      readFromKalshi: at(readTs),
      today,
      period: statement.period,
      countsTradesPlacedByHand: statement.manual,
      showsBalances: statement.balances,
      // False when Kalshi's lists did not say who placed every order: then nothing was left out.
      canTellTradesPlacedByHand: statement.tellsManual,
      leftOutAsPlacedByHand: statement.leftOut,
      againstThePeriodBefore: plainPulse(statement.pulse),
      trades: plainTradeStats(statement.stats),
      largestFallByTrade: fall && {
        dollars: inDollars(fall.amount),
        fromTime: at(fall.fromTs),
        toTime: at(fall.toTs),
      },
      byDay: statement.days.map((one) => ({
        ...{ day: one.day, trades: one.trades },
        ...{
          wins: one.wins,
          losses: one.losses,
          waitingForResult: one.waiting,
        },
        ...{
          paidDollars: inDollars(one.paid),
          feesDollars: inDollars(one.fees),
        },
        profitDollars: inDollars(one.net),
        profitSoFarDollars: inDollars(one.soFar),
      })),
      bySeries: statement.series.map(({ paid, fees, net, ...counts }) => ({
        ...counts,
        ...{ paidDollars: inDollars(paid), feesDollars: inDollars(fees) },
        profitDollars: inDollars(net),
      })),
      cash: cash && {
        balanceAtStartDollars: inDollars(cash.opening),
        depositsDollars: inDollars(cash.deposits),
        // Taken off the deposits before they arrived.
        depositFeesDollars: inDollars(cash.depositFees),
        withdrawalsDollars: inDollars(cash.withdrawals),
        creditsDollars: inDollars(cash.credits),
        tradesAndPaidMarketsDollars: inDollars(cash.trading),
        feesDollars: inDollars(cash.fees),
        balanceAtEndDollars: inDollars(cash.closing),
        // What Kalshi's lists do not explain of today's cash. It is in every balance.
        unexplainedDollars: inDollars(cash.unexplained),
      },
      // The newest first. Ask with an earlier "to" to see the ones before.
      newestTrades: newest(trades, most).map((trade) => ({
        ...plainTrade(trade),
        placedBy: trade.by,
      })),
      olderTradesNotShown: Math.max(0, trades.length - most),
      newestConfirmations: newest(confirms, most).map(plainConfirm),
      olderConfirmationsNotShown: Math.max(0, confirms.length - most),
      newestCashLines: ledger && newest(ledger, most).map(plainLine),
      olderCashLinesNotShown: ledger && Math.max(0, ledger.length - most),
    })
  },
}
