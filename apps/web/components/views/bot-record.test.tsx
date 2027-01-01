import type { Ending } from "@ktrader/core/market"
import {
  orderStats,
  tradeOf,
  tradeStats,
} from "@ktrader/core/records/bot-trades"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import { defaultPlan } from "@ktrader/core"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { TradeRecord } from "@/app/bot/api"
import type { ContractChoice } from "@ktrader/kalshi/contract-choice"

import { BotRecord } from "./bot-record"

// An explanation is only in the page once its icon is open. This one shows all of them.
vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

const MEANING =
  "Dollars won for each dollar lost. Above 1 the trades made money."

/** Ten contracts of YES at 50 cents without a fee for each result: $5.00 won or lost. */
const recordOf = (results: Ending[]): TradeRecord => {
  const trades = results.map((result, n) =>
    tradeOf({
      ticker: "KXBTC15M-26DEC281415-15",
      ts: n,
      result,
      yesQty: 10 * CONTRACT,
      yesValue: 5 * DOLLAR,
      noQty: 0,
      noValue: 0,
      fees: 0,
    })
  )
  const all = {
    trades: tradeStats(trades),
    parts: [],
    orders: orderStats([]),
    recent: trades,
  }
  return {
    state: "ready",
    mode: "paper",
    all,
    run: null,
    every: { all, run: null },
    runs: [],
  }
}

/** The words of the tile "Profit factor", up to the next tile. */
const profitFactor = (...results: Ending[]): string | undefined =>
  renderToStaticMarkup(
    <BotRecord record={recordOf(results)} own={null} failed={null} />
  )
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .match(/Profit factor (.*?) Best trade/)?.[1]

describe("the profit factor of the trade record", () => {
  it("counts the wins of a bot that never lost", () => {
    expect(profitFactor("yes", "yes")).toBe(
      `${MEANING} ∞ $10.00 won, nothing lost yet`
    )
  })

  it("is what was won for each dollar lost from the first loss on", () => {
    expect(profitFactor("yes", "yes", "no")).toBe(`${MEANING} 2.00`)
  })
})

describe("a record of chosen contracts", () => {
  const words = (choice?: ContractChoice): string => {
    const record = recordOf(["yes", "no", "yes"])
    if (record.state !== "ready") throw new Error("The record is ready.")
    record.all.parts = [
      {
        strategy: "a",
        rule: defaultPlan().rule,
        series: "KXBTC15M",
        market: { series: "KXBTC15M", share: 0.25 },
        ...{ trades: 3, waiting: 0, wins: 2, winRate: 2 / 3 },
        ...{ net: 5 * DOLLAR, fees: 0 },
      },
    ]
    return renderToStaticMarkup(
      <BotRecord record={record} own={null} failed={null} choice={choice} />
    )
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
  }

  it("tables what each strategy made, by asset and contract type, with its share", () => {
    const page = words()
    expect(page).toContain("Strategies and contracts")
    expect(page).toMatch(
      /Bitcoin 15-minute up or down 25% 3 66\.7% \+\$5\.00 \$0\.00/
    )
    expect(page).not.toContain("All contracts")
  })

  it("puts the sums of all contracts beside those of the choice", () => {
    const page = words({ class: ["crypto"], asset: [], kind: [] })
    expect(page).toMatch(/Crypto 3 \+\$5\.00 \$0\.00 All contracts 3 \+\$5\.00/)
  })
})
