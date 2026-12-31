import type { PlanLeg } from "@ktrader/core/plan-legs"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { PlanIndexes } from "./plan-indexes"

const SAID = "Kalshi sends the official index of: Bitcoin and Ether."

const on = (...series: string[]): PlanLeg => ({
  id: "every-minute",
  rule: EVERY_MINUTE,
  markets: series.map((one) => ({ series: one, share: 1 / series.length })),
})

const shown = (leg: PlanLeg, indexes: string | null | undefined): string =>
  renderToStaticMarkup(<PlanIndexes legs={[leg]} indexes={indexes} />)

describe("what Kalshi says about the official indexes", () => {
  it("stands under a plan with a coin that is traded on its official index alone", () => {
    expect(shown(on("KXBTC15M", "KXETH15M"), SAID)).toContain(SAID)
  })

  it("is left out where the plan trades Bitcoin only", () => {
    expect(shown(on("KXBTC15M"), SAID)).toBe("")
    // The levels of the hour are on the same index.
    expect(shown(on("KXBTC15M", "KXBTCD", "KXBTC"), SAID)).toBe("")
  })

  it("is left out until Kalshi has said it, and for a bot from before", () => {
    expect(shown(on("KXETH15M"), null)).toBe("")
    expect(shown(on("KXETH15M"), undefined)).toBe("")
  })
})
