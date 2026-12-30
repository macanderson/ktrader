import type * as core from "@ktrader/core"
import { modelProblem } from "@ktrader/core/pricing/volatility-coins"
import type * as kit from "@ktrader/ui/lib/contract"
import { noModelDetail } from "@ktrader/ui/lib/words"
import { expect, expectTypeOf, it } from "vitest"

/**
 * The kit cannot read core's types yet and carries copies of them. Nothing here
 * has to run: the type check fails as soon as a copy differs from its original.
 */
it("the kit's copies of the contract types equal core's", () => {
  expectTypeOf<kit.Side>().toEqualTypeOf<core.Side>()
  expectTypeOf<kit.MarketKind>().toEqualTypeOf<core.MarketKind>()
  expectTypeOf<kit.MarketName>().toEqualTypeOf<
    Pick<core.MarketSpec, keyof kit.MarketName>
  >()
  expectTypeOf<kit.Quote>().toEqualTypeOf<core.Quote>()
  expectTypeOf<kit.SizeTier>().toEqualTypeOf<core.SizeTier>()
  expectTypeOf<kit.ParentOrder>().toEqualTypeOf<core.ParentOrder>()
  expectTypeOf<kit.TierFlow>().toEqualTypeOf<core.TierFlow>()
  expectTypeOf<kit.FlowStats>().toEqualTypeOf<core.FlowStats>()
  expectTypeOf<kit.NoTradeReason>().toEqualTypeOf<core.NoTradeReason>()
  expectTypeOf<kit.Verdict>().toEqualTypeOf<core.Verdict>()
  expectTypeOf<kit.Score>().toEqualTypeOf<core.Score>()
  expectTypeOf<Omit<kit.ContractRow, "spec">>().toEqualTypeOf<
    Pick<core.ContractView, "quote" | "score" | "plan">
  >()
  expectTypeOf<kit.Plan>().toEqualTypeOf<core.Plan>()
  expectTypeOf<kit.Settling>().toEqualTypeOf<core.Settling>()
  expectTypeOf<kit.Bucket>().toEqualTypeOf<core.Bucket>()
  expectTypeOf<kit.StopReason>().toEqualTypeOf<core.StopReason>()
  expectTypeOf<kit.BacktestVerdict>().toEqualTypeOf<core.BacktestVerdict>()
  expectTypeOf<kit.EquityPoint>().toEqualTypeOf<core.EquityPoint>()
  expectTypeOf<kit.CalibrationBin>().toEqualTypeOf<core.CalibrationBin>()
  expectTypeOf<kit.FeedState>().toEqualTypeOf<core.FeedState>()
  expectTypeOf<kit.FeedHealth>().toEqualTypeOf<core.FeedHealth>()
})

it("the kit's sentence for a coin without numbers is core's, word for word", () => {
  // A made-up coin: the model has numbers for none, whichever coins get fitted later.
  expect(modelProblem("NOCOIN")).not.toBeNull()
  expect(noModelDetail("NOCOIN")).toBe(modelProblem("NOCOIN"))
  // And so is the one for a market of which nobody knows what it is about.
  expect(noModelDetail(null)).toBe(modelProblem(null))
})
