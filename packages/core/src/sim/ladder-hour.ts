/**
 * The hours of saved days, for the test of a ladder rule (`rules/ladder.ts`).
 */
import type { MarketBars } from "../backtest"
import { windowStrike } from "../rules/ladder"

/**
 * The levels of saved hours with the strike of the 15-minute window that closes with each
 * (`MarketBars.windowStrike`). A level that knows it already, or whose window is not among
 * `windows`, comes back as the same object.
 */
export const withWindowStrikes = (
  levels: readonly MarketBars[],
  windows: readonly MarketBars[]
): MarketBars[] =>
  levels.map((level) => {
    if (level.windowStrike !== undefined) return level
    const strike = windowStrike(level, windows)
    return strike === null ? level : { ...level, windowStrike: strike }
  })
