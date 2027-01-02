/**
 * Rebuilds order books from what was recorded: every whole book and every
 * change, in the order they arrived. A book that is in doubt is null, never a
 * guess: after a gap it stays unknown until Kalshi sent it whole again.
 */
import type { Book } from "@ktrader/core"
import type { LiveBook } from "@ktrader/core/flow/orderbook"

import {
  applyTo,
  bookFrom,
  changeFrom,
  clockOf,
  isIncluded,
  momentOf,
} from "./book-clock"
import type { WholeMoment } from "./book-clock"
import { FORMAT, tickerOf } from "./format"
import type { Line } from "./format"
import type { GapStat } from "./pack"

export interface BookReplay {
  /** Takes the next line of a file. */
  apply(line: Line): void
  /** The order book of a market after the lines so far. Null while it is not known exactly. */
  book(ticker: string): Book | null
  /** The markets with a known book. */
  tickers(): string[]
  /** Whether a market's book is known exactly right now. */
  knows(ticker: string): boolean
  /**
   * The moment of a market's last whole book, until a change came that it lacks.
   * Who writes the book down meanwhile has to write this clock with it: changes
   * that it holds can still follow.
   */
  whole(ticker: string): WholeMoment | null
}

export function replayBooks(): BookReplay {
  const books = new Map<string, LiveBook>()
  const wholes = new Map<string, WholeMoment | null>()
  return {
    apply(line) {
      switch (line.t) {
        case "header":
          if ((line.bookPrices as string) !== "yes" || line.format !== FORMAT)
            throw new Error(
              `This file is of format ${line.format} with "${line.bookPrices}" prices, which this reader does not know.`
            )
          return
        case "snapshot": {
          const ticker = tickerOf(line.msg)
          if (ticker === null) return
          const ts = line.ts ?? line.seenTs
          wholes.set(ticker, momentOf(line.msg, ts))
          const book = bookFrom(ticker, line.msg, ts)
          if (book) books.set(ticker, book)
          else books.delete(ticker)
          return
        }
        case "delta": {
          const ticker = tickerOf(line.msg) ?? ""
          const ts = line.ts ?? line.seenTs
          // The whole book before this line has the change already.
          if (isIncluded(clockOf(line.msg), ts, wholes.get(ticker) ?? null))
            return
          wholes.delete(ticker)
          const book = books.get(ticker)
          const change = changeFrom(line.msg, ts)
          // A change that does not fit means something was missed: the book is in doubt.
          if (book && !(change && applyTo(book, change))) books.delete(ticker)
          return
        }
        case "gap":
          if (line.scope === undefined) books.clear()
          else books.delete(line.scope)
          return
        case "unfollow":
          books.delete(line.ticker)
          wholes.delete(line.ticker)
          return
        case "trade":
        case "market":
        case "index":
        case "spot":
        case "quote":
        case "print":
        case "halt":
        case "follow":
        case "resume":
        case "clock":
        case "stop":
        case "end":
      }
    },
    book: (ticker) => books.get(ticker)?.read() ?? null,
    tickers: () => [...books.keys()],
    knows: (ticker) => books.has(ticker),
    whole: (ticker) => wholes.get(ticker) ?? null,
  }
}

/**
 * The order book of one market as it stood at `seenTs`, by the recorder's
 * clock. Null when it was not known exactly then. That includes a doubt that
 * was only found later: pass an hour's `laterDoubts` to see those of the next
 * file as well.
 */
export async function bookAt(
  lines: Iterable<Line> | AsyncIterable<Line>,
  ticker: string,
  seenTs: number,
  laterDoubts: readonly Pick<GapStat, "fromTs" | "scope">[] = []
): Promise<Book | null> {
  const inDoubt = ({
    fromTs,
    scope,
  }: Pick<GapStat, "fromTs" | "scope">): boolean =>
    (scope === undefined || scope === ticker) &&
    fromTs !== null &&
    fromTs < seenTs
  if (laterDoubts.some(inDoubt)) return null
  const replay = replayBooks()
  let book: Book | null = null
  let reached = false
  for await (const line of lines) {
    if (line.seenTs <= seenTs) {
      replay.apply(line)
      continue
    }
    if (!reached) {
      reached = true
      book = replay.book(ticker)
      if (!book) return null
    }
    // A gap noticed later can reach back to before this moment.
    if (line.t === "gap" && inDoubt(line)) return null
  }
  return reached ? book : replay.book(ticker)
}
