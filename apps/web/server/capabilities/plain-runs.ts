/** What a program reads of the list of bots and of a run's ledger. Reads nothing itself: `bot-list.ts` does. */
import type { LedgerSide, LedgerTrade } from "@ktrader/core/records/run-ledger"
import type { Comparison } from "@ktrader/core/strategy/compare"
import {
  type ContractChoice,
  choiceWords,
  EVERY_CONTRACT,
  isEveryContract,
} from "@ktrader/kalshi/contract-choice"
import type {
  EdgeEnds,
  MonthEnds,
  NothingProjected,
  ProjectedMonths,
} from "@ktrader/core/strategy/projected-months"

import { NO_STRATEGY } from "../../app/bots/against-words"
import {
  MONTH_NOTES,
  MONTH_RANGE,
  MONTH_VERDICT,
  NOTHING_PROJECTED,
  projectionSource,
} from "../../app/bots/month-words"
import type {
  BotLine,
  RunAgainst,
  RunLedger,
  RunLine,
  RunPart,
  RunTotals,
} from "../../app/bots/api"

import {
  at,
  inCents,
  inContracts,
  inDollars,
  inPercent,
  plainEnding,
} from "./plain"
import { plainActivity } from "./plain-compare"

/** An average in price units as cents, to a hundredth of one. */
const averageInCents = (value: number | null): number | null =>
  value === null ? null : inCents(Math.round(value))

const plainTotals = ({
  stats,
  heldToClose,
  sold,
  open,
  edge,
  odds,
  byEdge,
  gain3m,
  maxDrawdown,
}: RunTotals) => ({
  profitDollars: inDollars(stats.net),
  tradesOver: stats.settled,
  wins: stats.wins,
  losses: stats.losses,
  winPercent: inPercent(stats.winRate),
  neededWinPercent: inPercent(stats.neededWinRate),
  heldToTheClose: heldToClose,
  soldBefore: sold,
  paidDollars: inDollars(stats.paid),
  feesDollars: inDollars(stats.fees),
  returnPercent: inPercent(stats.returnOnPaid),
  largestFallDollars: inDollars(maxDrawdown),
  open: { trades: open.trades, paidDollars: inDollars(open.paid) },
  averageEdgeAtTheTradeCents: averageInCents(edge),
  averageOddsAtTheTradePercent: inPercent(odds),
  ifEveryEdgeCameTrue: byEdge && {
    expectedDollars: inDollars(byEdge.expected),
    madeDollars: inDollars(byEdge.made),
  },
  averageGainAfter3MinutesCents: averageInCents(gain3m),
})

const plainComparison = (profit: Comparison) =>
  "difference" in profit
    ? {
        verdict: profit.kind,
        differenceForOneContractCents: averageInCents(profit.difference),
        marginCents: averageInCents(profit.margin),
      }
    : profit

export const plainAgainst = (against: RunAgainst) =>
  against === "no_strategy"
    ? { nothingToCompare: NO_STRATEGY }
    : against && {
        trades: against.trades && {
          ...against.trades,
          expected: Math.round(against.trades.expected * 10) / 10,
          margin: Math.round(against.trades.margin * 10) / 10,
          ratio: Math.round(against.trades.ratio * 100) / 100,
        },
        profit: plainComparison(against.profit),
        money: against.money && {
          madeDollars: inDollars(against.money.made),
          testsPromisedDollars: inDollars(against.money.promised),
        },
        testedEdgeCents: averageInCents(against.testedEdge),
      }

export const plainLine = (line: RunLine) => ({
  run: line.id,
  bot: line.bot,
  mode: line.mode,
  started: at(line.startedTs),
  ended: at(line.endedTs),
  stopReason: line.stopReason,
  ...plainTotals(line.totals),
  againstTheTests: plainAgainst(line.against),
})

/**
 * The newest run of a bot in `bots_list`, in few letters: a model sees the first 40,000 of an answer
 * (`forModel`), and all bots have to fit. What says nothing is left out: the end of a run that goes
 * on, and the mode where the bot's money says it. `bot_ledger` has every number of the same run.
 */
export const plainNewest = ({
  id,
  mode,
  totals,
  against,
  ...line
}: RunLine) => ({
  run: id,
  ...(mode === "demo" && { mode }),
  started: at(line.startedTs),
  ...(line.endedTs !== null && {
    ended: at(line.endedTs),
    stopReason: line.stopReason,
  }),
  profitDollars: inDollars(totals.stats.net),
  tradesOver: totals.stats.settled,
  winPercent: inPercent(totals.stats.winRate),
  largestFallDollars: inDollars(totals.maxDrawdown),
  // The list is never narrowed to contracts, so there is always a strategy.
  againstTheTests: against !== "no_strategy" &&
    against && {
      trades: against.trades?.verdict ?? null,
      profit: against.profit.kind,
      testsPromisedDollars: against.money
        ? inDollars(against.money.promised)
        : null,
    },
})

const plainMonthEnds = ({ low, middle, high }: MonthEnds) => ({
  lowDollars: inDollars(low),
  middleDollars: inDollars(middle),
  highDollars: inDollars(high),
})

const plainEdgeEnds = ({ low, middle, high }: MonthEnds) => ({
  lowCents: averageInCents(low),
  middleCents: averageInCents(middle),
  highCents: averageInCents(high),
})

const plainEdges = <Ends>(
  { whole, half, none }: EdgeEnds,
  plain: (ends: MonthEnds) => Ends
) => ({
  withAllOfTheEdge: plain(whole),
  withHalfOfTheEdge: plain(half),
  withNoEdge: plain(none),
})

/** What the run made in each month beside what the tests had projected for it. Whoever tells the sums tells the source with them. */
const plainProjected = ({ basis, months }: ProjectedMonths) => ({
  restsOn: projectionSource(basis),
  range: MONTH_RANGE,
  howFarToTrustAVerdict: MONTH_VERDICT,
  months: months.map(({ month, days, trades, made, rest, ...one }) => ({
    month,
    days: Math.round(days * 10) / 10,
    isWholeMonth: one.isWhole,
    tradesOver: trades,
    madeDollars: inDollars(made),
    ...(rest.trades > 0 && {
      leftOutBecauseNoTestProjectedThem: {
        tradesOver: rest.trades,
        madeDollars: inDollars(rest.made),
      },
    }),
    markets: {
      found: one.markets.found,
      projected: Math.round(one.markets.projected * 10) / 10,
    },
    projectedAtTheseMarkets: one.projected && {
      lowDollars: inDollars(one.projected.low),
      highDollars: inDollars(one.projected.high),
      ...plainEdges(one.projected, plainMonthEnds),
    },
    forOneContract: one.edge && {
      madeCents: averageInCents(one.edge.made),
      ...plainEdges(one.edge, plainEdgeEnds),
    },
    verdictOnTheEdge: one.verdict,
    ...(MONTH_NOTES[one.verdict] !== null && {
      verdictInWords: MONTH_NOTES[one.verdict],
    }),
  })),
})

/** Null when the tests could not be read. */
const plainMonths = (months: ProjectedMonths | NothingProjected | null) =>
  typeof months === "string"
    ? { nothingProjected: NOTHING_PROJECTED[months] }
    : months && plainProjected(months)

const plainPart = (part: RunPart) => ({
  strategy: part.strategy,
  id: part.leg,
  trades: part.contracts,
  series: part.series,
  ...plainTotals(part.totals),
  againstTheTests: plainAgainst(part.against),
})

const plainSide = (side: LedgerSide) => ({
  time: at(side.fromTs),
  contracts: inContracts(side.qty),
  averagePriceCents: averageInCents(side.price),
  dollars: inDollars(side.value),
  feesDollars: inDollars(side.fees),
})

const ENDS = {
  open: "still open",
  held: "held to the close",
  sold: "sold before the close",
  partly_sold: "one part sold, the other held to the close",
} as const satisfies Record<LedgerTrade["end"], string>

const plainLedgerTrade = (trade: LedgerTrade) => ({
  ticker: trade.ticker,
  strategy: trade.leg,
  contract: trade.side,
  bought: plainSide(trade.bought),
  sold: trade.sold && plainSide(trade.sold),
  ended: ENDS[trade.end],
  contractsHeld: inContracts(trade.held),
  closes: at(trade.closeTs),
  result: plainEnding(trade.result),
  paidOutDollars: inDollars(trade.payout),
  profitDollars: inDollars(trade.pnl),
  edgeAtTheTradeCents: averageInCents(trade.edge),
  oddsAtTheTradePercent: inPercent(trade.odds),
  gainAfter3MinutesCents: averageInCents(trade.gain3m),
  coinDollarsAtTheBuy: trade.spot && Math.round(trade.spot * 1e6) / 1e6,
  strike: trade.strike && {
    yesWinsFromDollars: trade.strike.floor,
    yesWinsUpToDollars: trade.strike.cap,
  },
  distanceToTheStrikeAtTheBuy: trade.gap && {
    dollars: Math.round(trade.gap.dollars * 1e6) / 1e6,
    percent: Math.round(trade.gap.share * 1e6) / 1e4,
    sideThatWinsIfItStays: trade.gap.side,
  },
})

export const plainLedger = (
  { now, bot, series, runs, run }: RunLedger,
  most: number,
  choice: ContractChoice = EVERY_CONTRACT
) => ({
  time: at(now),
  bot: bot.id,
  name: bot.name,
  contracts: choiceWords(choice) ?? "All contracts",
  seriesToChooseFrom: series,
  run: run && {
    ...plainLine(run),
    everyContract:
      isEveryContract(choice) || !run.every ? null : plainTotals(run.every),
    monthsAgainstTheProjection:
      run.against === "no_strategy"
        ? { nothingProjected: NO_STRATEGY }
        : plainMonths(run.months ?? null),
    strategies: run.parts.map(plainPart),
    trades: run.trades.slice(0, most).map(plainLedgerTrade),
    tradesLeftOut: Math.max(0, run.trades.length - most),
    ...(run.did && { whatTheBotDid: plainActivity(run.did) }),
    ...(!run.knowsEdges && {
      edges: "The signal log did not answer, so no trade says its edge.",
    }),
  },
  runs: runs.map(plainLine),
})

export const plainBot = ({
  bot,
  state,
  isOn,
  strategy,
  account,
  run,
}: BotLine) => ({
  bot: bot.id,
  name: bot.name,
  money: bot.side,
  onlySeries: bot.series,
  sharePercent: bot.share === null ? null : bot.share / 100,
  state: state.word,
  ...(state.trouble && { trouble: state.line }),
  isAllowedToTrade: isOn,
  trades: strategy,
  accountDollars: inDollars(account),
  newestRun: run && plainNewest(run),
})
