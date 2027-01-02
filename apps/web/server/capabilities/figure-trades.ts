/** The trades that a chart is about, bot by bot, with the names they are put together by. */
import type { Money } from "@ktrader/capabilities/chart"
import type { GroupedBy } from "@ktrader/capabilities/chart-figures"
import { splitByStrategy } from "@ktrader/core/charts/by-strategy"
import {
  type ChartTrade,
  countOf,
  settledForChart,
} from "@ktrader/core/charts/trades"
import { sideOf } from "../../app/bot/side"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { choiceWords } from "@ktrader/kalshi/contract-choice"

import { askedPeriod, readPeriodTrades } from "../../app/api/bot/period"
import { askedContracts, type BotTools } from "../../app/api/bot/service"
import { strategyName } from "../../app/bot/words"
import type { Answer } from "../http"

import { Missing } from "./chart-missing"
import type { Tools } from "./tools"

/** With fewer trades than this, a source line says that they are few. */
const FEW = 30

export interface TradesAsked {
  bots: readonly string[]
  from?: string
  to?: string
  class?: string
  asset?: string
  kind?: string
}

export interface BotTrades {
  /** "Paper", or "Bitcoin hourly, real money". */
  name: string
  money: Money
  trades: ChartTrade[]
}

/** What a refusal says goes to whoever asked for the chart. */
export const valueOf = <T>(answer: Answer<T>, isAsked = false): T => {
  if (!answer.ok) throw new Missing(answer.refusal.error, isAsked)
  return answer.value
}

const MONEY = { real: "real money", paper: "paper" } as const

/** Whose money it is stands in every name, because real and paper can share a chart. */
export const nameOfBot = ({ name, viewer }: BotTools): string =>
  name === undefined
    ? sideOf(viewer) === "real"
      ? "Real money"
      : "Paper"
    : `${name}, ${MONEY[sideOf(viewer)]}`

/** @param groups What the chart puts together. Strategies are only told apart when one of these asks for it. */
export async function readBotTrades(
  tools: Tools,
  asked: TradesAsked,
  groups: readonly (GroupedBy | undefined)[],
  sources: Set<string>
): Promise<BotTrades[]> {
  const { from, to, bots } = asked
  const period = valueOf(askedPeriod(from ?? null, to ?? null), true)
  const choice = valueOf(askedContracts(asked), true)
  const contracts = choiceWords(choice)
  const found = await Promise.all(
    [...new Set(bots)].map(async (id): Promise<BotTrades> => {
      const bot = valueOf(await tools.listedBot(id), true)
      const read = valueOf(await readPeriodTrades(bot, period, choice))
      const name = nameOfBot(bot)
      const whole = settledForChart(read.trades, ({ ticker }) => {
        const { asset, kind } = factsOf(ticker)
        return { contract_type: kind.name, asset: asset.name, bot: name }
      })
      const count = countOf(whole)
      const open = read.trades.length - whole.length
      sources.add(
        [
          `${name}: ${count.toLocaleString("en-US")} ${count === 1 ? "trade" : "trades"} with a result, from the bot's own books, after fees.`,
          count > 0 && count < FEW && "So few say little yet.",
          open > 0 && `${open} without a result yet left out.`,
        ]
          .filter(Boolean)
          .join(" ")
      )
      return {
        name,
        money: sideOf(bot.viewer),
        trades: groups.includes("strategy")
          ? splitByStrategy(whole, read.runs, read.tallies, strategyName)
          : whole,
      }
    })
  )
  if (from !== undefined || to !== undefined)
    sources.add(
      `${[from && `From ${from}`, to && `${from ? "to" : "Up to"} ${to}`].filter(Boolean).join(" ")}, days in New York.`
    )
  if (contracts !== null) sources.add(`Only these contracts: ${contracts}.`)
  if (found.every(({ trades }) => trades.length === 0))
    throw new Missing(
      "There is no trade with a result for this. Choose other days, contracts or bots."
    )
  return found
}
