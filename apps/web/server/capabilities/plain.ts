/**
 * The backend's own records in the units that a person says: dollars, cents, whole
 * contracts and times as text. A model reads 5_250_000 micro-dollars wrong sooner or later.
 */
import type {
  BacktestStats,
  Micros,
  Order,
  RiskLimits,
  Rule,
  StopReason,
} from "@ktrader/core"
import type { KScores, ReplayEnds } from "@ktrader/core/account"
import type { MoneyShares } from "@ktrader/core/money"
import { movesCash } from "@ktrader/core/money"
import type {
  BotTrade,
  OrderStats,
  TradeGroup,
  TradeStats,
} from "@ktrader/core/records/bot-trades"
import type {
  PaperTotals,
  PaperVerdict,
} from "@ktrader/core/go-live/paper-record"
import { ruleInWords } from "@ktrader/core/rules/describe"
import { predictionsBalance } from "@ktrader/core/predictions-balance"
import { DOLLAR } from "@ktrader/core/units"
import type { BotPlan, Ending, MarketKind } from "@ktrader/core"
import { botsPositions, canMoveCash } from "@ktrader/core/bot"
import { growsFrom, type PlanLeg } from "@ktrader/core/plan-legs"
import { isLostLook, sumsOf } from "@ktrader/core/records/turn-counts"
import type { Tally } from "@ktrader/core/records/turn-counts"
import type { TradedPart } from "@ktrader/core/strategy/traded-parts"
import { COINS } from "@ktrader/kalshi/coins"
import {
  choiceWords,
  type ContractChoice,
  EVERY_CONTRACT,
  isChosen,
  isEveryContract,
} from "@ktrader/kalshi/contract-choice"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { contractName } from "@ktrader/ui/lib/words"

import type {
  BotReading,
  PeriodReport,
  RecordSums,
  RunView,
  SetupTests,
  TradeRecord,
} from "../../app/bot/api"
import {
  isLossShare,
  LIMIT_FIELDS,
  limitWords,
  shareWords as shareOfAccount,
} from "../../app/bot/limits"
import type { LimitField } from "../../app/bot/limits"
import {
  boundsSentence,
  followsSentence,
  settingsNow,
  sizingSentence,
} from "../../app/bot/money"
import { planKey } from "@ktrader/core/plan-key"
import { isMoving } from "@ktrader/core/release"
import { percentOf, strategyOf } from "../../app/bot/plan-set"
import { legName, stakeWords } from "../../app/bot/plan-words"
import { nightFacts, withoutNightWords } from "../../app/bot/night-words"
import { isPlanUnknown, lostOrders } from "../../app/bot/reading"
import { type SetupChoice, setupWords } from "../../app/bot/setup-words"
import { setupsWithout } from "../../app/bot/setups"
import { clockWords, saveWords, speedWords } from "../../app/bot/speed-words"
import { lookWords, orderWords, reasonTitle } from "../../app/bot/turn-words"
import {
  elsewhereWords,
  runningWords,
  strategyName,
  strategyNow,
  versionWith,
} from "../../app/bot/words"
import { marketName, nameInSentence } from "../../app/strategies/markets"
import { projectionWords } from "../../components/strategy-results/projection-words"
import type { RunMoney } from "@ktrader/core/account"

import { sizesNote } from "../../lib/backtest/left-out-sizes"

import { plainMarkets } from "./bot-sets"

/** Cents, contracts and dollars all have two decimals in their stored units, or six. */
const HUNDREDTHS = 100

type ReadyRecord = Extract<TradeRecord, { state: "ready" }>
type Maybe<T> = T extends null ? null : number

export const inDollars = <T extends Micros | null>(value: T): Maybe<T> =>
  (value === null ? null : value / DOLLAR) as Maybe<T>
/** A price of 1/10,000 dollar as cents. */
export const inCents = <T extends number | null>(value: T): Maybe<T> =>
  (value === null ? null : value / HUNDREDTHS) as Maybe<T>
export const inContracts = (qty: number): number => qty / HUNDREDTHS
/** Odds from 0 to 1 as percent, to a tenth. */
export const inPercent = <T extends number | null>(value: T): Maybe<T> =>
  (value === null ? null : Math.round(value * 1_000) / 10) as Maybe<T>
export const at = <T extends number | null | undefined>(
  ts: T
): string | null => (ts == null ? null : new Date(ts).toISOString())

/** The side that won. A market that was settled in between says what each YES contract paid. */
export const plainEnding = (
  ending: Ending | null
): "yes" | "no" | { yesPaidCents: number } | null =>
  typeof ending === "number" ? { yesPaidCents: inCents(ending) } : ending

/** What a contract makes, from micro-dollars to hundredths of a cent. */
const microsInCents = (value: Micros | null): number | null =>
  value === null ? null : Math.round((value / DOLLAR) * 10_000) / 100

const plainPaperTotals = (totals: PaperTotals) => ({
  orders: totals.orders,
  contracts: inContracts(totals.qty),
  days: totals.days,
  profitDollars: inDollars(totals.pnl),
  centsAContractAfterFees: microsInCents(totals.perContract),
  plusOrMinusCents: microsInCents(totals.margin),
})

const plainVerdict = (verdict: PaperVerdict) => ({
  time: at(verdict.ts),
  result: verdict.result,
  ...plainPaperTotals(verdict),
  largestFallDollars: inDollars(verdict.fall),
  passesAboveCentsAContract: microsInCents(verdict.lines.perContract),
  deepFallDollars: inDollars(verdict.lines.fall),
  ordersSinceTheLastVerdict: plainPaperTotals(verdict.since),
})

const WINDOW_MS = 15 * 60_000

/** "3 PM above $50,300", "2:15 – 2:30 PM": a contract as the pages name it. */
export const contractWords = (market: {
  kind: MarketKind
  closeTs: number
  floorStrike: number | null
  capStrike: number | null
  ticker: string
}): string =>
  contractName({
    ...market,
    openTs: market.closeTs - WINDOW_MS,
    label: market.ticker,
    title: market.ticker,
  })

/** A limit in words. A share of the account takes the place of the sum of the same name. */
export function limitNow(
  field: LimitField,
  limits: RiskLimits,
  shares: MoneyShares = {}
): string {
  const share = isLossShare(field.key) ? shares[field.key] : undefined
  return share !== undefined && isLossShare(field.key)
    ? shareOfAccount(field.key, share)
    : limitWords(field, limits[field.key])
}

export const plainLimits = (
  limits: RiskLimits,
  shares?: MoneyShares
): Record<string, string> =>
  Object.fromEntries(
    LIMIT_FIELDS.map((field) => [field.label, limitNow(field, limits, shares)])
  )

export const plainRule = (rule: Rule): string => ruleInWords(rule).sentence

/** What a plan trades. A plan of one rule trades the series for its kind of contract. */
export const plainPlan = (plan: BotPlan) =>
  plan.kind === "set"
    ? plan.legs.map((leg) => ({
        id: leg.id,
        ref: strategyOf(leg.rule),
        strategy: legName(leg.rule),
        on: legMarkets(leg),
        markets: plainMarkets(leg.markets),
        rule: plainRule(leg.rule),
      }))
    : [
        {
          ref: strategyOf(plan.rule),
          strategy: legName(plan.rule),
          rule: plainRule(plan.rule),
        },
      ]

/** "Bitcoin: 100% of the stake, Ethereum: 25% of the stake to start, then up or down with what it earns". */
export const legMarkets = ({
  rule,
  markets,
}: Pick<PlanLeg, "rule" | "markets">): string =>
  markets
    .map(
      (market) =>
        `${nameInSentence(marketName(market.series, rule))}: ${percentOf(market.share)}% of the stake${
          growsFrom(market) < 1
            ? " to start, then up or down with what it earns"
            : ""
        }`
    )
    .join(", ")

export const NO_SUCH_COIN = `This coin is not followed. These are: ${COINS.map(({ id }) => id).join(", ")}.`

export const plainOrder = (order: Order) => ({
  clientId: order.clientId,
  ticker: order.ticker,
  does: order.book === "bid" ? "buys YES or sells NO" : "buys NO or sells YES",
  yesPriceCents: inCents(order.price),
  contracts: inContracts(order.qty),
  filled: inContracts(order.filledQty),
  averageYesPriceCents: inCents(order.avgPrice),
  feesDollars: inDollars(order.fees),
  status: order.status,
  created: at(order.createdTs),
  reason: order.reason,
  error: order.error,
})

export const plainStats = (stats: BacktestStats) => ({
  trades: stats.trades,
  markets: stats.markets,
  days: stats.days,
  centsAContractAfterFees: inCents(stats.net),
  plusOrMinusCents: inCents(stats.margin),
  standardErrorsAboveZero: stats.t,
  winPercent: inPercent(stats.winRate),
  averagePaidCents: inCents(stats.avgPaid),
  profitDollars: inDollars(stats.pnl),
  feesDollars: inDollars(stats.fees),
  largestFallDollars: inDollars(stats.maxDrawdown),
  worstDayDollars: inDollars(stats.worstDay),
  bestDayDollars: inDollars(stats.bestDay),
})

/** What an account of this dataset says before its sums. Nothing where the sizes count. */
export const sizesField = (datasetId: string): { sizesLeftOut?: string } => {
  const note = sizesNote(datasetId)
  return note === null ? {} : { sizesLeftOut: note }
}

const plainEnds = ({ low, middle, high }: ReplayEnds) => ({
  worstTwentiethDollars: inDollars(low),
  middleDollars: inDollars(middle),
  bestTwentiethDollars: inDollars(high),
})

/** What a projection rests on, and what it is with a weaker edge. Whoever tells the sums tells this with them. */
const plainBasis = ({ basis, weaker }: KScores) => ({
  withHalfOfTheEdge: weaker ? plainEnds(weaker.half) : null,
  withNoEdge: weaker ? plainEnds(weaker.none) : null,
  restsOn: basis
    ? {
        from: at(basis.from),
        to: at(basis.to),
        trades: basis.trades,
        daysWithATrade: basis.tradingDays,
        centsAContractAfterFees: inCents(basis.net),
        plusOrMinusCents: inCents(basis.margin),
        tradesADay: basis.tradesADay,
        tradesADayInTheLastFourWeeks: basis.lately,
        areTheLockedWeeks: basis.isLocked,
        looksAtOrderBooks: basis.looks,
      }
    : null,
})

/**
 * The K scores of a backtest, or why it has none. Null is too few days, missing is a run from
 * before the scores. `inWords` leads with the range and says what it rests on, so that whoever
 * tells the sums can tell it the same way.
 */
const plainKScores = (scores: KScores | null | undefined) =>
  scores
    ? {
        kProfitScore: scores.profit,
        kSafetyScore: scores.safety,
        outOf: 100,
        replays: scores.paths,
        daysOfEachReplay: scores.days,
        startDollars: inDollars(scores.start),
        inWords: projectionWords(scores),
        ...plainEnds(scores),
        ...plainBasis(scores),
        endedAboveTheStartPercent: inPercent(scores.profitable),
        lostNearlyEverythingPercent: inPercent(scores.dead),
        typicalFallFromAHighPercent: inPercent(scores.fall),
      }
    : { none: scores === null ? "Too few days to score" : "Not scored yet" }

/**
 * What an account made of a run on this dataset: the money at its start and at its end, and the
 * K scores. Where no sizes of real order books held the sums down, it says so first.
 */
export const plainMoney = (
  { start, end, days, kScores }: RunMoney,
  datasetId: string
) => ({
  ...sizesField(datasetId),
  startDollars: inDollars(start),
  endDollars: inDollars(end),
  days,
  kScores: plainKScores(kScores),
})

export const plainTrade = (trade: BotTrade) => ({
  ticker: trade.ticker,
  time: at(trade.ts),
  side: trade.side,
  contracts: inContracts(trade.qty),
  paidDollars: inDollars(trade.paid),
  averagePriceCents: inCents(trade.price),
  feesDollars: inDollars(trade.fees),
  result: plainEnding(trade.result),
  profitDollars: inDollars(trade.pnl),
})

export const plainTradeStats = (stats: TradeStats) => ({
  settled: stats.settled,
  wins: stats.wins,
  losses: stats.losses,
  winPercent: inPercent(stats.winRate),
  neededWinPercent: inPercent(stats.neededWinRate),
  waitingForResult: stats.waiting,
  profitDollars: inDollars(stats.net),
  paidDollars: inDollars(stats.paid),
  feesDollars: inDollars(stats.fees),
  returnPercent: inPercent(stats.returnOnPaid),
  averageWinDollars: inDollars(stats.averageWin),
  averageLossDollars: inDollars(stats.averageLoss),
  best: stats.best && plainTrade(stats.best),
  worst: stats.worst && plainTrade(stats.worst),
  streak: stats.streak,
})

export const plainOrderStats = (stats: OrderStats) => ({
  sent: stats.sent,
  filled: stats.filled,
  partlyFilled: stats.partly,
  unfilled: stats.unfilled,
  waiting: stats.open,
  filledPercent: inPercent(stats.fillRate),
})

/** The bot writes "stopped_by_owner" for every stop that it was told, also by an agent. The list of commands says who it was. */
export const stopWord = (reason: StopReason | null): string | null =>
  reason === "stopped_by_owner" ? "stopped_by_command" : reason

/** A strategy on one series: a row of the table of what a bot trades. */
const plainPart = ({ series, rule, market, ...made }: TradedPart) => {
  const { class: of, asset, kind } = factsOf(series)
  return {
    strategy: rule ? legName(rule) : "Unknown",
    ref: rule && strategyOf(rule),
    contracts: `${asset.name}, ${kind.name}`,
    // What the inputs of the same names take.
    ...{ class: of.id, asset: asset.id, kind: kind.id },
    series,
    // Null when the bot does not trade it any more.
    sharePercent: market && percentOf(market.share),
    grows: market?.grows ?? false,
    trades: made.trades,
    waitingForResult: made.waiting,
    winPercent: inPercent(made.winRate),
    profitDollars: inDollars(made.net),
    feesDollars: inDollars(made.fees),
  }
}

export const plainSums = ({ trades, orders }: RecordSums) => ({
  trades: plainTradeStats(trades),
  orders: plainOrderStats(orders),
})

/** The newest days of a report, a quarter of a year. The sums cover the earlier ones too. */
const MOST_DAYS = 92

const plainSide = ({ settled, wins, winRate, paid, net }: TradeGroup) => ({
  ...{ trades: settled, wins, winPercent: inPercent(winRate) },
  ...{ paidDollars: inDollars(paid), profitDollars: inDollars(net) },
})

export const plainReport = ({
  mode,
  trades,
  days,
  parts,
  fall,
}: PeriodReport) => ({
  mode,
  trades: plainTradeStats(trades),
  largestFall: fall && {
    dollars: inDollars(fall.amount),
    // Null when the period began with it.
    fromTime: at(fall.fromTs),
    toTime: at(fall.toTs),
  },
  bySide: {
    yes: plainSide(trades.bySide.yes),
    no: plainSide(trades.bySide.no),
    both: plainSide(trades.bySide.both),
  },
  // Without the shares of the plan: they are about now and not about the period.
  byStrategy: parts.map((part) => {
    const { sharePercent: _share, grows: _grows, ...made } = plainPart(part)
    return made
  }),
  byDay: days.slice(-MOST_DAYS).map((one) => ({
    ...{ day: one.day, trades: one.trades },
    ...{ wins: one.wins, losses: one.losses, waitingForResult: one.waiting },
    ...{ paidDollars: inDollars(one.paid), feesDollars: inDollars(one.fees) },
    profitDollars: inDollars(one.net),
    profitSoFarDollars: inDollars(one.soFar),
  })),
  // Ask again with "to" before the first day of the list to see them.
  earlierDaysNotShown: Math.max(0, days.length - MOST_DAYS),
})

/** Which contracts an answer is about, and the sums of all contracts beside those of a choice. */
export const plainChoice = (
  choice: ContractChoice,
  { every }: ReadyRecord
) => ({
  contracts: choiceWords(choice) ?? "All contracts",
  everyContract: isEveryContract(choice)
    ? null
    : {
        allRuns: plainSums(every.all),
        newestRun: every.run && plainSums(every.run),
      },
})

export const plainRun = (run: RunView) => ({
  id: run.id,
  mode: run.mode,
  trades: plainPlan(run.plan),
  limitsAtTheStart: plainLimits(run.limits),
  limitsChanged: run.limitChanges.map(({ ts, limits }) => ({
    time: at(ts),
    limits: plainLimits(limits),
  })),
  started: at(run.startedTs),
  ended: at(run.endedTs),
  stopReason: stopWord(run.stopReason),
  profitDollars: inDollars(run.pnl),
  feesDollars: inDollars(run.fees),
})

const counted = (tally: Tally): string => {
  const sums = sumsOf(tally)
  return `${lookWords(sums)} ${orderWords(sums)}`
}

/**
 * Every reason for buying nothing, the most frequent first. `counted` names three. The
 * rare ones are where a bot that buys less often than its rule was tested shows first,
 * and `lostLook` marks them.
 */
const plainReasons = (tally: Tally) =>
  sumsOf(tally).reasons.map(({ why, count }) => ({
    why: reasonTitle(why),
    times: count,
    lostLook: isLostLook(why),
  }))

/** What was decided in the run: by all of the bot, or by one strategy of several. A bot from before it was counted says nothing about that. */
const decidedBy = (tally: Tally | undefined) => ({
  decidedInTheRun: tally ? counted(tally) : null,
  whyNothingWasBoughtInTheRun: tally ? plainReasons(tally) : null,
})

/** What the button of a setup sends, as the input of the capability that asks for the same of this bot. */
function setupInput(bot: string, command: SetupChoice["command"]) {
  const strategies =
    "legs" in command
      ? {
          strategies: command.legs.map(({ id, strategy, markets }) => ({
            id,
            strategy,
            markets: plainMarkets(markets),
          })),
        }
      : { strategy: command.strategy }
  const what = { bot, ...strategies }
  switch (command.kind) {
    case "start_over":
      return { inputOfBotStartOver: what }
    case "assign":
      return { inputOfBotAssignStrategy: what }
    case "assign_set":
      return { inputOfBotAssignStrategies: what }
  }
}

/**
 * @param setupTests What the nightly tests made of our setups. Null when they could not be read.
 * @param gone The strategies that the owner deleted, by `bodyHash`.
 * @param record The bot's trades in the contracts of `choice`. Positions and open orders are about those too, and nothing else is.
 */
export function plainReading(
  reading: BotReading,
  setupTests: SetupTests | null,
  gone: readonly string[],
  record: TradeRecord,
  choice: ContractChoice = EVERY_CONTRACT
) {
  const isAbout = ({ ticker }: { ticker: string }): boolean =>
    isChosen(choice, ticker)
  const { control, permission, status, release } = reading
  const { money, limits } = settingsNow(reading)
  const lost = new Set(
    lostOrders(reading, reading.now).map(({ clientId }) => clientId)
  )
  const best = setupWords(
    reading,
    reading.now,
    setupTests,
    setupsWithout(gone, status)
  )
  return {
    id: reading.bot,
    name: reading.name,
    side: reading.side,
    time: at(reading.now),
    summary: runningWords(reading),
    isAllowedToTrade: permission.ok,
    whyNot: permission.ok ? null : permission.reason,
    commandsProblem: reading.controlProblem,
    settingsToSaveAgain: reading.lost ?? [],
    planProblem: reading.planProblem,
    storage: reading.storage,
    strategy: strategyNow(reading),
    trades: control.plan && plainPlan(control.plan),
    /** What a change takes as `onPlan`. Null while nobody can tell what the plan is. */
    planName: isPlanUnknown(reading) ? null : planKey(control.plan),
    until: permission.ok ? (at(control.armedUntil) ?? "stopped by you") : null,
    size: sizingSentence(money.sizing),
    bounds: boundsSentence(money),
    followsItsEdge: followsSentence(money) || null,
    /** Null for a bot that cannot. */
    movesCash:
      reading.side === "real" && canMoveCash(status) ? movesCash(money) : null,
    paperAccountStartDollars:
      reading.side === "paper" ? inDollars(money.bankroll) : null,
    limits: plainLimits(limits, money.shares),
    bestSetups: best && {
      setups: best.choices.map(
        ({
          name,
          note,
          strategies,
          scores,
          scoresLine,
          waits,
          has,
          command,
        }) => ({
          name,
          note,
          strategies,
          kScores: scores
            ? { ...plainKScores(scores), testedOn: scoresLine }
            : { none: scoresLine },
          waits,
          botHasIt: has,
          ...setupInput(reading.bot, command),
        })
      ),
      whatItDoes: best.lines,
      newerBot: best.newer,
      botCanTradeThem: best.canTrade,
    },
    sellsWhenStopped: control.flattenOnStop,
    bot: status && {
      state: status.state,
      note: status.note,
      problem: status.problem,
      stopReason: stopWord(status.stopReason),
      lastSign: at(status.heartbeatTs),
      isSilent:
        reading.silentAfter !== null && reading.now > reading.silentAfter,
      run: status.runId,
      /** All predictions cash and what is open at cost. This is the balance to tell the owner. */
      balanceDollars: inDollars(predictionsBalance(status)),
      /** What of it an order can spend right now. */
      cashDollars: inDollars(status.cash),
      cashOutOfReach: elsewhereWords(status),
      kalshiAccounts: status.accounts
        ? {
            used: status.accounts.used,
            told: control.subaccount ?? null,
            usable:
              status.accounts.usable?.map((one) => ({
                subaccount: one.subaccount,
                balanceDollars: inDollars(one.cash + one.cashElsewhere),
                cashDollars: inDollars(one.cash),
                cashElsewhereDollars: inDollars(one.cashElsewhere),
              })) ?? null,
            hasSomethingOpen: status.accounts.isBound,
          }
        : null,
      worthDollars: inDollars(status.worth ?? null),
      limitsInForce: plainLimits(status.limits),
      profitOfTheRunDollars: inDollars(status.pnlRun ?? null),
      feesOfTheRunDollars: inDollars(status.feesRun ?? null),
      cannotSell: status.unsold ?? null,
      noPricesSince: at(status.quietSinceTs),
      officialIndex: status.indexes ?? null,
      pingsToKalshi: status.pings
        ? {
            since: at(status.pings.sinceTs),
            sent: status.pings.sent,
            answered: status.pings.answered,
            slowestAnswerMs: status.pings.slowestMs,
            connectionsOpened: status.pings.opened,
          }
        : null,
      /** What the computer's trouble costs, in the words of the page. Null while there is none. */
      trouble: {
        clock: clockWords(status.clockGapMs),
        saves: saveWords(status.speed, status.counts),
        ordersLostToSavesInADay: status.counts?.day.lost_to_saves ?? 0,
      },
      messagesFromKalshi: status.lateMessages
        ? {
            longestPauseOfTheLastHourMs: status.lateMessages.longestPauseMs,
            lastLate: status.lateMessages.spell && {
              from: at(status.lateMessages.spell.sinceTs),
              to: at(status.lateMessages.spell.lastTs),
              lateForMs: status.lateMessages.spell.lateMs,
              worstMs: status.lateMessages.spell.worstMs,
              threadBusyPercent: status.lateMessages.spell.busy,
              threadHadProcessorPercent: status.lateMessages.spell.processor,
            },
          }
        : null,
      serverHadNoMemoryToLearn: at(status.learnerOutOfMemoryTs ?? null),
      measuredEdge: status.edge?.sentence ?? null,
      nightlyNumbers: nightFacts(status, reading.now),
      noNightlyNumbers: withoutNightWords(status),
      strategies:
        status.legs?.map((leg) => ({
          strategy: strategyName(leg.strategy),
          id: leg.id,
          ...decidedBy(status.counts?.legs?.[leg.id]),
          on: leg.markets
            .map((market) => {
              const rule = versionWith(leg.strategy)?.rule ?? null
              const name = nameInSentence(marketName(market.series, rule))
              return `${name}: ${stakeWords(market, leg)}`
            })
            .join(", "),
          profitDollars: inDollars(leg.pnl),
          feesDollars: inDollars(leg.fees),
          measuredEdge: leg.edge?.sentence ?? null,
        })) ?? null,
      decidedToday: status.counts ? counted(status.counts.today) : null,
      whyNothingWasBoughtToday: status.counts
        ? plainReasons(status.counts.today)
        : null,
      ...decidedBy(status.counts?.run),
      speed: status.speed ? speedWords(status.speed) : null,
      paperRun: status.paperRecord
        ? {
            since: at(status.paperRecord.openedTs),
            ...plainPaperTotals(status.paperRecord.totals),
            largestFallDollars: inDollars(status.paperRecord.fall),
            nextVerdictAtOrders: status.paperRecord.nextLook,
            verdicts: status.paperRecord.verdicts.map(plainVerdict),
          }
        : null,
      endedPaperRuns:
        status.endedPaperRuns?.map((one) => ({
          since: at(one.openedTs),
          until: at(one.endedTs),
          ...plainPaperTotals(one.totals),
          largestFallDollars: inDollars(one.fall),
          verdicts: one.verdicts.map(plainVerdict),
        })) ?? null,
      atRiskDollars: inDollars(status.atRisk),
      profitTodayDollars: inDollars(status.pnlToday),
      profitTotalDollars: inDollars(status.pnlTotal),
      feesDollars: inDollars(status.feesTotal),
      belowBestPointDollars: inDollars(status.drawdown),
      positions: botsPositions(status)
        .filter(isAbout)
        .map((one) => ({
          ticker: one.ticker,
          side: one.qty < 0 ? "no" : "yes",
          contracts: Math.abs(inContracts(one.qty)),
          costDollars: inDollars(one.cost),
          realizedDollars: inDollars(one.realized),
          feesDollars: inDollars(one.fees),
        })),
      openOrders: status.openOrders.filter(isAbout).map((one) => ({
        ...plainOrder(one),
        isLost: lost.has(one.clientId),
      })),
    },
    statusUnreachable: reading.statusUnreachable,
    leftUntilAStop:
      reading.stops?.map(({ stop, limit, left }) => ({
        stop,
        limitDollars: inDollars(limit),
        leftDollars: inDollars(left),
      })) ?? null,
    versions: release && {
      trades: release.current.commit,
      /** The version of the private package in it. Left out for an image without, here and below. */
      tradesPackage: release.current.package,
      ready: release.ready && {
        commit: release.ready.commit,
        package: release.ready.package,
        changes: release.ready.changes,
      },
      previous: release.previous?.commit ?? null,
      previousPackage: release.previous?.package,
      strategies: release.strategies,
      /** Why the server cannot fetch new versions. What came of a move is in `lastMove`. */
      problem: release.problem,
      lastMove: release.move && {
        commit: release.move.commit,
        package: release.move.package,
        /** The new strategies that were asked for with it. Null: the bot keeps what it has. */
        strategies: release.move.strategies,
        askedAt: at(release.move.askedTs),
        state: release.move.state,
        since: at(release.move.ts),
        /** False for one that the server never picked up or never ended, whatever its state says. */
        isUnderWay: isMoving(release.move, reading.now),
        problem: release.move.problem,
      },
    },
    tradesByContract:
      record.state === "ready"
        ? {
            mode: record.mode,
            ...plainChoice(choice, record),
            allRuns: plainSums(record.all),
            rows: record.all.parts.map(plainPart),
          }
        : record,
  }
}
