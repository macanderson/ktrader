/**
 * Kalshi's lifecycle messages (channel `market_lifecycle_v2`) as the `facts` events of the variables
 * (`@ktrader/core/variables/events`). The bot's socket and whoever reads the recorded messages of the past both
 * call `createFactsFeed().hear`, or the two would not be equal. Pure: it reads no clock and no network.
 *
 * - `ts` is Kalshi's time: the message's `ts_ms`, else the `sending_ts_ms` around it. Kalshi documents only the
 *   second for this channel. A message with neither is taken in and gives no event.
 * - Only a market whose `created` was heard has facts. A bot that started later knows nothing of the markets that
 *   were listed before. Filling those in from a REST answer, dated with the time of that read, comes with the
 *   wiring into the bot: facts are then missing for a while, and never different.
 * - Each field keeps what Kalshi said last by its own time, so messages may come twice or out of order.
 * - Fees are no part of a lifecycle message, except an event's own (`event_fee_update`). All else is the fee of
 *   the series, which nobody announces here: `seriesFees`.
 * - `seriesSinceTs` is never known: no message says it.
 * - It says a fact once. A listener that forgot a market (`end`) does not get it again.
 * - The listings of an event of n markets cost about n squared: 75 give 2,850 events (25 ms of processor), 200
 *   give 20,100 (225 ms). Each listing changes `eventStrikes` of all before it, and no message says how many are
 *   to come. Waiting for the last would take a clock or the order of arrival, and the bot and a reader of the
 *   past would then differ. Rules with a model are for up-or-down contracts only at first, whose events have one
 *   market. So a socket makes facts only when it is handed a feed.
 */
import type { FeeSchedule, Side } from "@ktrader/core"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import type { MarketEvent, MarketFacts } from "@ktrader/core/variables/events"

import { seriesOf } from "./coins"
import { marketFacts } from "./market-facts"
import { eventFeesFrom, termsFrom } from "./normalize"
import { KALSHI_SERIES } from "./series-rows"
import { asRow, optional, readNumber, readSeconds, WireError } from "./wire"
import type { Frame, Row } from "./wire"

/** How long after its close a market, and how it ended, is remembered. The next contract opens at the close. */
const KEEP_MS = 3_600_000
const PRUNE_EVERY_MS = 60_000
/** An event's own fees may be said before any of its markets. Only this many events are remembered. */
const MOST_FEES = 1_000

/** Fields that `created` has under `additional_metadata` and `metadata_updated` beside the ticker. */
const TERMS = [
  "strike_type",
  "floor_strike",
  "cap_strike",
  "custom_strike",
  "yes_sub_title",
]
/** The fields that each kind of message is believed about. */
const SAYS: Readonly<Record<string, readonly string[]>> = {
  created: ["open_ts", "close_ts", "price_ranges", "event_ticker", ...TERMS],
  metadata_updated: TERMS,
  close_date_updated: ["close_ts"],
  price_level_structure_updated: ["price_ranges"],
  determined: ["result"],
}

const SERIES = new Set(KALSHI_SERIES.map(({ series }) => series))

export type FactsEvent = Extract<MarketEvent, { type: "facts" }>

export interface FactsFeed {
  /**
   * One message of the channel, as `readFrame` gives it, and when it arrived. Gives the facts that it changed,
   * of its own market and of others: the strikes of an event are part of every market of it, and a result is
   * part of the next contract. A message that cannot be read changes nothing.
   */
  hear(
    message: Pick<Frame, "type" | "msg" | "sentTs">,
    seenTs: number
  ): FactsEvent[]
  /** How many markets it remembers. */
  readonly size: number
}

interface Known {
  series: string
  /** What Kalshi said of it, under Kalshi's names, and when each was said. */
  row: Row
  saidTs: Map<string, number>
  /** Null until its `created` was heard. */
  listed: { ts: number | null } | null
  /** The newest time of Kalshi's when anything was said of it. */
  touchedTs: number
  /** `row` as `termsFrom` reads it: undefined until asked again, null when it cannot be read. */
  terms?: Terms | null
  /** The facts that were given last, as text. */
  told: string | null
}

type Terms = ReturnType<typeof termsFrom>

function termsOf(known: Known): Terms | null {
  if (known.terms !== undefined) return known.terms
  try {
    known.terms = termsFrom(known.row, known.series)
  } catch (error) {
    if (!(error instanceof WireError)) throw error
    known.terms = null
  }
  return known.terms
}

const textOf = (row: Row, field: string): string | null =>
  typeof row[field] === "string" ? row[field] : null

/** Null for what is not there, or not a time in seconds. */
const timeOf = (row: Row, field: string): number | null =>
  typeof row[field] === "number" ? readSeconds(row, field) : null

export function createFactsFeed({
  seriesFees = () => STANDARD_FEES,
}: {
  /** The fees of a series. Kalshi's standard ones unless told otherwise, which is what every series here has. */
  seriesFees?: (series: string) => FeeSchedule
} = {}): FactsFeed {
  const markets = new Map<string, Known>()
  /** The tickers of each event, so that a ladder is not searched for among all markets. */
  const events = new Map<string, Set<string>>()
  /** An event's own fees, or null: those of its series again. */
  const fees = new Map<string, { ts: number; own: FeeSchedule | null }>()
  /** How up-or-down contracts ended, by `series closeTs`. */
  const results = new Map<string, { closeTs: number; side: Side }>()
  let newestTs = -Infinity
  let pruneTs = -Infinity

  const marketOf = (ticker: string, series: string): Known => {
    const known = markets.get(ticker)
    if (known) return known
    const fresh: Known = {
      ...{ series, row: {}, saidTs: new Map() },
      ...{ listed: null, touchedTs: newestTs, told: null },
    }
    markets.set(ticker, fresh)
    return fresh
  }

  function prune(): void {
    if (newestTs < pruneTs) return
    pruneTs = newestTs + PRUNE_EVERY_MS
    const oldTs = newestTs - KEEP_MS
    for (const [ticker, known] of markets) {
      // Without a close it is the rest of a market that was never listed here.
      const endTs =
        (known.listed && timeOf(known.row, "close_ts")) ?? known.touchedTs
      if (endTs >= oldTs) continue
      markets.delete(ticker)
      const eventTicker = textOf(known.row, "event_ticker")
      if (eventTicker === null) continue
      const tickers = events.get(eventTicker)
      tickers?.delete(ticker)
      if (tickers?.size === 0) events.delete(eventTicker)
    }
    for (const [key, { closeTs }] of results)
      if (closeTs < oldTs) results.delete(key)
  }

  const inEvent = (eventTicker: string): string[] => [
    ...(events.get(eventTicker) ?? []),
  ]

  /** The strikes of the listed markets of an event. Undefined while none is known. */
  function strikesOf(eventTicker: string): Terms[] | undefined {
    const listed = inEvent(eventTicker).flatMap((ticker) => {
      const known = markets.get(ticker)
      return (known?.listed && termsOf(known)) || []
    })
    return listed.some(
      (one) => one.floorStrike !== null || one.capStrike !== null
    )
      ? listed
      : undefined
  }

  /** The facts as they stand. Null while it was not listed, or when a field cannot be read. */
  function factsOf(
    ticker: string,
    known: Known,
    strikes: (eventTicker: string) => Terms[] | undefined
  ): MarketFacts | null {
    const { row, series, listed } = known
    const terms = termsOf(known)
    const openTs = timeOf(row, "open_ts")
    const closeTs = timeOf(row, "close_ts")
    if (!listed || !terms || openTs === null || closeTs === null) return null
    const eventTicker = textOf(row, "event_ticker")
    const own = eventTicker === null ? undefined : fees.get(eventTicker)?.own
    return marketFacts(
      {
        ...{ ticker, openTs, closeTs },
        ...terms,
        fees: own ?? seriesFees(series),
      },
      {
        listedTs: listed.ts,
        event: eventTicker === null ? undefined : strikes(eventTicker),
        before:
          terms.kind === "updown"
            ? (results.get(`${series} ${openTs}`)?.side ?? null)
            : null,
      }
    )
  }

  /** Takes in one message about a market, and says which markets it may have changed. */
  function hearMarket(msg: Row, ts: number | null): string[] {
    const ticker = textOf(msg, "market_ticker")
    const kind = textOf(msg, "event_type")
    const says = kind === null ? undefined : SAYS[kind]
    if (ticker === null || !says) return []
    const series = seriesOf(ticker)
    if (!SERIES.has(series)) return []
    const known = marketOf(ticker, series)
    known.touchedTs = newestTs
    const more = msg.additional_metadata
    const all: Row = {
      ...(typeof more === "object" && more !== null ? (more as Row) : {}),
      ...msg,
    }
    for (const field of says) {
      const value = all[field]
      if (value === undefined || value === null || value === "") continue
      // Without a time it only fills what nobody has said yet.
      const saidTs = ts ?? -Infinity
      if (saidTs < (known.saidTs.get(field) ?? -Infinity)) continue
      known.saidTs.set(field, saidTs)
      known.row[field] = value
      known.terms = undefined
    }
    if (kind === "created") known.listed = { ts: known.listed?.ts ?? ts }

    const changed = new Set([ticker])
    const eventTicker = textOf(known.row, "event_ticker")
    if (eventTicker !== null) {
      const tickers = events.get(eventTicker) ?? new Set()
      events.set(eventTicker, tickers.add(ticker))
      if (kind === "created" || kind === "metadata_updated")
        for (const other of tickers) changed.add(other)
    }
    const closeTs = known.listed && timeOf(known.row, "close_ts")
    const side = known.row.result
    if (
      closeTs !== null &&
      (side === "yes" || side === "no") &&
      termsOf(known)?.kind === "updown"
    ) {
      results.set(`${series} ${closeTs}`, { closeTs, side })
      for (const [other, one] of markets)
        if (one.series === series && timeOf(one.row, "open_ts") === closeTs)
          changed.add(other)
    }
    return [...changed]
  }

  function hearFees(msg: Row, ts: number | null): string[] {
    const eventTicker = textOf(msg, "event_ticker")
    if (eventTicker === null || !SERIES.has(seriesOf(eventTicker))) return []
    const saidTs = ts ?? -Infinity
    const before = fees.get(eventTicker)
    if (before && saidTs < before.ts) return []
    fees.delete(eventTicker)
    fees.set(eventTicker, { ts: saidTs, own: eventFeesFrom(msg) })
    const [oldest] = fees.keys()
    if (fees.size > MOST_FEES && oldest !== undefined) fees.delete(oldest)
    return inEvent(eventTicker)
  }

  return {
    get size() {
      return markets.size
    },
    hear({ type, msg, sentTs }, seenTs) {
      const isMarket = type === "market_lifecycle_v2"
      if (!isMarket && type !== "event_fee_update") return []
      try {
        const row = asRow(msg, type)
        const ts = optional(readNumber, row, "ts_ms") ?? sentTs
        if (ts !== null) newestTs = Math.max(newestTs, ts)
        const changed = isMarket ? hearMarket(row, ts) : hearFees(row, ts)
        prune()
        if (ts === null) return []
        /** Each event's strikes are read once for a message, however many markets it has. */
        const read = new Map<string, Terms[] | undefined>()
        const strikes = (eventTicker: string): Terms[] | undefined => {
          if (!read.has(eventTicker))
            read.set(eventTicker, strikesOf(eventTicker))
          return read.get(eventTicker)
        }
        return changed.flatMap((ticker): FactsEvent[] => {
          const known = markets.get(ticker)
          const facts = known && factsOf(ticker, known, strikes)
          if (!known || !facts) return []
          const told = JSON.stringify(facts)
          if (told === known.told) return []
          known.told = told
          // The newest time heard: never before anything that the facts hold.
          return [{ type: "facts", ticker, ts: newestTs, facts, seenTs }]
        })
      } catch (error) {
        if (!(error instanceof WireError)) throw error
        return []
      }
    },
  }
}
