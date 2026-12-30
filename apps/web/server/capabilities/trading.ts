/** What both bots trade, contract type by contract type, in the words and units that an agent reads. */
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
  strategiesOn,
  type TradedLine,
} from "../../app/trading/model"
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

const plainBot = ({ account, word, isTrading, returns, open }: BotTrading) => ({
  ...{ state: word, isTrading, openTrades: open },
  accountDollars: inDollars(account.total),
  accountAsOf: at(account.ts),
  made: plainReturns(returns),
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
  title,
  ref,
  duty,
  live,
  test,
  comparison,
}: TradedLine) => ({
  ...{ title, ref, duty },
  live: average(live),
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

const plainHere = ({ title, ref, test, proven }: StrategyHere) => ({
  ...{ title, ref, passesTheBar: proven !== null },
  kProfitScore: proven?.scores?.profit ?? null,
  test: average(test?.stats ?? null),
})

const plainTrade = ({
  side,
  ticker,
  ts,
  bought,
  qty,
  price,
  pnl,
}: ContractTrade) => ({
  ...{ bot: side, ticker, time: at(ts), bought },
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
    strategies: strategiesOn(one.contract).map(plainHere),
    newestTrades: one.trades.map(plainTrade),
    problems: one.problems,
  })
}
