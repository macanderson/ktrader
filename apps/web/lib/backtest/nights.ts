/**
 * The days that a test of a rule with nightly numbers can cover. A saved day gets the
 * odds of those numbers from a job (`packages/live/src/jobs/nightly-days.ts`), old days
 * long after they were saved. A day without them can have no trade, so it is left out:
 * inside the test it would count as a day on which the rule found nothing. The nightly
 * tests do the same (`packages/live/src/jobs/score-strategies.ts`).
 */
import type { MarketBars, Rule } from "@ktrader/core"
import { hasNightlyOdds, numbersOf } from "@ktrader/core/pricing/nightly"

const DAY = 86_400_000

/** UTC days, by the close of their markets. */
export interface NightlyDays {
  /** Those that have the odds of the nightly numbers. */
  ready: number
  all: number
}

/**
 * Null for a rule that does not go by the nightly numbers: it can use every day.
 * Markets that the rule cannot trade do not count. The engine says what is wrong then.
 */
export function nightlyDaysOf(
  rule: Rule,
  markets: readonly MarketBars[]
): NightlyDays | null {
  if (numbersOf(rule) !== "nightly") return null
  const daysOf = (some: readonly MarketBars[]): number =>
    new Set(some.map(({ closeTs }) => Math.ceil(closeTs / DAY))).size
  const tradable = markets.filter(({ kind }) => kind === rule.market)
  return {
    ready: daysOf(tradable.filter(hasNightlyOdds)),
    all: daysOf(tradable),
  }
}

const WHY = "This strategy goes by numbers that ktrader learns every night"
const LATER = "ktrader learns the older days by itself, the newest first."

/** What the page says about them. Null when no day is left out. */
export function nightlyDaysWords({ ready, all }: NightlyDays): string | null {
  if (ready >= all) return null
  if (ready === 0)
    return `${WHY}, and none of these days has them yet. ${LATER} Pick newer days, or run the test again later.`
  return `${WHY}. ${ready.toLocaleString("en-US")} of these ${all.toLocaleString("en-US")} days ${ready === 1 ? "has" : "have"} them so far, so the test covers only ${ready === 1 ? "that day" : "those"}. ${LATER} A later test covers more.`
}
