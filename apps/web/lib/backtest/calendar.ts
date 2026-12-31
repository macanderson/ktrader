/** What a dataset does not know about scheduled news, and what the page says about that. */
import type { IgnoredInput } from "@ktrader/core"

import type { DayView } from "./api"

/**
 * What these days cannot answer for. Rules that differ in nothing else count as one rule
 * on them. One day without a list of events is enough for that: such rules trade alike on
 * that day, so they share the one look at the locked weeks.
 */
export const missingIn = (days: readonly DayView[]): IgnoredInput[] =>
  days.every(({ events }) => events) ? [] : ["skipNews"]

const IGNORED: Record<IgnoredInput, string> = {
  skipNews:
    "On days whose data does not say when news was due, the test did not stay out around scheduled news. The bot does stay out, so it can make other trades than these.",
}

/** One sentence or two for each part of the rule that the run left out. */
export const ignoredWords = (
  ignored: readonly IgnoredInput[] | undefined
): string[] => (ignored ?? []).map((input) => IGNORED[input])
