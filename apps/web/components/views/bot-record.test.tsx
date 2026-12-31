import type { Ending } from "@ktrader/core/market"
import {
  orderStats,
  tradeOf,
  tradeStats,
} from "@ktrader/core/records/bot-trades"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { TradeRecord } from "@/app/bot/api"

import { BotRecord } from "./bot-record"

// An explanation is only in the page once its icon is open. This one shows all of them.
vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

const MEANING =
  "Dollars won for each dollar lost. Above 1 the trades made money."
const ESTIMATE =
  "No trade has lost yet, so this counts one loss as large as an average trade cost, with its fee. Above 1 the wins are larger than that loss."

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
  it("estimates a number for a bot that never lost, and says so", () => {
    expect(profitFactor("yes", "yes")).toBe(
      `${ESTIMATE} 2.00 Estimate. $10.00 won, nothing lost yet`
    )
  })

  it("is what was won for each dollar lost from the first loss on", () => {
    expect(profitFactor("yes", "yes", "no")).toBe(`${MEANING} 2.00`)
  })
})
