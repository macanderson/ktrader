/** How each source is doing, in words for the page. */
import { newYork } from "@ktrader/core"
import type { FeedHealth } from "@ktrader/core"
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
/** The index comes once a second. */
const INDEX_SILENCE = 5_000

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

export function liveHealth(feed: SocketStatus, now: number): FeedHealth {
  const { isLive, lastTs, delayMs, clockGapMs, problem } = feed
  return {
    id: "kalshi",
    label: "Kalshi",
    state: isLive ? "live" : "connecting",
    lastTs,
    delayMs,
    ...(clockGapMs !== null && { clockGapMs }),
    note: maintenance(now) ?? (isLive ? null : problem),
  }
}

/** @param why The reason for polling, as one sentence. */
export function pollHealth(
  { okTs, problem, trades }: PollStatus,
  why: string,
  now: number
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
    note: maintenance(now) ?? (state === "down" ? problem : news),
  }
}

/** @param index Null when there is no live feed, which is the only place it comes from. */
export function indexHealth(
  index: SocketStatus["index"] | null,
  now: number
): FeedHealth {
  const { lastTs = null, delayMs = null, problem = null } = index ?? {}
  const isFresh = lastTs !== null && now - lastTs < INDEX_SILENCE
  const missing =
    "Without the official index, Bitcoin's price is an estimate from Kraken and Bitstamp."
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
function maintenance(now: number): string | null {
  if (currentWindow(now)) return null
  const { hour, minute } = newYork(nextWindow(now).openTs)
  const time = `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`
  return `Kalshi is closed for its weekly maintenance. The next contract opens at ${time} New York time.`
}
