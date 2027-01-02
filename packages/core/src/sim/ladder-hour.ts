/**
 * The hours of saved days, for the test of a ladder rule (`rules/ladder.ts`): the saved
 * levels of one hour become one market of the test (`LadderHour`).
 */
import type { LadderHour, MarketBars, TestMarket } from "../backtest"
import { studentCdf, studentInv } from "../math/student"
import { HOURLY_TAILS, WINDOW_TAILS } from "../pricing/fair-value"
import { marketsWith } from "../pricing/nightly"
import type { RuleNumbers } from "../pricing/nightly"
import { coinOf } from "../pricing/volatility-coins"
import { nearestStrikes, QUARTER_MS, windowStrike } from "../rules/ladder"
import { PRICE_ONE } from "../units"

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

/** One name for all levels of an hour, because a saved level does not name its event. */
export const hourName = (
  level: Pick<MarketBars, "coin" | "kind" | "closeTs">
): string => `${coinOf(level) ?? "unknown"} ${level.closeTs}`

/** The contracts behind the markets of a test. */
export const contractsOf = (markets: readonly TestMarket[]): MarketBars[] =>
  markets.flatMap((market) =>
    market.kind === "ladder" ? market.strikes : [market]
  )

/** Saved odds with the tails of the window, by the saved ones. Filled as they are asked for, because each takes some work. */
const WITH_WINDOW_TAILS = new Uint16Array(PRICE_ONE)

/**
 * Saved odds of a level "above" as they are with the tails of the 15-minute window.
 *
 * Such a level has one tail, so its odds give back how many standard deviations the
 * strike is away, whatever the forecast was. Saved odds are whole hundredths of a cent,
 * and that leaves the answer off by about one of these steps at most. The edge that
 * `LADDER_ABOVE_98` asks for is 25 of them. A test holds this to `fairValue`.
 *
 * Worked out here and not saved: so it is right for every day that was ever saved.
 */
export function withWindowTails(odds: Uint16Array): Uint16Array {
  return odds.map((one) => {
    // 0 stands for no odds.
    if (one === 0) return 0
    const known = WITH_WINDOW_TAILS[one] ?? 0
    if (known > 0) return known
    const z = studentInv(one / PRICE_ONE, HOURLY_TAILS)
    const moved = Math.round(studentCdf(z, WINDOW_TAILS) * PRICE_ONE)
    const kept = Math.min(PRICE_ONE - 1, Math.max(1, moved))
    WITH_WINDOW_TAILS[one] = kept
    return kept
  })
}

/** When the last quarter of its hour began. */
const quarterOf = ({ closeTs }: Pick<MarketBars, "closeTs">): number =>
  closeTs - QUARTER_MS

/**
 * A level from the last quarter of its hour on, as if it had opened then, with the one set
 * of odds that the rule asked for. All of its numbers are copies. A view would keep the
 * whole saved day in memory, which has a hundred times as many (`unpackBars`).
 */
function lastQuarter({ nightly: _, ...level }: MarketBars): MarketBars {
  const openTs = quarterOf(level)
  const first = Math.round((openTs - level.openTs) / level.stepMs)
  return {
    ...level,
    openTs,
    bid: level.bid.slice(first),
    ask: level.ask.slice(first),
    low: level.low.slice(first),
    high: level.high.slice(first),
    odds: withWindowTails(level.odds.subarray(first)),
    bigNet: level.bigNet.slice(first),
    index: level.index.slice(first),
    history: Float64Array.of(
      ...level.history,
      ...level.index.subarray(0, first)
    ),
  }
}

/**
 * The hours that a ladder rule trades, out of saved levels. An hour whose 15-minute window
 * is not known, or whose levels do not reach to both sides of its strike, is left out: the
 * bot buys nothing in such an hour either.
 *
 * @param numbers What the rule asks for behind its odds: `numbersOf`.
 */
export function ladderHours(
  levels: readonly MarketBars[],
  numbers: RuleNumbers
): LadderHour[] {
  const hours = new Map<string, MarketBars[]>()
  for (const level of levels) {
    // A level that opened later has no price for the first looks, and its bars do not line up with those of the others.
    if (level.kind !== "above" || level.openTs > quarterOf(level)) continue
    const name = hourName(level)
    const hour = hours.get(name)
    if (hour) hour.push(level)
    else hours.set(name, [level])
  }
  return Array.from(hours, ([ticker, hour]): LadderHour[] => {
    const strike = hour.find(
      (one) => one.windowStrike !== undefined
    )?.windowStrike
    const nearest = strike === undefined ? [] : nearestStrikes(hour, strike)
    const strikes = marketsWith(numbers, nearest).map(lastQuarter)
    const [first] = strikes
    if (!first) return []
    const { openTs, closeTs, stepMs, coin } = first
    return [
      {
        kind: "ladder",
        ticker,
        openTs,
        closeTs,
        stepMs,
        ...(coin !== undefined && { coin }),
        strikes,
      },
    ]
  }).flat()
}
