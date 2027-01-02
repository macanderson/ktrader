/**
 * Rows of the lake as the events that the variables hear (`@ktrader/core/variables/events`). The
 * bot's side of the same is `onMarketEvent` in `packages/kalshi/src/socket.ts`: a change here
 * needs the same change there, and `parity.test.ts` compares the two.
 *
 * What it wants of the rows (the loader's query has to give it):
 * - Rows of `book_full`, `book_changes`, `trades`, `index_1s`, `life`, `candles_1m` and `notes`, each with its `table`,
 *   all sorted by `arrivedNs`, then `src_key`, then `src_line`. Of each market's facts and minutes the earlier ones too:
 *   `LISTED_AHEAD_MS` in `lake-facts.ts` and `LONGEST_OPEN_MS` in `lake-minutes.ts` say how far back.
 * - One node for each `books-*` stream and hour and for `life`, as `node` of the contract says, and the `notes`
 *   of that node. Trades may come from both: a trade counts once.
 * - Each row as the line of `JSONEachRow` that the lake sent, read by `parseLakeRow`. The lake writes numbers of
 *   64 bits and decimals as numbers, and another client may quote them: both are read to the last digit.
 *
 * `lake/*-rows.sql` are those questions, and `lake-rows.ts` puts their answers together. `apps/lake/sql/variables.test.mjs`
 * runs them on a real ClickHouse, and `parity.test.ts` and `facts-parity.test.ts` read what came out.
 */
import type { MarketEvent } from "@ktrader/core/variables/events"
import { indexTickFrom } from "@ktrader/kalshi/normalize"
import {
  asRow,
  optional,
  parseJson,
  readList,
  readPrice,
  readQty,
  readSide,
  readText,
  WireError,
} from "@ktrader/kalshi/wire"
import type { Row } from "@ktrader/kalshi/wire"
import type { Price, Qty } from "@ktrader/core"

import { createLakeFacts } from "./lake-facts"
import { minuteEvent, minuteKnownTs } from "./lake-minutes"

/** Every number in it is text, as `parseLakeRow` leaves it. */
export type LakeRow = Row & { table: string }

/**
 * A field whose value is a number. Inside a text every quote has a backslash before it, so nothing in a text, such as the
 * message in `body`, looks like this.
 */
const NUMBER = /"(\w+)":(-?\d[\d.eE+-]*)/g

/** One line of the lake. `JSON.parse` alone would round `recv_ns`, which has 19 digits, so each number becomes text first. */
export const parseLakeRow = (line: string): LakeRow =>
  parseJson(
    line.replaceAll(NUMBER, '"$1":"$2"'),
    "a row of the lake"
  ) as LakeRow

/** When a bot could have had this row, in ns as text. All rows but the minute bars were written down as they came. */
export function arrivedNs(row: LakeRow): string {
  if (row.table === "candles_1m") return `${minuteKnownTs(row)}000000`
  const ns = readText(row, "recv_ns")
  if (!/^\d{7,}$/.test(ns)) throw new WireError(`recv_ns is ${ns}`)
  return ns
}

/** A time in ms, as text. The lake writes 0 where the source gave none. */
function readMs(row: Row, field: string): number | null {
  const text = readText(row, field)
  if (!/^\d+$/.test(text)) throw new WireError(`${field} is ${text}`)
  return Number(text) || null
}

const levelsOf = (row: Row, field: string): [Price, Qty][] =>
  readList(row, field).map((level) => {
    const pair = asRow(level, field)
    return [readPrice(pair, "price"), readQty(pair, "qty")]
  })

/** "tape/v1/node=a/.../stream=books-07/1893456000000000000.tsv.zst" is of books-07. */
const streamOf = (row: Row): string =>
  /stream=([^/]+)/.exec(readText(row, "src_key"))?.[1] ?? ""

export function createLakeReader(): (row: LakeRow) => MarketEvent[] {
  /** The markets of each stream of books, and the node that it is read from. */
  const books = new Map<string, { node: string; tickers: Set<string> }>()
  const facts = createLakeFacts()
  let hasTrades = false

  /** Another node counts its own changes, so its next one does not fit the book of the last. */
  function followBooks(row: Row, seenTs: number): MarketEvent[] {
    const [stream, node, ticker] = [
      streamOf(row),
      readText(row, "node"),
      readText(row, "ticker"),
    ]
    const known = books.get(stream)
    const isOther = known !== undefined && known.node !== node
    const tickers = known && !isOther ? known.tickers : new Set<string>()
    tickers.add(ticker)
    if (!known || isOther) books.set(stream, { node, tickers })
    return isOther
      ? [{ type: "gap", stream: "book", tickers: [...known.tickers], seenTs }]
      : []
  }

  function noteEvents(row: Row, seenTs: number): MarketEvent[] {
    const [event, stream] = [readText(row, "event"), readText(row, "stream")]
    const isBroken =
      event === "gap" || event === "connected" || event === "disconnected"
    if (stream.startsWith("books-")) {
      const tickers = [...(books.get(stream)?.tickers ?? [])]
      return isBroken && tickers.length > 0
        ? [{ type: "gap", stream: "book", tickers, seenTs }]
        : []
    }
    if (stream === "life") return facts.note(row, seenTs)
    if (stream !== "trades") return []
    const events: MarketEvent[] = []
    if (isBroken) {
      hasTrades = false
      events.push({ type: "gap", stream: "trades", tickers: null, seenTs })
    }
    // A hole in the numbering is over when it is found. After a new line Kalshi has to confirm.
    if (event === "gap" || event === "subscribed") {
      hasTrades = true
      events.push({ type: "complete", tickers: null, seenTs })
    }
    return events
  }

  return (row) => {
    // By its digits: a number cannot hold all of them.
    const seenTs = Number(arrivedNs(row).slice(0, -6))
    switch (row.table) {
      case "book_full":
        return [
          ...followBooks(row, seenTs),
          {
            type: "book",
            ticker: readText(row, "ticker"),
            ts: readMs(row, "sent_ms"),
            bids: levelsOf(row, "yes"),
            asks: levelsOf(row, "no"),
            seenTs,
          },
        ]
      case "book_changes":
        return [
          ...followBooks(row, seenTs),
          {
            type: "change",
            ticker: readText(row, "ticker"),
            ts: readMs(row, "ts_ms") ?? seenTs,
            // The tape asks for YES prices on both sides: "no" is the ask.
            side: readSide(row, "side") === "yes" ? "bid" : "ask",
            price: readPrice(row, "price"),
            delta: readQty(row, "delta"),
            seenTs,
          },
        ]
      case "trades": {
        const ts = readMs(row, "ts_ms")
        if (ts === null) throw new WireError("a trade without a time")
        const events: MarketEvent[] = []
        // The rows begin in the middle of a line that was open already.
        if (!hasTrades) events.push({ type: "complete", tickers: null, seenTs })
        hasTrades = true
        events.push({
          type: "print",
          print: {
            id: readText(row, "trade_id"),
            ticker: readText(row, "ticker"),
            ts,
            price: readPrice(row, "yes_price"),
            qty: readQty(row, "qty"),
            taker: readSide(row, "taker_outcome_side"),
            block: row.is_block === true,
          },
          seenTs,
        })
        return events
      }
      case "index_1s": {
        // From the message itself: the column `value` is cut to 8 decimals.
        const msg = parseJson(readText(row, "body"), "index_1s").msg
        const { ts, value } = indexTickFrom(msg)
        const index = readText(row, "index_id")
        return [{ type: "index", index, ts, value, seenTs }]
      }
      case "life":
        return facts.message(row, seenTs)
      case "candles_1m":
        return [minuteEvent(row)]
      case "notes":
        return noteEvents(row, seenTs)
      default:
        throw new WireError(
          `No variable reads the table ${optional(readText, row, "table") ?? "without a name"}`
        )
    }
  }
}
