/**
 * Rows of the lake's table `life` as the events `facts` and `gap` of the variables. Each row holds the whole message, and it goes
 * through `createFactsFeed`, as the bot's socket does it with the same message: what the two say of a contract is equal
 * because one code says it.
 *
 * Facts come only of markets whose listing was heard, and a market can be listed `LISTED_AHEAD_MS` before it closes. So
 * these rows begin that long before the first second that is wanted (`lake/life-rows.sql`, and `startTs` of `createSeconds`).
 *
 * The line is lost where the bot's would be: at a hole in the numbering, when it ends and when it begins. Also when the
 * rows go on from the other machine that records: between its last message and the first of this one, one may be missing.
 * Then `lose` forgets every market, and each has facts again only once something about it is said that says them all. The
 * bot will read what it lost over REST. The table has no such reading, so after a hole it knows less than that bot.
 */
import type { MarketEvent } from "@ktrader/core/variables/events"
import { createFactsFeed } from "@ktrader/kalshi/facts-feed"
import {
  optional,
  parseJson,
  readFrame,
  readNumber,
  readText,
} from "@ktrader/kalshi/wire"
import type { Frame, Row } from "@ktrader/kalshi/wire"

/**
 * How long before its close a market can be listed. Kalshi's public list of markets (`created_time`) has contracts of 15
 * minutes that were listed a month before they opened, others the evening before, and ladders some days before. So: the
 * longest month and a day. One that is listed earlier has no facts in the table. It is not wrong then, but unknown.
 */
export const LISTED_AHEAD_MS = 32 * 24 * 60 * 60_000

/** The notes of the recorder after which a message may be missing, and those with which a line begins anew. */
const BREAKS: ReadonlySet<string> = new Set([
  "gap",
  "disconnected",
  "connected",
  "subscribed",
])

export interface LakeFacts {
  /** A row of `life`. */
  message(row: Row, seenTs: number): MarketEvent[]
  /** A row of `notes` from the stream `life`. */
  note(row: Row, seenTs: number): MarketEvent[]
}

export function createLakeFacts(): LakeFacts {
  const feed = createFactsFeed()
  let node: string | null = null
  let last: Frame | null = null

  function lose(seenTs: number): MarketEvent[] {
    last = null
    const tickers = feed.lose()
    return tickers.length > 0
      ? [{ type: "gap", stream: "facts", tickers, seenTs }]
      : []
  }

  function follow(row: Row, seenTs: number): MarketEvent[] {
    const before = node
    node = readText(row, "node")
    return before === null || before === node ? [] : lose(seenTs)
  }

  return {
    message(row, seenTs) {
      const events = follow(row, seenTs)
      const frame = readFrame(readText(row, "body"))
      last = frame
      return [...events, ...feed.hear(frame, seenTs)]
    },
    note(row, seenTs) {
      const events = follow(row, seenTs)
      const event = readText(row, "event")
      if (!BREAKS.has(event)) return events
      const shown = event === "gap" ? shownBy(row) : null
      events.push(...lose(seenTs))
      if (shown === null) return events
      // The recorder writes down the message that shows the hole and then notes the hole. A socket finds the hole first and
      // then hears the message, so here it is heard again.
      last = shown
      events.push(...feed.hear(shown, seenTs))
      return events
    },
  }

  /** The message that showed this hole. Null when it was about another market and is not among the rows. */
  function shownBy(row: Row): Frame | null {
    const body = parseJson(readText(row, "body"), "a note of the recorder")
    const [sid, seq] = ["sid", "seq"].map((name) =>
      optional(readNumber, body, name)
    )
    return last !== null && last.sid === sid && last.seq === seq ? last : null
  }
}
