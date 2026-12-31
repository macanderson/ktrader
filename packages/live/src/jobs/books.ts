/**
 * Compares what ktrader booked with what Kalshi says, once for every day of New York.
 *
 * With real money that is the account at Kalshi, in the subaccount that the bots trade
 * in: the orders with their fees, what every market paid, and the cash. Every request
 * is a GET. A bot takes its cash from Kalshi all day long, so a fee that it booked
 * wrong would leave no trace there: only this check finds it. On paper it is the result
 * of every market that was traded, as ktrader's journal has it.
 *
 * All bots with real money trade one account, so their days are compared together, and so
 * are those of all paper bots. Only the cash is each bot's own.
 *
 * For every bot the profit that each run booked is compared with its fills and Kalshi's
 * results. That covers the results that the bot itself went by, and the contracts whose
 * results the journal does not follow.
 *
 * A day is compared some hours after it ended, when its results are in, and again every
 * hour for three days while something differs or a result is missing. What was found is
 * in `books-check.json` beside the bots' own documents (`@ktrader/db/books-check`). The
 * Bot page shows it, and `books-news.ts` says it to `/api/jobs/health`, from where the
 * bots' server sends the messages. The math is in `books-check.ts` and `books-profit.ts`
 * of `@ktrader/core/records`.
 *
 * Its parts: `books-days.ts` (which days are due, and what ktrader booked), `books-real.ts`,
 * `books-cash.ts`, `books-paper.ts`, `books-published.ts` (Kalshi's results) and
 * `books-account.ts` (the key).
 */
import type { BotSide } from "@ktrader/core"
import { saveBooksCheck } from "@ktrader/db/books-check"
import type { BotOwner } from "@ktrader/db"

import { compareRealCash } from "./books-cash"
import type { BooksRequest, SideDid } from "./books-days"
import { BOOKS_KINDS, BOOKS_SIDES } from "./books-news"
import { comparePaper } from "./books-paper"
import { publishedResults } from "./books-published"
import { compareReal } from "./books-real"
import { sentenceOf } from "./learn"
import type { JobReport } from "./report"
import { reportOf } from "./report"

export interface BooksDid {
  real: SideDid | null
  paper: SideDid | null
}

export async function runBooks(
  request: BooksRequest
): Promise<JobReport<BooksDid>> {
  const { store, clock, viewer } = request
  const startedTs = clock.now()
  const did: BooksDid = { real: null, paper: null }
  if (store.kind === "memory")
    return reportOf("books", request, startedTs, {
      did,
      left: "The check of the books needs file storage. Nothing was compared.",
    })
  const db = await request.openDb()
  if (!db)
    return reportOf("books", request, startedTs, {
      did,
      left: "There is no database, so there are no books to compare.",
      missing: ["database"],
    })

  const failed: string[] = []
  /** A part that fails holds up no other one, and what it had found stays. */
  const part = async (
    side: BotSide,
    failure: string,
    work: (owner: BotOwner) => Promise<void>
  ): Promise<void> => {
    const owner: BotOwner = { ...viewer, side }
    try {
      await work(owner)
    } catch (error) {
      const problem = sentenceOf(error)
      failed.push(`${failure} ${problem}`)
      await saveBooksCheck(store, owner, { problem })
    }
  }
  const published = publishedResults(request.rest, request)
  try {
    for (const side of BOOKS_SIDES)
      await part(
        side,
        `The books ${BOOKS_KINDS[side]} were not compared.`,
        async (owner) => {
          did[side] = { state: "failed", days: [], differ: [] }
          const { overdue } = (did[side] = await (side === "real"
            ? compareReal(request, db, owner, published)
            : comparePaper(request, db, owner, published)))
          if (overdue)
            throw new Error(
              `Other jobs read Kalshi's past all the while, so ${overdue} still waits for its turn.`
            )
        }
      )
  } finally {
    await published.end()
  }
  // The last one, because it may have to wait for a payout. It reads the same account, so what stopped the books stops it as well.
  if (
    did.real &&
    did.real.state !== "never_traded" &&
    did.real.state !== "failed"
  )
    await part(
      "real",
      "The cash of the bots with real money was not compared.",
      () => compareRealCash(request)
    )
  return reportOf("books", request, startedTs, {
    did,
    left: [did.real, did.paper].some((one) => one?.state === "busy")
      ? "Another job is reading Kalshi's past right now. The next run tries again."
      : did.paper?.state === "behind"
        ? "There are finished days left to compare. The next run carries on."
        : null,
    failed: failed.length === 0 ? null : failed.join(" "),
  })
}
