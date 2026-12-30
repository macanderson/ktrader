/** How each source is doing, in words for the page. */
import { newYork } from "@ktrader/core"
import type { FeedHealth } from "@ktrader/core"
import { exchangesFor } from "@ktrader/feeds/exchanges/watch"
import { BITCOIN, BITCOIN_15M, COINS } from "@ktrader/kalshi/coins"
import type { Coin, UpDownSeries } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { SocketStatus } from "@ktrader/kalshi/socket"
import { currentWindow, nextWindow } from "@ktrader/kalshi/tickers"
import { WireError } from "@ktrader/kalshi/wire"

/** The sentence for a failed read. These two kinds of error are written for people, and neither ever holds a key. */
export const explain = (error: unknown): string =>
  error instanceof KalshiError || error instanceof WireError
    ? error.message
    : "Something went wrong while reading from Kalshi."

/** Polling is late by design. Without an answer for this long it is broken. */
const POLL_SILENCE = 15_000
/** The index comes once a second. After this long without it, it is away. */
export const INDEX_SILENCE = 5_000

interface Reads {
  /** When Kalshi last answered with something useful. */
  okTs: number | null
  /** What went wrong since then. */
  problem: string | null
}

export interface PollStatus extends Reads {
  /** They cost the most, so they are the first to be refused. */
  trades: Reads
}

/** @param of The series the feed is for. Its timetable says when Kalshi is closed. */
export function liveHealth(
  feed: SocketStatus,
  now: number,
  of: UpDownSeries = BITCOIN_15M
): FeedHealth {
  const { isLive, lastTs, delayMs, clockGapMs, problem } = feed
  return {
    id: "kalshi",
    label: "Kalshi",
    state: isLive ? "live" : "connecting",
    lastTs,
    delayMs,
    ...(clockGapMs !== null && { clockGapMs }),
    note: maintenance(now, of) ?? (isLive ? null : problem),
  }
}

/** @param why The reason for polling, as one sentence. */
export function pollHealth(
  { okTs, problem, trades }: PollStatus,
  why: string,
  now: number,
  of: UpDownSeries = BITCOIN_15M
): FeedHealth {
  const isFresh = (ts: number | null): boolean =>
    ts !== null && now - ts < POLL_SILENCE
  const state = isFresh(okTs)
    ? "delayed"
    : problem === null
      ? "connecting"
      : "down"
  const isMissingTrades = trades.problem !== null && !isFresh(trades.okTs)
  const news = isMissingTrades
    ? `${why} Trades are missing. ${trades.problem}`
    : why
  return {
    id: "kalshi",
    label: "Kalshi",
    state,
    lastTs: okTs,
    delayMs: null,
    note: maintenance(now, of) ?? (state === "down" ? problem : news),
  }
}

/** "Kraken and Bitstamp", "Kraken", or "A, B, and C". */
const listed = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`

/** What stands in for a coin's official index while it is away: the exchanges that the coin's row names. */
function standIn(coin: Coin): string {
  const names = exchangesFor(coin.id, coin.exchanges).map(({ label }) => label)
  return names.length === 0
    ? `Without the official index there is no price of ${coin.name}.`
    : `Without the official index, ${coin.name}'s price is an estimate from ${listed(names)}.`
}

/**
 * What Kalshi answered to `askIndexList`, as one line for the log and the page:
 * of which of our coins this key gets the official index. Null when Kalshi did not say.
 */
export function indexesSent(ids: readonly string[] | null): string | null {
  if (ids === null) return null
  const names = (isListed: boolean): string[] =>
    COINS.flatMap(({ index, name }) =>
      ids.includes(index) === isListed ? [name] : []
    )
  const [sent, missing] = [names(true), names(false)]
  if (sent.length === 0)
    return "Kalshi lists no official index of a coin that is followed here."
  const rest =
    missing.length === 0 ? "" : ` It does not list that of ${listed(missing)}.`
  return `Kalshi sends the official index of: ${listed(sent)}.${rest}`
}

/**
 * @param index Null when there is no live feed, which is the only place it comes from.
 * @param coin The coin whose index it is.
 */
export function indexHealth(
  index: SocketStatus["index"] | null,
  now: number,
  coin: Coin = BITCOIN
): FeedHealth {
  const { lastTs = null, delayMs = null, problem = null } = index ?? {}
  const isFresh = lastTs !== null && now - lastTs < INDEX_SILENCE
  const missing = standIn(coin)
  return {
    id: "index",
    label: "Official index",
    state: isFresh ? "live" : index && !problem ? "connecting" : "down",
    lastTs,
    delayMs,
    note: isFresh ? null : problem ? `${problem} ${missing}` : missing,
  }
}

/** Every Thursday night Kalshi closes for two hours. Without this the page would look broken. */
function maintenance(now: number, of: UpDownSeries): string | null {
  if (currentWindow(now, of)) return null
  const { hour, minute } = newYork(nextWindow(now, of).openTs)
  const time = `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`
  return `Kalshi is closed for its weekly maintenance. The next contract opens at ${time} New York time.`
}
