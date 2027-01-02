/**
 * The reader behind `account_statement`: the statement of the Reports page for an agent,
 * with money in dollars, prices in cents and times as ISO 8601. `app/reports/load.ts` reads
 * it for both.
 */
import { PULSE_KEYS } from "@ktrader/core/records/pulse"
import type { PulseKey } from "@ktrader/core/records/pulse"
import type { Statement } from "@ktrader/core/records/statement"
import type { CashLine } from "@ktrader/core/records/statement-cash"
import { METRICS } from "@ktrader/core/records/statement-performance"
import type {
  OpenPosition,
  StatementTrade,
} from "@ktrader/core/records/statement-trades"
import { isSealedTicker, SEALED_WORDS } from "@ktrader/live/jobs/seal"

import {
  type ReadyStatement,
  type StatementAsk,
  statusOfNone,
} from "../../app/reports/api"
import { readStatement } from "../../app/reports/load"
import { statementTools } from "../../app/reports/tools"
import { accountWords, isTransfer, periodWords } from "../../app/reports/words"
import type { Answer } from "../http"
import { addEntries, keepStatement, removeEntry } from "../statements"

import { detail, plan } from "./change-words"
import { no, yes } from "./handler"
import type { Changes, Context, Readers } from "./handler"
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
          : {
              ...{ method: line.method, state: line.state },
              ...{ source: line.source, id: line.id },
            }),
        cashDollars: inDollars(line.cash),
        feeDollars: inDollars(line.fee),
        balanceAfterDollars: inDollars(line.balance),
      }

/** The newest `most` of a list that has the oldest first, the newest first. */
const newest = <T>(list: readonly T[], most: number): T[] =>
  list.slice(Math.max(0, list.length - most)).reverse()

const plainStatementTrade = (trade: StatementTrade) => ({
  ...plainTrade(trade),
  placedBy: trade.by,
  ...{ bot: trade.bot, strategies: trade.strategies, orders: trade.orders },
  enteredAt: at(trade.entryTs),
  endedAt: at(trade.exitTs),
  cameBackDollars: inDollars(trade.proceeds),
  averagePriceOutCents: inCents(trade.exitPrice),
})

const plainOpen = (one: OpenPosition) => ({
  ...{ ticker: one.ticker, bot: one.bot, placedBy: one.by, side: one.side },
  contracts: inContracts(one.qty),
  costDollars: inDollars(one.cost),
  // What they could have been sold for then, before fees. Null when nobody knows.
  worthThenDollars: inDollars(one.value),
  since: at(one.entryTs),
})

const plainPerformance = ({ statement, orders }: ReadyStatement) => {
  const { groups, heldMs, fall, ...all } = statement.performance
  return {
    profitBeforeFeesDollars: inDollars(all.gross),
    feesDollars: inDollars(all.fees),
    profitAfterFeesDollars: inDollars(all.net),
    contracts: inContracts(all.contracts),
    medianWinDollars: inDollars(all.medianWin),
    medianLossDollars: inDollars(all.medianLoss),
    profitPerTradeDollars: inDollars(all.perTrade),
    profitPerContractCents: inCents(all.perContract),
    averageMinutesHeld: heldMs && Math.round(heldMs.average / 60_000),
    medianMinutesHeld: heldMs && Math.round(heldMs.median / 60_000),
    largestFall: fall && {
      dollars: inDollars(fall.amount),
      lowestAt: at(fall.lowTs),
      madeUpAt: at(fall.backTs),
      lastedHours: Math.round(fall.lastedMs / 360_000) / 10,
    },
    // Null with fewer than 30 days: too few say nothing.
    daysFromFirstToLastTrade: all.spanDays,
    sharpeRatio: all.sharpe,
    sortinoRatio: all.sortino,
    timeWeightedReturnPercent: inPercent(all.timeWeighted),
    ordersFilledPercent: inPercent(orders?.fillRate ?? null),
    orders: orders && {
      ...{ sent: orders.sent, filled: orders.filled },
      ...{ filledInPart: orders.partly, notFilled: orders.unfilled },
    },
    groups: Object.fromEntries(
      Object.entries(groups).map(([name, rows]) => [
        name,
        rows.map(({ contracts, paid, fees, net, ...counts }) => ({
          ...counts,
          contracts: inContracts(contracts),
          paidDollars: inDollars(paid),
          feesDollars: inDollars(fees),
          profitDollars: inDollars(net),
        })),
      ])
    ),
  }
}

/**
 * The lines of a statement that an agent may see. What the bots made on sealed markets is open to
 * agents (`docs/jobs.md`, "The sealed weeks"), but a statement also has every trade of a person and
 * how each market ended, so it lists none of them. A balance after each line would give them away.
 */
function withoutSealedLines(
  { trades, confirms, ledger, open, stats }: Statement,
  now: number
) {
  const isShut = (ticker: string): boolean =>
    isSealedTicker(ticker, now, "agent")
  const isOpen = ({ ticker }: { ticker: string }): boolean => !isShut(ticker)
  const isOpenLine = (line: CashLine): boolean =>
    isTransfer(line) || isOpen(line)
  const isWhole =
    [...trades, ...confirms, ...open].every(isOpen) &&
    (ledger ?? []).every(isOpenLine)
  const plain = <T extends { balance: number | null }>(lines: T[]): T[] =>
    isWhole ? lines : lines.map((line) => ({ ...line, balance: null }))
  return {
    isWhole,
    trades: trades.filter(isOpen),
    confirms: plain(confirms.filter(isOpen)),
    ledger: ledger && plain(ledger.filter(isOpenLine)),
    open: open.filter(isOpen),
    best: stats.best && isOpen(stats.best) ? stats.best : null,
    worst: stats.worst && isOpen(stats.worst) ? stats.worst : null,
  }
}

/** The statement that an agent asks for, read as an agent. */
async function readAsked(
  {
    from = null,
    to = null,
    bots = null,
    ...asked
  }: Omit<StatementAsk, "bots" | "from" | "to"> & {
    from?: string | null | undefined
    to?: string | null | undefined
    bots?: string[] | null | undefined
  },
  { viewer, tools: { store, openDb } }: Context
): Promise<Answer<ReadyStatement>> {
  const period = askedPeriod(from, to)
  if (!period.ok) return period
  const answer = await readStatement(
    await statementTools({ viewer, store, openDb }, "agent"),
    { ...period.value, ...asked, bots }
  )
  return answer.state === "ready"
    ? yes(answer)
    : no(statusOfNone(answer.state), answer.state, answer.problem)
}

export const statementReaders: Pick<Readers, "account_statement"> = {
  async account_statement({ most, ...asked }, context) {
    const read = await readAsked(asked, context)
    if (!read.ok) return read
    const { statement, today, readTs, money, chosen, tests, problems } =
      read.value
    const { cash, fall } = statement
    const { trades, confirms, ledger, open, best, worst, isWhole } =
      withoutSealedLines(statement, context.tools.now())
    return yes({
      account: accountWords(read.value),
      isPlayMoney: money === "paper",
      bots: chosen,
      // When Kalshi was read, or on paper ktrader's own record.
      readFromKalshi: at(readTs),
      problems,
      ...(!isWhole && {
        sealed: `${SEALED_WORDS} So their trades, confirmations and lines of the cash are not listed here, and no balance after a line. The sums hold them.`,
      }),
      today,
      period: statement.period,
      countsTradesPlacedByHand: statement.manual,
      showsBalances: statement.balances,
      // False when Kalshi's lists did not say who placed every order: then nothing was left out.
      canTellTradesPlacedByHand: statement.tellsManual,
      leftOutAsPlacedByHand: statement.leftOut,
      againstThePeriodBefore: plainPulse(statement.pulse),
      trades: plainTradeStats({ ...statement.stats, best, worst }),
      largestFallByTrade: fall && {
        dollars: inDollars(fall.amount),
        fromTime: at(fall.fromTs),
        toTime: at(fall.toTs),
      },
      performance: plainPerformance(read.value),
      againstTheTests: tests && {
        bot: tests.bot,
        byDay: tests.days.map(({ day, made, promised }) => ({
          day,
          madeSoFarDollars: inDollars(made),
          promisedSoFarDollars: inDollars(promised),
        })),
      },
      openAtTheEnd: open.map(plainOpen),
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
        interestDollars: inDollars(cash.interest),
        movesDollars: inDollars(cash.moves),
        playMoneyPutInDollars: inDollars(cash.started),
        // After feesDollars. Trades and markets that paid, those placed by hand too.
        tradesAndPaidMarketsDollars: inDollars(cash.trading),
        feesDollars: inDollars(cash.fees),
        balanceAtEndDollars: inDollars(cash.closing),
        // What changed in the period and stands in no list. Without it the lines do not add up.
        unexplainedDollars: inDollars(cash.unexplained),
        // The same from before the period. It is in the balance at the start.
        unexplainedBeforeDollars: inDollars(cash.unexplainedBefore),
      },
      // The newest first. Ask with an earlier "to" to see the ones before.
      newestTrades: newest(trades, most).map(plainStatementTrade),
      olderTradesNotShown: Math.max(0, trades.length - most),
      newestConfirmations: newest(confirms, most).map(plainConfirm),
      olderConfirmationsNotShown: Math.max(0, confirms.length - most),
      newestCashLines: ledger && newest(ledger, most).map(plainLine),
      olderCashLinesNotShown: ledger && Math.max(0, ledger.length - most),
      meanings: Object.fromEntries(METRICS),
    })
  },
}

export const statementChanges: Pick<
  Changes,
  "statement_save" | "statement_entries_add" | "statement_entry_remove"
> = {
  statement_save: {
    prepare: ({ money, from, to, balances }) =>
      Promise.resolve(
        plan(
          "Make a statement and put it into the library.",
          detail("Account", money === "paper" ? "Paper" : "Kalshi"),
          detail("Days", `${from ?? "the beginning"} to ${to ?? "today"}`),
          detail("Balances", balances ? "Shown" : "Left out")
        )
      ),
    async run(asked, context) {
      const read = await readAsked(asked, context)
      if (!read.ok) return read
      const { store, now, newId } = context.tools
      const card = await keepStatement(
        read.value,
        { store, viewer: context.viewer },
        {
          ...{ now: now(), id: newId() },
          conversation: context.conversation ?? null,
        }
      )
      context.onReport?.(card)
      return yes(
        `Made the statement of ${periodWords(read.value.statement.period)}. Its id is ${card.id}, and it is at /library/${card.id}.`
      )
    },
  },
  statement_entries_add: {
    prepare: ({ entries }) =>
      Promise.resolve(
        plan(
          "Enter lines of cash that Kalshi lists nowhere. No money moves.",
          ...entries
            .slice(0, 20)
            .map(({ day, kind, amount, note }) =>
              detail(day, `${kind} of $${amount}${note ? `: ${note}` : ""}`)
            ),
          detail("Lines", String(entries.length))
        )
      ),
    async run({ entries }, { viewer, tools }) {
      const done = await addEntries(
        entries,
        { store: tools.store, viewer },
        tools.now()
      )
      return done.ok
        ? yes(
            `Added ${done.value.added}${done.value.there === 0 ? "" : `, and ${done.value.there} were there already`}.`
          )
        : done
    },
  },
  statement_entry_remove: {
    prepare: ({ id }) =>
      Promise.resolve(
        plan("Take an entered line of cash back.", detail("Line", id))
      ),
    async run({ id }, { viewer, tools }) {
      const done = await removeEntry(id, { store: tools.store, viewer })
      return done.ok ? yes("Took the line back.") : done
    },
  },
}
