import type { HeldWorth } from "@ktrader/core/risk/worth"
import { CENT, CONTRACT } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { Holding } from "@/app/bot/live"
import type { PositionRow, SideNow } from "@/app/bot/position-rows"

import { PositionTable } from "./position-table"

const NOW = Date.UTC(2026, 11, 28, 19, 23, 18)
const CLOSE = Date.UTC(2026, 11, 28, 19, 30)
const worth: HeldWorth = {
  ...{ side: "no", qty: 10 * CONTRACT, entry: 37 * CENT, exit: 37 * CENT },
  ...{ ifSold: -333_170, ifWon: 6_130_000, ifLost: -3_870_000 },
}
const holding: Holding = {
  ticker: "KXBTC15M-26DEC281430-30",
  kind: "updown",
  position: {
    ...{ ticker: "KXBTC15M-26DEC281430-30", qty: -10 * CONTRACT },
    ...{ cost: 3_700_000, realized: 0, fees: 170_000 },
  },
  worth,
  quote: null,
  closeTs: CLOSE,
  isOver: false,
  target: 94_000,
}
const side = (bid: number, ask: number, flipped = false): SideNow => {
  const [few, many] = [
    { levels: 2, qty: 800 * CONTRACT },
    { levels: 3, qty: 700 * CONTRACT },
  ]
  return {
    ...{ bid: bid * CENT, ask: ask * CENT },
    ...(flipped ? { bids: many, asks: few } : { bids: few, asks: many }),
  }
}
const row = (over: Partial<PositionRow> = {}): PositionRow => ({
  holding,
  worth,
  sides: { yes: side(61, 63), no: side(37, 39, true) },
  coin: "Bitcoin",
  spot: 93_906,
  strike: { floor: 94_000, cap: null },
  gap: { level: 94_000, dollars: -94, share: -0.001, side: "no" },
  entry: {
    ...{ spot: 94_470, ts: NOW - 120_000 },
    gap: { level: 94_000, dollars: 470, share: 0.005, side: "yes" },
  },
  ...over,
})

/** What a person reads in the cell under `head`, its label left out. */
function cells(rows: PositionRow[]): Record<string, string> {
  const html = renderToStaticMarkup(<PositionTable rows={rows} now={NOW} />)
  const heads = [...html.matchAll(/role="columnheader"[^>]*>([^<]+)</g)].map(
    ([, head]) => head ?? ""
  )
  const found = [
    ...html.matchAll(
      /<div role="(?:rowheader|cell)"[^>]*>(.*?)(?=<div role="(?:rowheader|cell)"|$)/gs
    ),
  ].map(([, cell = ""]) =>
    cell
      .replace(/<svg.*?<\/svg>/gs, "")
      .replace(/<button.*?<\/button>/gs, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  )
  return Object.fromEntries(
    heads.map((head, at) => [
      head,
      (found[at] ?? "").replace(new RegExp(`^${head} `), ""),
    ])
  )
}

describe("the table of what the bot holds", () => {
  it("says for one contract what was paid, both sides with their book, the coin and the strike", () => {
    expect(cells([row()])).toEqual({
      Position: "10 DOWN Bitcoin, 2:15 – 2:30 PM Closes 2:30 PM, in 06:42",
      Paid: "37¢ each $3.70 in all",
      "If sold now": "−$0.33 Sells for 37¢",
      "Up or yes": "UP Bid 61¢ · 800 at 2 prices Ask 63¢ · 700 at 3 prices",
      "Down or no":
        "DOWN , held Bid 37¢ · 700 at 3 prices Ask 39¢ · 800 at 2 prices",
      "At the close": "DOWN wins +$6.13 UP wins −$3.87",
      Coin: "Bitcoin Now $93,906.00 At the buy $94,470.00",
      "Strike and distance":
        "$94,000.00 Now −$94.00, −0.10% DOWN At the buy +$470.00, +0.50% UP",
    })
  })

  it("says what is missing where nobody has a price, a coin or a strike", () => {
    expect(
      cells([
        row({
          ...{ sides: null, coin: null, spot: null, strike: null },
          ...{ gap: null, entry: null },
          worth: { ...worth, exit: null, ifSold: null },
        }),
      ])
    ).toMatchObject({
      "If sold now": "No price right now",
      "Up or yes": "UP No price right now",
      "Down or no": "DOWN , held No price right now",
      Coin: "None",
      "Strike and distance": "Not known",
    })
  })

  it("names a side without a buyer, and a book that the server has not read yet", () => {
    const bare = { bid: null, ask: 42 * CENT, bids: null, asks: null }
    const found = cells([
      row({ sides: { yes: side(58, 60), no: bare }, spot: null, gap: null }),
    ])
    expect(found["Down or no"]).toBe("DOWN , held Bid none Ask 42¢")
    expect(found.Coin).toBe("Bitcoin Now no price At the buy $94,470.00")
    expect(found["Strike and distance"]).toBe(
      "$94,000.00 Now not known At the buy +$470.00, +0.50% UP"
    )
  })

  it("shows a contract that closed as waiting for its result, with no price to sell at", () => {
    const over = cells([
      row({ holding: { ...holding, isOver: true }, sides: null }),
    ])
    expect(over.Position).toBe(
      "10 DOWN Bitcoin, 2:15 – 2:30 PM Closed, waiting for the result"
    )
    expect(over).toMatchObject({
      "If sold now": "Closed",
      "Up or yes": "UP Closed",
    })
  })

  it("calls the sides of an hourly contract YES and NO, and names its level as the ladder does", () => {
    const ticker = "KXBTCD-26DEC2815-T93999.99"
    const hourly = cells([
      row({
        holding: { ...holding, ticker, kind: "above" },
        strike: { floor: 93_999.99, cap: null, floorInclusive: false },
      }),
    ])
    expect(hourly["At the close"]).toBe("NO wins +$6.13 YES wins −$3.87")
    expect(hourly["Strike and distance"]).toContain("$94,000 Now")
  })

  it("is a table with one heading row and one row for each contract", () => {
    const html = renderToStaticMarkup(
      <PositionTable
        rows={[row(), row({ holding: { ...holding, ticker: "TEST-1" } })]}
        now={NOW}
      />
    )
    expect(html.match(/role="row"/g)).toHaveLength(3)
    expect(html.match(/role="columnheader"/g)).toHaveLength(8)
    expect(html.match(/role="rowheader"/g)).toHaveLength(2)
    expect(html.match(/role="cell"/g)).toHaveLength(14)
  })
})
