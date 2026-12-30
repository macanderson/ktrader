/** The bot on paper: ktrader's results and the profit of its runs against what Kalshi published. See `books.ts`. */
import { compareResults, endedDays } from "@ktrader/core/records/books-check"
import type { BooksDay, DayRange } from "@ktrader/core/records/books-check"
import type { BotOwner, Db } from "@ktrader/db"
import {
  listRunStarts,
  readBooksCheck,
  saveBooksCheck,
} from "@ktrader/db/books-check"

import { AFTER_MS, daysDue, didWith, NEVER, readBooks } from "./books-days"
import type { BooksRequest, SideDid } from "./books-days"
import type { PublishedResults } from "./books-published"

/** The most markets of a day that a bot can trade take this long at the pace of the bulk readers. */
const LONGEST_DAY_MS = 90_000
/** A day that found no turn for this long is a failure, or nobody would hear that nothing is compared. */
const OVERDUE_MS = 24 * 60 * 60_000

/** Day by day, so that a run that is cut off keeps what it found. */
export async function comparePaper(
  request: BooksRequest,
  db: Db,
  owner: BotOwner,
  published: PublishedResults
): Promise<SideDid> {
  const { store, clock, viewer, deadline } = request
  const [first] = await listRunStarts(db, viewer, "paper")
  if (!first) return NEVER
  const saved = await readBooksCheck(store, owner)
  const due = daysDue(saved, first.startedTs, clock.now())
  const [oldest] = due
  if (!oldest) {
    if (saved?.problem) await saveBooksCheck(store, owner, {})
    return didWith([])
  }
  const books = await readBooks(request, db, "paper", oldest.from)
  // Without a gap, because a result that came late shows on a later day.
  const all = endedDays(oldest.from, clock.now() - AFTER_MS)
  const hasTime = (days = 1): boolean =>
    clock.now() + days * LONGEST_DAY_MS <= deadline
  const profitsOf = async (days: readonly DayRange[]) =>
    (await published.ask(books.heldBefore((days.at(-1)?.to ?? 0) + AFTER_MS)))
      ? books.profits(days, published.known)
      : null
  const done: BooksDay[] = []
  for (const { day, from, to } of due) {
    if (done.length > 0 && !hasTime())
      return { ...didWith(done), state: "behind" }
    const until = all.filter((one) => one.to <= to)
    const isAsked = await published.ask(
      books.markets.flatMap(({ ticker, closeTs }) =>
        closeTs === null || (closeTs >= from && closeTs < to) ? [ticker] : []
      )
    )
    let profits = isAsked ? await profitsOf(until) : null
    if (!profits) {
      const isKnown = saved?.days.some((one) => one.day === day) ?? false
      if (!isKnown && clock.now() - to > OVERDUE_MS)
        throw new Error(
          `Other jobs read Kalshi's past all the while, so ${day} still waits for its turn.`
        )
      return { ...didWith(done), state: "busy" }
    }
    // It may have been booked since. Without the time to look, the next run does.
    const isOff = profits.some((one) => one.day === day && one.gap !== null)
    if (isOff && hasTime(1 + all.length - until.length))
      profits = (await profitsOf(all)) ?? profits
    const days = compareResults(
      [day],
      books.markets,
      [...published.known.values()],
      clock.now(),
      profits
    )
    await saveBooksCheck(store, owner, { days })
    done.push(...days)
  }
  return didWith(done)
}
