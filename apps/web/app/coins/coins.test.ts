import type { BotTurn } from "@ktrader/core/bot"
import { COINS } from "@ktrader/kalshi/coins"
import { currentWindow } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import { createCoinReader } from "./load"
import { BAR_SERIES, predictionOf, upOdds } from "./model"

const NOW = Date.UTC(2027, 0, 5, 15, 4)
const ether = BAR_SERIES.find(({ coin }) => coin.id === "ETH")
if (!ether) throw new Error("Ethereum is not in the bar")
const ticker = currentWindow(NOW, ether)?.ticker ?? ""

/** A look at Ethereum's contract that found the side to be this likely. */
const turn = (minute: number, side: "yes" | "no", odds: number): BotTurn =>
  ({
    ticker,
    turn: NOW + minute * 60_000,
    side,
    sides: [{ side, odds, price: 5_000, edge: 0 }],
  }) as unknown as BotTurn

describe("the coins in the bar", () => {
  it("begins with Bitcoin and has every other coin that is followed", () => {
    expect(BAR_SERIES.map(({ coin }) => coin.id)).toEqual(
      COINS.map(({ id }) => id)
    )
  })

  it("goes by the newest look of a bot, whichever side that was about", () => {
    expect(upOdds(ticker, [])).toBeNull()
    expect(upOdds("KXSOL15M-OTHER", [turn(0, "yes", 0.7)])).toBeNull()
    expect(
      upOdds(ticker, [turn(0, "yes", 0.7), turn(1, "no", 0.6)])
    ).toBeCloseTo(0.4)
  })

  it("predicts the more likely side, with what that side costs", () => {
    const quote = { bid: 4_200, ask: 4_400 }
    expect(predictionOf({ up: 0.7, ...quote })).toEqual({
      ...{ side: "yes", odds: 0.7, price: 4_400 },
    })
    expect(predictionOf({ up: 0.25, ...quote })).toEqual({
      ...{ side: "no", odds: 0.75, price: 5_800 },
    })
    expect(predictionOf({ up: null, bid: null, ask: null })).toEqual({
      ...{ side: "yes", odds: null, price: null },
    })
  })

  it("asks each source once for everybody, and stands without one that fails", async () => {
    let asked = 0
    const read = createCoinReader({
      market: (_, of) => {
        asked++
        return of === ticker
          ? Promise.resolve({ bid: 4_200, ask: 4_400 })
          : Promise.reject(new Error("no answer"))
      },
      prices: () => Promise.reject(new Error("no answer")),
    })
    const [first] = await Promise.all([
      read(NOW, [turn(0, "yes", 0.7)]),
      read(NOW + 1_000, []),
    ])
    expect(asked).toBe(BAR_SERIES.length)
    expect(first.find(({ id }) => id === "ETH")).toMatchObject({
      ...{ price: null, bid: 4_200, ask: 4_400, up: 0.7 },
      ...{ isUnread: false, closeTs: Date.UTC(2027, 0, 5, 15, 15) },
    })
    expect(first.find(({ id }) => id === "SOL")).toMatchObject({
      ...{ bid: null, ask: null, up: null, isUnread: true },
    })
    await read(NOW + 2_000, [])
    expect(asked).toBe(2 * BAR_SERIES.length)
  })
})
