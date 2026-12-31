/**
 * Reads what `model.ts` joins: the results of the strategies, the plans and the last word
 * of both bots, and every fill. It is the same read as the Strategies page has.
 */
import type { SeriesFacts } from "@ktrader/kalshi/contract-kinds"

import type { BotTools } from "../api/bot/service"
import { totalOf } from "../bot/accounts"
import type { BotReading } from "../bot/api"
import type { BotSide } from "../bot/side"
import { headline } from "../bot/words"
import { type Everything, readEverything } from "../strategies/load"
import {
  type BotTrading,
  type ContractTrade,
  type ContractTrading,
  strategiesOn,
  type StrategyHere,
  testedOn,
  type Trading,
  tradesOn,
  tradingOf,
} from "./model"

/** Trades on the page of a contract type. The history of a bot has all of them. */
const TRADES_SHOWN = 12

/** What the bot does, in the word of the Bot page. */
function stateOf(
  reading: BotReading | null
): Pick<BotTrading, "word" | "dot" | "isTrading"> {
  const status = reading?.status
  if (!reading || !status)
    return { word: "No bot yet", dot: "connecting", isTrading: false }
  const { word, dot, silent } = headline({ ...reading, status }, reading.now)
  return { word, dot, isTrading: status.state === "running" && !silent }
}

const tradingFrom = (all: Everything): Trading =>
  tradingOf(all, stateOf, (reading) =>
    reading
      ? totalOf(reading)
      : { total: null, elsewhere: 0, ts: null, isOld: true }
  )

export const readTrading = async (
  bots: Record<BotSide, BotTools>
): Promise<Trading> => tradingFrom(await readEverything(bots))

export interface OneContract extends Omit<
  Trading,
  "contracts" | "scores" | "gone"
> {
  contract: ContractTrading
  /** The strategies there, `strategiesOn`. */
  strategies: StrategyHere[]
  /** The newest trades there, of both bots. */
  trades: ContractTrade[]
}

/** The same for one contract type, with its newest trades. */
export async function readContract(
  bots: Record<BotSide, BotTools>,
  { series }: SeriesFacts
): Promise<OneContract | null> {
  const all = await readEverything(bots)
  const { contracts, now, bots: both, classes, problems } = tradingFrom(all)
  const contract = contracts.find(({ facts }) => facts.series === series)
  return contract
    ? {
        ...{ now, bots: both, classes, problems },
        contract,
        strategies: strategiesOn(contract.lines, testedOn(all, series)),
        trades: tradesOn(all.fills, series, TRADES_SHOWN),
      }
    : null
}
