/** Made-up markets for what a sample bot holds, so that the gallery shows the table of open trades whole. */
import type { BotStatus } from "@ktrader/core"
import { botsPositions } from "@ktrader/core/bot"
import {
  bothSides,
  edgesOf,
  strikeGap,
} from "@ktrader/core/records/position-marks"
import { heldWorth } from "@ktrader/core/risk/worth"
import { CENT, qtyFromContracts } from "@ktrader/core/units"

import type { PositionMark, PositionMarks } from "@/app/bot/marks"
import { SAMPLE_NOW, windowSpec } from "@/app/kit/samples"

const level = (cents: number, contracts: number) => ({
  price: cents * CENT,
  qty: qtyFromContracts(contracts),
})
const BIDS = [level(53, 320), level(52, 870), level(50, 1_450)]
const ASKS = [level(55, 240), level(56, 610)]
/** Where Bitcoin stands now, and where it stood when the bot bought. */
const SPOT = 50_113.42
const SPOT_AT_BUY = 50_096.1

/** Every contract that `status` holds, all of them read as the sample's own market. */
export function sampleMarks(status: BotStatus): PositionMarks {
  const strike = edgesOf(windowSpec)
  const marks = botsPositions(status).flatMap((position): PositionMark[] => {
    const { ticker, qty } = position
    const sides = bothSides({ bids: BIDS, asks: ASKS })
    const worth = heldWorth(position, sides.yes, windowSpec.fees)
    if (worth === null || strike === null) return []
    return [
      {
        ...{ ticker, qty, sides, worth, strike },
        coin: "Bitcoin",
        spot: SPOT,
        gap: strikeGap(SPOT, strike),
        entry: {
          spot: SPOT_AT_BUY,
          ts: SAMPLE_NOW - 240_000,
          gap: strikeGap(SPOT_AT_BUY, strike),
        },
        closeTs: windowSpec.closeTs,
      },
    ]
  })
  return { now: SAMPLE_NOW, marks, problems: [] }
}
