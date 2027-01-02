/** What the bots with real money and the main paper bot trade, contract type by contract type, in the words and units that an agent reads. */
import type { PulseKey, PulseMetric } from "@ktrader/core/records/pulse"
import type { Returns } from "@ktrader/core/records/returns"

import type { BotTools } from "../../app/api/bot/service"
import type { BotSide } from "../../app/bot/side"
import {
  contractId,
  contractName,
  contractWith,
} from "../../app/trading/contracts"
import { readContract, readTrading } from "../../app/trading/load"
import {
  BOTH,
  type BotTrading,
  type ClassEdge,
  type ContractTrade,
  type ContractTrading,
  type StrategyHere,
  type TradedLine,
} from "../../app/trading/model"
import type { Pulses, SpanPulse } from "../../app/trading/pulses"
import type { Answer } from "../http"
import { no, yes } from "./handler"
import { at, inCents, inContracts, inDollars, inPercent } from "./plain"

const plainReturns = ({ today, week, month, all }: Returns) => {
  const plain = ({ trades, wins, pnl, share }: Returns["all"]) => ({
    ...{ trades, wins, madeDollars: inDollars(pnl) },
    percentOfWhatContractsCost: share === null ? null : inPercent(share),
  })
  return {
    today: plain(today),
    last7Days: plain(week),
    last30Days: plain(month),
    allTime: plain(all),
  }
}

/** Each number of the pulse under a name that says its unit. */
const PULSE_NAMES = {
  profit: "profitDollars",
  return: "percentOfWhatContractsCost",
  winRate: "winPercent",
  trades: "trades",
  perTrade: "profitPerTradeDollars",
  fees: "feesDollars",
  fall: "largestFallDollars",
} as const satisfies Record<PulseKey, string>

const PULSE_UNITS: Record<PulseKey, (value: number | null) => number | null> = {
  profit: inDollars,
  return: inPercent,
  winRate: inPercent,
  trades: (value) => value,
  perTrade: inDollars,
  fees: inDollars,
  fall: inDollars,
}

/** One period of the dashboard: each number now, in the period of the same length before, and which way it went. */
const plainPulse = ({ period, before, metrics }: SpanPulse) => ({
  ...{ from: period.from, to: period.to, heldAgainst: before },
  ...(Object.fromEntries(
    (Object.entries(metrics) as [PulseKey, PulseMetric][]).map(
      ([key, { value, before: past, verdict }]) => [
        PULSE_NAMES[key],
        {
          now: PULSE_UNITS[key](value),
          before: PULSE_UNITS[key](past),
          went: verdict,
        },
      ]
    )
  ) as Record<
    (typeof PULSE_NAMES)[PulseKey],
    { now: number | null; before: number | null; went: PulseMetric["verdict"] }
  >),
})

const plainPulses = ({ week, month, all }: Pulses) => ({
  last7Days: plainPulse(week),
  last30Days: plainPulse(month),
  allTime: plainPulse(all),
  /** The days with a result that is not zero, the first first. The charts of the dashboard draw these. */
  madeEachDay: all.made
    .filter(({ value }) => value !== 0)
    .map(({ day, value }) => ({ day, dollars: inDollars(value) })),
})

const plainBot = ({
  account,
  word,
  isTrading,
  returns,
  open,
  pulse,
}: BotTrading) => ({
  ...{ state: word, isTrading, openTrades: open },
  accountDollars: inDollars(account.total),
  accountAsOf: at(account.ts),
  made: plainReturns(returns),
  pulse: plainPulses(pulse),
})

const average = (
  stats: { net: number; margin: number; trades: number; days: number } | null
) =>
  stats && {
    centsAContractAfterFees: inCents(stats.net),
    canBeOffByCents: inCents(stats.margin),
    ...{ trades: stats.trades, days: stats.days },
  }

const plainLine = ({
  bot,
  title,
  ref,
  duty,
  live,
  test,
  comparison,
}: TradedLine) => ({
  ...{ bot, title, ref, duty },
  live: live && { ...average(live), madeDollars: inDollars(live.pnl) },
  test: average(test?.stats ?? null),
  against: comparison.kind,
})

const plainClass = ({
  side,
  of,
  live,
  test,
  made,
  promised,
  comparison,
}: ClassEdge) => ({
  ...{ bot: side, assetClass: of.name, against: comparison.kind },
  ...{ live: average(live), test: average(test) },
  ...{ madeDollars: inDollars(made), promisedDollars: inDollars(promised) },
})

const plainContract = ({ facts, sides, lines }: ContractTrading) => ({
  ...{ contract: contractId(facts), series: facts.series },
  ...{ name: contractName(facts), assetClass: facts.class.name },
  bots: Object.fromEntries(
    BOTH.filter((side) => sides[side].duty !== null).map((side) => [
      side,
      {
        duty: sides[side].duty,
        openTrades: sides[side].open,
        made: plainReturns(sides[side].returns),
        strategies: lines.filter((one) => one.side === side).map(plainLine),
      },
    ])
  ),
})

const plainHere = ({ title, ref, test, scores }: StrategyHere) => ({
  ...{ title, ref },
  kProfitScore: scores?.profit ?? null,
  test: average(test?.stats ?? null),
})

const plainTrade = ({
  side,
  bot = side,
  ticker,
  ts,
  bought,
  qty,
  price,
  pnl,
}: ContractTrade) => ({
  ...{ bot, ticker, time: at(ts), bought },
  contracts: inContracts(qty),
  priceCents: inCents(price),
  madeDollars: inDollars(pnl),
})

export async function readOverview(
  bots: Record<BotSide, BotTools>,
  contract: string | undefined
): Promise<Answer<unknown>> {
  if (contract === undefined) {
    const { bots: both, contracts, classes, problems } = await readTrading(bots)
    return yes({
      bots: { real: plainBot(both.real), paper: plainBot(both.paper) },
      contracts: contracts
        .filter(({ sides }) => BOTH.some((side) => sides[side].duty !== null))
        .map(plainContract),
      assetClasses: classes.map(plainClass),
      problems,
    })
  }
  const facts = contractWith(contract.toLowerCase())
  const one = facts && (await readContract(bots, facts))
  if (!one)
    return no(
      404,
      "no_such_contract",
      "There is no contract type with this name."
    )
  return yes({
    ...plainContract(one.contract),
    strategies: one.strategies.map(plainHere),
    newestTrades: one.trades.map(plainTrade),
    problems: one.problems,
  })
}
