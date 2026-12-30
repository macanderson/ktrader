/** Finished 15-minute windows with made-up prices, handed out the way `createBarsLoader` does. */
import type { MarketBars } from "@ktrader/core"
import { createRandom } from "@ktrader/core/testing/random"

import type { BarsLoader, BarsRequest } from "../bars"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE

/**
 * Both sides cost 50 cents all the time, but up wins seven times out of ten. Our own
 * odds are what `ours` says. With `nightly` the nightly numbers gave those odds.
 */
export function windowAt(
  closeTs: number,
  ours = 0.5,
  nightly?: number
): MarketBars {
  const column = (value: number): Uint16Array<ArrayBuffer> =>
    new Uint16Array(15).fill(value)
  const isUp = createRandom(closeTs / WINDOW).uniform() < 0.7
  return {
    ticker: `UPDOWN-${closeTs}`,
    kind: "updown",
    openTs: closeTs - WINDOW,
    closeTs,
    floorStrike: 50_000,
    capStrike: null,
    result: isUp ? "yes" : "no",
    stepMs: MINUTE,
    bid: column(4_900),
    ask: column(5_000),
    low: column(0),
    high: column(0),
    bigNet: new Float32Array(15),
    index: new Float64Array(15).fill(50_000),
    history: new Float64Array(31).fill(50_000),
    odds: column(ours * 10_000),
    expectedMove: 0.002,
    lastWindowSd: 0,
    ...(nightly !== undefined && {
      nightly: {
        odds: column(nightly * 10_000),
        expectedMove: 0.003,
        lastWindowSd: 1,
      },
    }),
  }
}

/**
 * Kalshi's past, without the windows that closed at `missing` or before `since`.
 *
 * Every strategy version trades every window of every coin again when a job learns
 * from nothing. Over the 45 days that a job goes back this takes most of a test's
 * time. Give `since` where a test is not about what is learned: the job still goes
 * through all its days, and most of them are empty.
 */
export function fakePast({
  missing = [],
  since = 0,
  ours,
  nightly,
}: {
  missing?: readonly number[]
  since?: number
  ours?: number
  nightly?: number
} = {}): {
  load: BarsLoader
  asked: BarsRequest[]
} {
  const asked: BarsRequest[] = []
  const load: BarsLoader = (request) => {
    asked.push(request)
    const bars: MarketBars[] = []
    const from = Math.max(request.from, since)
    const first = Math.ceil(from / WINDOW) * WINDOW
    for (let closeTs = first; closeTs <= request.to; closeTs += WINDOW)
      if (!missing.includes(closeTs))
        bars.push(windowAt(closeTs, ours, nightly))
    return Promise.resolve(bars)
  }
  return { load, asked }
}
