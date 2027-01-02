/**
 * Kalshi's lifecycle messages (channel `market_lifecycle_v2`) as the `facts` events of the variables
 * (`@ktrader/core/variables/events`). The bot's socket and whoever reads the recorded messages of the past both
 * call `createFactsFeed().hear`, or the two would not be equal. Pure: it reads no clock and no network.
 *
 * Built from Kalshi's documentation and not yet compared with real messages. A wrong guess about the fields shows
 * as no facts, and in `untimed` and `held`.
 *
 * - `ts` is Kalshi's time: the message's `ts_ms`, else the `sending_ts_ms` around it. The documentation names only
 *   the second for this channel. A time more than a minute after the arrival is wrong and counts as none. A message
 *   without a time is taken in, gives no event and is counted in `untimed`.
 * - Only a market whose `created` was heard has facts. A bot that started later knows nothing of the markets that
 *   were listed before. Filling those in from a REST answer, dated with the time of that read, comes with the
 *   wiring into the bot: facts are then missing for a while, and never different.
 * - Each field keeps what Kalshi said last by its own time, so messages may come twice or out of order. A strike
 *   in words or in full from before the newest number does not count, nor do price ranges from before the newest
 *   name of the ladder.
 * - No facts, rather than a guess, while the prices that a market can trade at are not known (only `linear_cent`
 *   says them by its name), an event's own fees are of a kind that nobody here knows, or all that is known of a
 *   strike is a number that is cut short.
 * - Fees are no part of a lifecycle message, except an event's own (`event_fee_update`). All else is the fee of
 *   the series, which nobody announces here: `seriesFees`.
 * - `eventStrikes` is given of up-or-down contracts alone, whose events have one market. No message says how many
 *   markets another event has, and a part of its strikes would rank them wrong.
 * - `seriesSinceTs` is never known: no message says it.
 * - It says a fact once. A listener that forgot a market (`end`) does not get it again.
 * - After a break in the line call `lose`. The feed cannot take back what it has said, and a listener keeps the
 *   old facts: once `gap` takes the stream "facts", the wiring sends one with the tickers that `lose` gave back.
 */
import type { FeeSchedule, Side } from "@ktrader/core"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import type { MarketEvent, MarketFacts } from "@ktrader/core/variables/events"

import { seriesOf } from "./coins"
import { marketFacts } from "./market-facts"
import { countingFields, eventFeesFrom, termsFrom } from "./normalize"
import { KALSHI_SERIES } from "./series-rows"
import { asRow, optional, readNumber, readSeconds, WireError } from "./wire"
import type { Frame, Row } from "./wire"

/** How long after its close a market, and how it ended, is remembered. The next contract opens at the close. */
const KEEP_MS = 3_600_000
const PRUNE_EVERY_MS = 60_000
/** An event's own fees may be said before any of its markets. Of the events without one, so many are remembered. */
const MOST_FEES = 1_000
/** A time of Kalshi's this far after the arrival cannot be right: taken at its word, all markets would be forgotten. */
const AHEAD_MS = 60_000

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
  created: [
    "open_ts",
    "close_ts",
    "price_level_structure",
    "price_ranges",
    "event_ticker",
    ...TERMS,
  ],
  metadata_updated: TERMS,
  close_date_updated: ["close_ts"],
  price_level_structure_updated: ["price_level_structure", "price_ranges"],
  determined: ["result"],
}
/** Kinds that say one thing anew, the first of `SAYS`. Without it, what was known of that no longer holds. */
const RENEWS: ReadonlySet<string> = new Set([
  "close_date_updated",
  "price_level_structure_updated",
  "determined",
])

const SERIES = new Set(KALSHI_SERIES.map(({ series }) => series))

export type FactsEvent = Extract<MarketEvent, { type: "facts" }>

export interface FactsFeed {
  /**
   * One message of the channel, as `readFrame` gives it, and when it arrived. Gives the facts that it changed,
   * of its own market and of others: an event's fees are part of every market of it, and a result is part of the
   * next contract. A message that cannot be read changes nothing.
   */
  hear(
    message: Pick<Frame, "type" | "msg" | "sentTs">,
    seenTs: number
  ): FactsEvent[]
  /**
   * Messages of these series, or of all, may be missing from here on. Their markets are forgotten, with their
   * results, and an event's own fees count as unknown until said again: no facts come of what was known before.
   * Gives the markets whose facts were given and no longer hold.
   */
  lose(series?: ReadonlySet<string>): string[]
  /** How much it remembers. */
  readonly held: {
    markets: number
    events: number
    results: number
    fees: number
  }
  /** Messages of followed series that had no time of Kalshi's, and so gave no event. */
  readonly untimed: number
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
    const saidAt = (field: string) => known.saidTs.get(field) ?? -Infinity
    const row = countingFields(known.row, known.series, saidAt)
    known.terms = row && termsFrom(row, known.series)
  } catch (error) {
    if (!(error instanceof WireError)) throw error
    known.terms = null
  }
  return known.terms
}

const isUpDown = (series: string): boolean =>
  termsFrom({}, series).kind === "updown"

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
  /** The tickers of each event, which share its fees. */
  const events = new Map<string, Set<string>>()
  /** An event's own fees, null for those of its series again, or a kind that nobody knows. */
  const fees = new Map<
    string,
    { ts: number; own: FeeSchedule | null | "unknown" }
  >()
  /** How up-or-down contracts ended, by ticker. No other kind gets in, so no other has a `before`. */
  const results = new Map<
    string,
    { series: string; closeTs: number; side: Side }
  >()
  /** The newest time of Kalshi's that each series was heard with: what else is heard changes nothing of it. */
  const newest = new Map<string, number>()
  const newestOf = (series: string): number => newest.get(series) ?? -Infinity
  let latestTs = -Infinity
  let pruneTs = -Infinity
  let untimed = 0

  const marketOf = (ticker: string, series: string): Known => {
    const known = markets.get(ticker)
    if (known) return known
    const fresh: Known = {
      ...{ series, row: {}, saidTs: new Map() },
      ...{ listed: null, touchedTs: newestOf(series), told: null },
    }
    markets.set(ticker, fresh)
    return fresh
  }

  /** Gives the event of the market when it was the last one of it. */
  function forget(ticker: string, known: Known): string | null {
    markets.delete(ticker)
    const eventTicker = textOf(known.row, "event_ticker")
    if (eventTicker === null) return null
    const tickers = events.get(eventTicker)
    tickers?.delete(ticker)
    if (tickers?.size !== 0) return null
    events.delete(eventTicker)
    return eventTicker
  }

  function prune(): void {
    if (latestTs < pruneTs) return
    pruneTs = latestTs + PRUNE_EVERY_MS
    const oldTs = (series: string): number => newestOf(series) - KEEP_MS
    for (const [ticker, known] of markets) {
      // Without a close it is the rest of a market that was never listed here.
      const endTs =
        (known.listed && timeOf(known.row, "close_ts")) ?? known.touchedTs
      if (endTs >= oldTs(known.series)) continue
      const emptied = forget(ticker, known)
      if (emptied !== null) fees.delete(emptied)
    }
    for (const [ticker, { series, closeTs }] of results)
      if (closeTs < oldTs(series)) results.delete(ticker)
  }

  /** How the contracts of the series ended that closed then. Null when none is known, or they differ. */
  function beforeOf(series: string, openTs: number): Side | null {
    const sides = new Set<Side>()
    for (const result of results.values())
      if (result.series === series && result.closeTs === openTs)
        sides.add(result.side)
    const [side] = sides
    return sides.size === 1 ? (side ?? null) : null
  }

  /** The facts as they stand. Null while it was not listed, or when a part of them is unknown. */
  function factsOf(ticker: string, known: Known): MarketFacts | null {
    const { row, series, listed } = known
    const terms = termsOf(known)
    const openTs = timeOf(row, "open_ts")
    const closeTs = timeOf(row, "close_ts")
    if (!listed || !terms || openTs === null || closeTs === null) return null
    const eventTicker = textOf(row, "event_ticker")
    const own = eventTicker === null ? undefined : fees.get(eventTicker)?.own
    if (own === "unknown") return null
    const isAlone = terms.kind === "updown"
    const hasStrike = terms.floorStrike !== null || terms.capStrike !== null
    return marketFacts(
      {
        ...{ ticker, openTs, closeTs },
        ...terms,
        fees: own ?? seriesFees(series),
      },
      {
        listedTs: listed.ts,
        event: isAlone && hasStrike ? [terms] : undefined,
        before: beforeOf(series, openTs),
      }
    )
  }

  /** Takes in one message about a market, and says which markets it may have changed. */
  function hearMarket(msg: Row, series: string, ts: number | null): string[] {
    const ticker = textOf(msg, "market_ticker")
    const kind = textOf(msg, "event_type")
    const says = kind === null ? undefined : SAYS[kind]
    const renews = kind !== null && RENEWS.has(kind)
    if (ticker === null || !says) return []
    const known = marketOf(ticker, series)
    known.touchedTs = newestOf(series)
    const more = msg.additional_metadata
    const all: Row = {
      ...(typeof more === "object" && more !== null ? (more as Row) : {}),
      ...msg,
    }
    for (const field of says) {
      const value = all[field]
      const isEmpty = value === undefined || value === null || value === ""
      if (isEmpty && !(renews && field === says[0])) continue
      // Without a time it only fills what nobody has said yet.
      const saidTs = ts ?? -Infinity
      if (saidTs < (known.saidTs.get(field) ?? -Infinity)) continue
      known.saidTs.set(field, saidTs)
      known.row[field] = value
      known.terms = undefined
    }
    if (kind === "created") {
      const first = Math.min(known.listed?.ts ?? Infinity, ts ?? Infinity)
      known.listed = { ts: first === Infinity ? null : first }
    }

    const changed = new Set([ticker])
    const eventTicker = textOf(known.row, "event_ticker")
    if (eventTicker !== null) {
      const tickers = events.get(eventTicker) ?? new Set()
      events.set(eventTicker, tickers.add(ticker))
    }
    if (known.listed && isUpDown(series)) {
      // Taken out first: it may have been corrected, or belong to another close by now.
      const oldTs = results.get(ticker)?.closeTs
      results.delete(ticker)
      const closeTs = timeOf(known.row, "close_ts")
      const side = known.row.result
      const isSide = side === "yes" || side === "no"
      if (closeTs !== null && isSide)
        results.set(ticker, { series, closeTs, side })
      const nowTs = results.get(ticker)?.closeTs
      if (oldTs !== undefined || nowTs !== undefined)
        for (const [other, one] of markets) {
          const openTs = timeOf(one.row, "open_ts")
          if (one.series === series && (openTs === oldTs || openTs === nowTs))
            changed.add(other)
        }
    }
    return [...changed]
  }

  function hearFees(msg: Row, ts: number | null): string[] {
    const eventTicker = textOf(msg, "event_ticker")
    if (eventTicker === null) return []
    const saidTs = ts ?? -Infinity
    const before = fees.get(eventTicker)
    if (before && saidTs < before.ts) return []
    let own: FeeSchedule | null | "unknown"
    try {
      own = eventFeesFrom(msg)
    } catch (error) {
      if (!(error instanceof WireError)) throw error
      // Never the fee of before, and never the series' own in its place.
      own = "unknown"
    }
    fees.delete(eventTicker)
    fees.set(eventTicker, { ts: saidTs, own })
    if (fees.size > MOST_FEES)
      // One with a market is not given up: that market would then show the fee of its series.
      for (const key of fees.keys())
        if (!events.has(key)) {
          fees.delete(key)
          break
        }
    return [...(events.get(eventTicker) ?? [])]
  }

  return {
    get held() {
      return {
        ...{ markets: markets.size, events: events.size },
        ...{ results: results.size, fees: fees.size },
      }
    },
    get untimed() {
      return untimed
    },
    lose(lost = SERIES) {
      const gone: string[] = []
      for (const [ticker, known] of markets) {
        if (!lost.has(known.series)) continue
        if (known.told !== null) gone.push(ticker)
        forget(ticker, known)
      }
      for (const [ticker, { series }] of results)
        if (lost.has(series)) results.delete(ticker)
      for (const [eventTicker, own] of fees)
        if (lost.has(seriesOf(eventTicker))) own.own = "unknown"
      return gone
    },
    hear({ type, msg, sentTs }, seenTs) {
      const isMarket = type === "market_lifecycle_v2"
      if (!isMarket && type !== "event_fee_update") return []
      try {
        const row = asRow(msg, type)
        const name = textOf(row, isMarket ? "market_ticker" : "event_ticker")
        const series = name === null ? null : seriesOf(name)
        if (series === null || !SERIES.has(series)) return []
        const saidTs = optional(readNumber, row, "ts_ms") ?? sentTs
        const ts =
          saidTs !== null && saidTs <= seenTs + AHEAD_MS ? saidTs : null
        if (ts === null) untimed++
        else {
          newest.set(series, Math.max(newestOf(series), ts))
          latestTs = Math.max(latestTs, ts)
        }
        const changed = isMarket
          ? hearMarket(row, series, ts)
          : hearFees(row, ts)
        prune()
        if (ts === null) return []
        return changed.flatMap((ticker): FactsEvent[] => {
          const known = markets.get(ticker)
          const facts = known && factsOf(ticker, known)
          if (!known || !facts) return []
          const told = JSON.stringify(facts)
          if (told === known.told) return []
          known.told = told
          // The newest time heard of its series: never before anything that the facts hold.
          const heardTs = newestOf(known.series)
          return [{ type: "facts", ticker, ts: heardTs, facts, seenTs }]
        })
      } catch (error) {
        if (!(error instanceof WireError)) throw error
        return []
      }
    },
  }
}
