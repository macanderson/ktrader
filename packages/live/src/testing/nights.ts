/** Made-up nights, for tests that need no real ones. */
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"

/**
 * A coin's fixed numbers as the night of midnight `ts`, so the odds from it are the
 * usual ones. With `lively` it expects moves that are so many times as large.
 */
export function nightOf(ts: number, lively = 1, coin = "BTC"): ModelNight {
  const model = modelOf(coin)
  if (!model) throw new Error(`no numbers for ${coin}`)
  return {
    ts,
    hours: model.hours,
    minutes: model.minutes,
    horizons: model.horizons.map(({ minutes, weights }) => ({
      minutes,
      weights: weights.map((weight, i) =>
        i === 0 ? weight + 2 * Math.log(lively) : weight
      ),
    })),
  }
}
