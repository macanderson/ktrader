/**
 * The events that a run's days lack, because Kalshi gave no result or no prices for
 * them when the day was saved. For the server's record of the run and for the page,
 * so that both count the same.
 */
import type { DayView, EmptyDayView, MissingEvents } from "./api"
import { dayWords } from "./draft"

/** Longer lists of days are cut here. The count covers all of them. */
const DAYS_NAMED = 5

/** What these days lack. `emptyDays` are the ones among them that have no data at all. */
export function missingEventsOf(
  days: readonly DayView[],
  emptyDays: readonly EmptyDayView[]
): MissingEvents {
  const incomplete = [
    ...days.map(({ day, missingEvents = 0 }) => ({
      day,
      events: missingEvents,
      isEmpty: false,
    })),
    ...emptyDays.map(({ day, missingEvents }) => ({
      day,
      events: missingEvents,
      isEmpty: true,
    })),
  ]
    .filter(({ events }) => events > 0)
    .sort((a, b) => (a.day < b.day ? -1 : 1))
  return {
    events: incomplete.reduce((sum, { events }) => sum + events, 0),
    days: incomplete,
    uncountedDays: days.filter(
      ({ missingEvents }) => missingEvents === undefined
    ).length,
  }
}

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** "3 events missing", for a list. Null when none is known to be. */
export const missingCount = (
  missing: MissingEvents | undefined
): string | null =>
  missing && missing.events > 0
    ? `${counted(missing.events, "event", "events")} missing`
    : null

/** What the page says about them: nothing when every day is known to be whole. */
export function missingWords(missing: MissingEvents | undefined): string[] {
  if (!missing) return []
  const { events, days, uncountedDays } = missing
  const words: string[] = []
  if (events > 0) {
    const named = days
      .slice(0, DAYS_NAMED)
      .map(
        (one) =>
          `${dayWords(one.day)} (${one.events.toLocaleString("en-US")}${one.isEmpty ? ", the whole day" : ""})`
      )
    const others = days.length - named.length
    if (others > 0) named.push(counted(others, "other day", "other days"))
    words.push(
      `${counted(events, "event is", "events are")} missing from these days, because Kalshi gave no result or no prices for ${events === 1 ? "it" : "them"} in time: ${named.join("; ")}.`
    )
  }
  if (uncountedDays > 0)
    words.push(
      `${counted(uncountedDays, "day was", "days were")} saved before missing events were counted, so ${uncountedDays === 1 ? "it" : "they"} may lack some too.`
    )
  return words
}
