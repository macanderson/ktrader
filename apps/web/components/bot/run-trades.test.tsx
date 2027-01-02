import type { LedgerSide, LedgerTrade } from "@ktrader/core/records/run-ledger"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { RunTrades } from "./run-trades"

const CLOSE = Date.UTC(2026, 11, 28, 20)
const lot = (qty: number, price: number): LedgerSide => ({
  ...{ qty, price, value: qty * price, fees: 0 },
  ...{ fromTs: CLOSE - 600_000, toTs: CLOSE - 300_000 },
})
const trade = (over: Partial<LedgerTrade>): LedgerTrade => ({
  ...{ ticker: "KXBTC15M-26DEC281500-00", leg: null, side: "yes" },
  ...{ bought: lot(1_000, 5_400), sold: null, held: 1_000, end: "held" },
  ...{ closeTs: CLOSE, result: "yes", payout: 10_000_000, fees: 0 },
  ...{ pnl: 4_600_000, odds: null, edge: null, gain3m: null },
  ...{ spot: null, strike: null, gap: null },
  ...over,
})
const shown = (trades: LedgerTrade[]): string =>
  renderToStaticMarkup(
    <RunTrades trades={trades} now={CLOSE + 60_000} knowsEdges />
  ).replace(/<[^>]+>/g, " ")

it("shows where the coin stood at the buy, in a column and on a phone's line", () => {
  const text = shown([
    trade({
      spot: 94_470.12,
      strike: { floor: 94_000, cap: null },
      gap: { level: 94_000, dollars: 470.12, share: 0.005001, side: "yes" },
    }),
  ])
  expect(text.match(/Coin at the buy/g)).toHaveLength(2)
  expect(text.match(/\$94,470\.12/g)).toHaveLength(2)
  expect(text.match(/\+\$470\.12, \+0\.50% from \$94,000\.00/g)).toHaveLength(2)
})

it("says that it is not known where the log does not tell", () => {
  const text = shown([trade({})])
  // The column has its heading and says so. The phone's line is left out.
  expect(text.match(/Coin at the buy/g)).toHaveLength(1)
  expect(text).toContain("Not known")
})

it("shows the trades of a backend that is older than this page", () => {
  // It sends neither the coin's price nor the strike: `docs/web-on-aws.md`, "New versions".
  const { spot, strike, gap, ...older } = trade({})
  expect([spot, strike, gap]).toEqual([null, null, null])
  const text = shown([older as LedgerTrade])
  expect(text).toContain("10 at 54¢")
  expect(text).toContain("Not known")
})
