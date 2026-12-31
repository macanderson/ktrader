import type { PlanLeg } from "@ktrader/core/plan-legs"
import { coinOfTicker } from "@ktrader/kalshi/coins"

/**
 * What Kalshi says about the official indexes (`indexes` in the bot's status), under a plan
 * that has a coin which is traded on its official index alone. Nothing under a plan on
 * Bitcoin only, and nothing until Kalshi has said it.
 */
export function PlanIndexes({
  legs,
  indexes,
}: {
  legs: readonly PlanLeg[]
  indexes: string | null | undefined
}) {
  const needsIndex = legs.some(({ markets }) =>
    markets.some(({ series }) => !coinOfTicker(series)?.estimateChecked)
  )
  if (!indexes || !needsIndex) return null
  return <p className="text-ui text-muted-foreground">{indexes}</p>
}
