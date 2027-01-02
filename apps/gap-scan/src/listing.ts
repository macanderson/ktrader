/**
 * Reads what is open on Kalshi: every event with its contracts, their rules and their fees. New
 * series come in by themselves. Only public lists are read, a page at a time, so that the whole
 * list is spread over minutes and no other program of ours has to wait for it.
 */
import type { FeeSchedule } from "@ktrader/core"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { eventFeesFrom, seriesFrom } from "@ktrader/kalshi/normalize"
import {
  asRow,
  optional,
  readFlag,
  readNumber,
  readRows,
  readText,
  readTime,
  type Row,
  WireError,
} from "@ktrader/kalshi/wire"
import { isShortMarket, saysOf } from "@ktrader/live/jobs/seal-series"

import type { ListedEvent, ListedMarket } from "./rules/lines"
import type { StrikeFields } from "./rules/strike"

const PAGE = 200

export interface SeriesFacts {
  fees: FeeSchedule
  /** The file of the contract terms, such as BTC. */
  terms: string
}

export interface Listed {
  events: ListedEvent[]
  /** What was left out before its rules were read, and why. */
  skipped: {
    /** Bitcoin's windows of 15 minutes or less, which stay unread until the January test. */
    sealed: number
    /** Series that charge by a rule we cannot work out. */
    fees: number
    /** Rows that we could not read. */
    unread: number
  }
}

/** Facts of every series, by its ticker. Null for one that charges by a rule we do not know. */
export async function readSeries(
  rest: Pick<KalshiRest, "read">
): Promise<Map<string, SeriesFacts | null>> {
  const body = await rest.read("/series")
  return new Map(
    readRows(body, "series").map((row): [string, SeriesFacts | null] => [
      readText(row, "ticker"),
      factsOf(row),
    ])
  )
}

function factsOf(row: Row): SeriesFacts | null {
  try {
    const { fees } = seriesFrom(row)
    // `tradeFee` has no amount for a flat fee: Kalshi gives one for each contract.
    if (fees.kind === "flat") return null
    const url = optional(readText, row, "contract_terms_url") ?? ""
    return { fees, terms: /([^/]+)\.pdf$/i.exec(url)?.[1] ?? "" }
  } catch (error) {
    if (error instanceof WireError) return null
    throw error
  }
}

/** Every open event, one page after the other with `pause` in between. */
export async function readOpen(
  rest: Pick<KalshiRest, "read">,
  series: ReadonlyMap<string, SeriesFacts | null>,
  pause: () => Promise<void>
): Promise<Listed> {
  const listed: Listed = {
    events: [],
    skipped: { sealed: 0, fees: 0, unread: 0 },
  }
  for (let cursor: string | null = null; ;) {
    const body: Row = await rest.read("/events", {
      query: {
        status: "open",
        with_nested_markets: true,
        limit: PAGE,
        cursor,
      },
    })
    for (const row of readRows(body, "events")) addEvent(row, series, listed)
    cursor = optional(readText, body, "cursor")
    if (cursor === null || cursor === "") return listed
    await pause()
  }
}

export function addEvent(
  row: Row,
  series: ReadonlyMap<string, SeriesFacts | null>,
  { events, skipped }: Listed
): void {
  const ticker = readText(row, "series_ticker")
  const markets = readRows(row, "markets")
  const says = saysOf(ticker)
  // Before anything of it is read: a name that leaves it open is taken for sealed.
  if (says === "covered") {
    skipped.sealed += markets.length
    return
  }
  const facts = series.get(ticker)
  const fees = facts && (ownFees(row) ?? facts.fees)
  if (!facts || !fees) {
    skipped.fees += markets.length
    return
  }
  const read = markets.flatMap((market): ListedMarket[] => {
    const one = marketFrom(market)
    if (one === null) skipped.unread++
    else if (says === "unsaid" && isShortMarket(one)) skipped.sealed++
    else if (market.status === "active") return [one]
    return []
  })
  if (read.length > 0)
    events.push({
      ticker: readText(row, "event_ticker"),
      series: ticker,
      terms: facts.terms,
      fees,
      isExclusive: optional(readFlag, row, "mutually_exclusive") ?? false,
      markets: read,
    })
}

function ownFees(row: Row): FeeSchedule | null {
  try {
    return eventFeesFrom(row)
  } catch {
    return null
  }
}

export function marketFrom(
  value: unknown
): (ListedMarket & { openTs: number }) | null {
  try {
    const row = asRow(value, "market")
    const closeTs = readTime(row, "close_time")
    return {
      ticker: readText(row, "ticker"),
      primary: readText(row, "rules_primary"),
      secondary: optional(readText, row, "rules_secondary") ?? "",
      strike: strikeFrom(row),
      openTs: readTime(row, "open_time"),
      closeTs,
      payTs: optional(readTime, row, "expected_expiration_time") ?? closeTs,
      volume: Number(row.volume_24h_fp ?? 0) || 0,
    }
  } catch (error) {
    if (error instanceof WireError) return null
    throw error
  }
}

/** Dogecoin has strikes finer than Kalshi's own fields, so it has them as texts in `custom_strike`. */
function strikeFrom(row: Row): StrikeFields {
  const own = row.custom_strike
  if (row.strike_type === "custom" && own !== null && typeof own === "object") {
    const fields = asRow(own, "custom_strike")
    if (typeof fields.strike_type === "string")
      return {
        type: fields.strike_type,
        floor: numberIn(fields.floor_strike),
        cap: numberIn(fields.cap_strike),
      }
  }
  return {
    type: optional(readText, row, "strike_type"),
    floor: optional(readNumber, row, "floor_strike"),
    cap: optional(readNumber, row, "cap_strike"),
  }
}

/** Null for the empty text that stands for "no such end". */
const numberIn = (text: unknown): number | null =>
  typeof text === "string" &&
  text.trim() !== "" &&
  Number.isFinite(Number(text))
    ? Number(text)
    : null
