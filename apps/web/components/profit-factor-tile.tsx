import type { TradeStats } from "@ktrader/core/records/bot-trades"
import { StatTile } from "@ktrader/ui/kit/stat-tile"
import { decimal } from "@ktrader/ui/lib/format"

import { paidDollars } from "@/app/bot/small-money"

/** The profit factor of a trade record. Without a loss it is an estimate, and says so. */
export function ProfitFactorTile({
  stats: { profitFactor, losses, won },
}: {
  stats: TradeStats
}) {
  const isEstimate = losses === 0 && profitFactor !== null
  return (
    <StatTile
      label="Profit factor"
      value={profitFactor === null ? null : decimal(profitFactor, 2)}
      note={isEstimate && `Estimate. ${paidDollars(won)} won, nothing lost yet`}
      explain={
        isEstimate
          ? "No trade has lost yet, so this counts one loss as large as an average trade cost, with its fee. Above 1 the wins are larger than that loss."
          : "Dollars won for each dollar lost. Above 1 the trades made money."
      }
    />
  )
}
