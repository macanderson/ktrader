/**
 * Whether a turn has to wait a moment for the coin's index.
 *
 * A rule that trades in turns decides on the whole minute, and its odds rest on
 * everything that happened up to then. The reading that ends the minute is dated
 * exactly there and arrives a moment later. A turn that is decided before it comes
 * would go by odds that lack the newest minute, which no backtest does. Waiting has a
 * price too: the order goes out later. So only a rule that asks for it waits
 * (`entry.waitsForMinute` in `rule.ts`), and the bot does so in `trade` of
 * `apps/bot/src/trader.ts`.
 */
import type { MarketView } from "../engine"

const MINUTE = 60_000

/** After this long without the reading the turn is decided without it. A rule that goes by a package waits longer, whether it asks or not: `trade` says why. */
export const MINUTE_WAIT_MS = 1_000

/**
 * Until when the turn that began at `turn` waits. Null when nothing is to be
 * waited for: the whole minute is in the odds, there are no odds, or the time is up.
 */
export function waitForMinute(
  { ts, minuteTs }: Pick<MarketView, "ts" | "minuteTs">,
  turn: number,
  waitMs = MINUTE_WAIT_MS
): number | null {
  const minute = Math.floor(turn / MINUTE) * MINUTE
  const until = minute + waitMs
  if (minuteTs == null || minuteTs >= minute || ts >= until) return null
  return until
}
