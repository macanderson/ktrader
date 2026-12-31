/**
 * Rebuilds order books from what was recorded: every whole book and every
 * change, in the order they arrived. A book that is in doubt is null, never a
 * guess: after a gap it stays unknown until Kalshi sent it whole again.
 */
import type { Book } from "@ktrader/core"
import { LiveBook } from "@ktrader/core/flow/orderbook"
import {
  readLevels,
  readPrice,
  readQty,
  readSide,
  WireError,
} from "@ktrader/kalshi/wire"

import { FORMAT, tickerOf } from "./format"
import type { Line, Raw } from "./format"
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
}

function bookFrom(ticker: string, msg: Raw, ts: number): LiveBook | null {
  try {
    return new LiveBook(
      ticker,
      readLevels(msg, "yes_dollars_fp"),
      readLevels(msg, "no_dollars_fp"),
      ts
    )
  } catch (error) {
    if (error instanceof WireError) return null
    throw error
  }
}

function change(book: LiveBook, msg: Raw, ts: number): boolean {
  try {
    return book.change(
      readSide(msg, "side") === "yes" ? "bid" : "ask",
      readPrice(msg, "price_dollars"),
      readQty(msg, "delta_fp"),
      ts
    )
  } catch (error) {
    if (error instanceof WireError) return false
    throw error
  }
}

export function replayBooks(): BookReplay {
  const books = new Map<string, LiveBook>()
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
          const book = bookFrom(ticker, line.msg, line.ts ?? line.seenTs)
          if (book) books.set(ticker, book)
          else books.delete(ticker)
          return
        }
        case "delta": {
          const ticker = tickerOf(line.msg) ?? ""
          const book = books.get(ticker)
          // A change that does not fit means something was missed: the book is in doubt.
          if (book && !change(book, line.msg, line.ts ?? line.seenTs))
            books.delete(ticker)
          return
        }
        case "gap":
          if (line.scope === undefined) books.clear()
          else books.delete(line.scope)
          return
        case "unfollow":
          books.delete(line.ticker)
          return
        case "trade":
        case "market":
        case "index":
        case "spot":
        case "halt":
        case "follow":
        case "resume":
        case "stop":
        case "end":
      }
    },
    book: (ticker) => books.get(ticker)?.read() ?? null,
    tickers: () => [...books.keys()],
    knows: (ticker) => books.has(ticker),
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
