/** What a dataset knows about scheduled news, and what the page says when it knows nothing. */
import type { CalendarDay, IgnoredInput } from "@ktrader/core"

import type { DayView } from "./api"

/** The days with a list of events, as the engine takes them. */
export const calendarOf = (days: readonly DayView[]): CalendarDay[] =>
  days.flatMap(({ from, to, events }) => (events ? [{ from, to, events }] : []))

/** What these days cannot answer for. Rules that differ in nothing else are the same rule on them. */
export const missingIn = (days: readonly DayView[]): IgnoredInput[] =>
  days.every(({ events }) => events) ? [] : ["skipNews"]

const IGNORED: Record<IgnoredInput, string> = {
  skipNews:
    "This data does not say when news was due, so the test did not stay out around scheduled news. The bot does stay out, so it can make other trades than these.",
}

/** One sentence or two for each part of the rule that the run left out. */
export const ignoredWords = (
  ignored: readonly IgnoredInput[] | undefined
): string[] => (ignored ?? []).map((input) => IGNORED[input])
