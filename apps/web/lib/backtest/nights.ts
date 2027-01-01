/**
 * The days that a test can cover of a rule that needs more than a saved day had at first.
 * The history job adds it to old days long after they were saved:
 *
 * - the odds of the nightly numbers (`packages/live/src/jobs/nightly-days.ts`),
 * - for a ladder rule the strike of the hour's last 15-minute window
 *   (`packages/live/src/jobs/window-strikes.ts`).
 *
 * A day without them can have no trade, so it is left out: inside the test it would count
 * as a day on which the rule found nothing. The nightly tests do the same
 * (`packages/live/src/jobs/score-strategies.ts`).
 */
import type { MarketBars, Rule } from "@ktrader/core"
import { hasNightlyOdds, numbersOf } from "@ktrader/core/pricing/nightly"
import { contractKind } from "@ktrader/core/rule"
import { isLadder } from "@ktrader/core/rules/ladder"

const DAY = 86_400_000

/** UTC days, by the close of their markets. */
export interface ReadyDays {
  /** Those that have what the rule needs. */
  ready: number
  all: number
}

/** Markets that the rule cannot trade do not count. The engine says what is wrong then. */
function readyDays(
  rule: Rule,
  markets: readonly MarketBars[],
  isReady: (market: MarketBars) => boolean
): ReadyDays {
  const daysOf = (some: readonly MarketBars[]): number =>
    new Set(some.map(({ closeTs }) => Math.ceil(closeTs / DAY))).size
  const tradable = markets.filter(
    ({ kind }) => kind === contractKind(rule.market)
  )
  return { ready: daysOf(tradable.filter(isReady)), all: daysOf(tradable) }
}

/** The days of several parts of a run that share no day. Null when the rule needs nothing. */
export const addDays = (
  parts: readonly (ReadyDays | null)[]
): ReadyDays | null =>
  parts.reduce(
    (sum, part) =>
      part && {
        ready: (sum?.ready ?? 0) + part.ready,
        all: (sum?.all ?? 0) + part.all,
      },
    null
  )

/** Null for a rule that does not go by the nightly numbers: it can use every day. */
export const nightlyDaysOf = (
  rule: Rule,
  markets: readonly MarketBars[]
): ReadyDays | null =>
  numbersOf(rule) === "nightly"
    ? readyDays(rule, markets, hasNightlyOdds)
    : null

/** Null for a rule that is no ladder rule: it needs no strike. */
export const strikeDaysOf = (
  rule: Rule,
  markets: readonly MarketBars[]
): ReadyDays | null =>
  isLadder(rule)
    ? readyDays(rule, markets, (level) => level.windowStrike !== undefined)
    : null

const WHY = "This strategy goes by numbers that ktrader learns every night"
const LATER = "ktrader learns the older days by itself, the newest first."

/** "3 of these 7 days have them so far, so the test covers only those." */
const covered = ({ ready, all }: ReadyDays, what: string): string =>
  `${ready.toLocaleString("en-US")} of these ${all.toLocaleString("en-US")} days ${ready === 1 ? "has" : "have"} ${what} so far, so the test covers only ${ready === 1 ? "that day" : "those"}.`

/** What the page says about days without the nightly numbers. Null when no day is left out. */
export function nightlyDaysWords(days: ReadyDays): string | null {
  if (days.ready >= days.all) return null
  if (days.ready === 0)
    return `${WHY}, and none of these days has them yet. ${LATER} Pick newer days, or run the test again later.`
  return `${WHY}. ${covered(days, "them")} ${LATER} A later test covers more.`
}

/** What the page says about days without a strike. Null when no day is left out, and when all are: `backtestProblem` says that. */
export const strikeDaysWords = (days: ReadyDays): string | null =>
  days.ready === 0 || days.ready >= days.all
    ? null
    : `This strategy buys around the price at which the last 15 minutes of an hour began. ${covered(days, "that price")} ktrader adds it to the other days by itself. A later test covers more.`
