/** What the page sizes its suggestions by has to leave room for the smallest trade worth making. */
import { market, OPEN } from "@ktrader/core/flow/testing"
import { score } from "@ktrader/core/decide"
import { sizesOf, SUGGESTED_BY } from "@ktrader/core/live/risk-profile"
import { expect, it } from "vitest"

const MINUTE = 60_000

it("what the page suggests has room for a trade at the smallest edge", () => {
  const now = OPEN + 5 * MINUTE
  for (const price of [1_000, 2_500, 5_000, 7_500, 9_000]) {
    const spec = market()
    const { ticker } = spec
    const fee = (0.07 * price * (10_000 - price)) / 10_000
    const { verdict } = score({
      now,
      spec,
      quote: {
        ticker,
        ts: now,
        bid: price - 100,
        bidQty: 100_000,
        ask: price,
        askQty: 100_000,
        last: null,
      },
      fair: { ticker, ts: now, yes: 0.5, expected: 0, sd: 1, z: 0 },
      // Worth one cent more than it costs with its fee, and a hair.
      blended: (price + fee + 101) / 10_000,
      modelWeight: 1,
      oddsError: 0,
      newsWindow: false,
      atRisk: 0,
      ...sizesOf(SUGGESTED_BY),
    })
    expect(verdict.kind, `at ${price / 100}¢`).toBe("trade")
  }
})
