/** The sample strategy: plain data, like every strategy. */
import type { Rule } from "@ktrader/core"
import { ruleChecksum } from "@ktrader/core/bot"
import type { StrategyPackage } from "@ktrader/core/platform/strategy"

import { SAMPLE_ID, SAMPLE_MODEL } from "./names"

/** Buys one contract when the sample's odds beat the price by 5¢ after the fee, and holds it to the result. */
const rule: Rule = {
  version: 1,
  market: "updown",
  entry: { kind: "edge", minEdge: 5, odds: "model" },
  filters: {
    secondsLeft: { min: 60, max: 600 },
    price: { min: 20, max: 80 },
    maxSpread: 2,
    hours: null,
    skipNews: true,
  },
  order: { kind: "take", maxSlippage: 1 },
  exit: {
    target: null,
    stop: null,
    after: null,
    beforeClose: null,
    onReversal: false,
    targetStyle: "take",
  },
  size: { kind: "contracts", contracts: 1 },
  maxEntries: 1,
  cooldown: 0,
}

export const sampleStrategy: StrategyPackage = {
  format: 1,
  id: "sample-edge",
  version: 1,
  name: "Sample: buy a clear gap",
  contractTypeId: SAMPLE_ID,
  publisher: { kind: "ktrader" },
  modelVersion: SAMPLE_MODEL,
  rule,
  checksum: ruleChecksum(rule),
}
