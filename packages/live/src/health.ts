/** How each source is doing, in words for the page. */
import { newYork } from "@ktrader/core"
import type { FeedHealth } from "@ktrader/core"
import { nextTradingTs, tradingMs } from "@ktrader/core/trading-hours"
import { exchangesFor } from "@ktrader/feeds/exchanges/watch"
import { BITCOIN, BITCOIN_15M, COINS } from "@ktrader/kalshi/coins"
import type { Coin, UpDownSeries } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { SocketStatus } from "@ktrader/kalshi/socket"
import { pauseOf } from "@ktrader/kalshi/tickers"
import { WireError } from "@ktrader/kalshi/wire"

import { RATE_EVERY } from "./underlying-rate"

/** The sentence for a failed read. These two kinds of error are written for people, and neither ever holds a key. */
export const explain = (error: unknown): string =>
  error instanceof KalshiError || error instanceof WireError
    ? error.message
    : "Something went wrong while reading from Kalshi."

/** Polling is late by design. Without an answer for this long it is broken. */
const POLL_SILENCE = 15_000
/** The index comes once a second. After this long without it, it is away. */
export const INDEX_SILENCE = 5_000
/**
 * The same for an underlying whose price is asked for once a minute (`RATE_EVERY` in
 * `underlying-rate.ts`). The answer is there within two seconds. A turn tries for the last
 * time after four, and by then the price of the minute before has to be too old to buy at.
 */
export const RATE_SILENCE = RATE_EVERY + 3_000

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
  const { isLive, lastTs, delayMs, delayTs, clockGapMs, problem } = feed
  return {
    id: "kalshi",
    label: "Kalshi",
    state: isLive ? "live" : "connecting",
    lastTs,
    delayMs,
    ...(typeof delayTs === "number" && { delayTs }),
    ...(clockGapMs !== null && { clockGapMs }),
    note: pauseWords(now, of) ?? (isLive ? null : problem),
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
    note: pauseWords(now, of) ?? (state === "down" ? problem : news),
  }
}

/** "Kraken and Bitstamp", "Kraken", or "A, B, and C". */
const listed = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`

/** What stands in for a coin's official index while it is away: the exchanges that the coin's row names. */
function standIn(coin: Coin): string {
  const names = exchangesFor(coin.pair, coin.exchanges).map(
    ({ label }) => label
  )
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
 * How the official index does. While its price is not made on schedule nothing is
 * missing, so it is as well as when it arrives: the state is "live", and the note says
 * when the price comes back. Without a feed that could bring it (`canArrive`) it is as
 * bad at night as by day: nothing would come in the morning.
 *
 * @param index Null when there is no live feed, which is the only place it comes from.
 * @param coin The coin whose index it is.
 */
export function indexHealth(
  index: SocketStatus["index"] | null,
  now: number,
  coin: Coin = BITCOIN
): FeedHealth {
  const { lastTs = null, delayMs = null, problem = null } = index ?? {}
  const feed = { id: "index", label: "Official index", lastTs, delayMs }
  const { tradingHours, name } = coin
  if (lastTs !== null && now - lastTs < INDEX_SILENCE)
    return { ...feed, state: "live", note: null }
  const opensTs = nextTradingTs(tradingHours, now)
  const isClosed = opensTs !== null && opensTs !== now
  const closed = isClosed
    ? `The price of ${name} is not made now. It is made again ${dayWords(opensTs)}.`
    : null
  // A night explains a silence and nothing else. The feed counts plain time, so its `problem` calls every night a silence.
  if (index?.canArrive) {
    if (closed) return { ...feed, state: "live", note: closed }
    // In the first seconds of a morning the evening's last reading is the newest there can be.
    if (lastTs !== null && tradingMs(tradingHours, lastTs, now) < INDEX_SILENCE)
      return { ...feed, state: "live", note: null }
  }
  return {
    ...feed,
    state: index && !problem ? "connecting" : "down",
    note: [problem, closed, standIn(coin)]
      .filter((words) => words !== null)
      .join(" "),
  }
}

const WEEKDAYS =
  "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ")

/** "9:30 AM New York time" */
function clockWords(ts: number): string {
  const { hour, minute } = newYork(ts)
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"} New York time`
}

/** "on Monday at 9:30 AM New York time". A weekday is enough: the longest pauses take some days. */
const dayWords = (ts: number): string =>
  `on ${WEEKDAYS[newYork(ts).weekday] ?? ""} at ${clockWords(ts)}`

/**
 * Every Thursday night Kalshi closes for two hours, and a price that is not made around
 * the clock has its nights and weekends. Without this the page would look broken.
 */
function pauseWords(now: number, of: UpDownSeries): string | null {
  const pause = pauseOf(now, of)
  if (pause === null) return null
  return pause.why === "closed"
    ? `${of.coin.name} is closed now. The next contract opens ${dayWords(pause.until)}.`
    : `Kalshi is closed for its weekly maintenance. The next contract opens at ${clockWords(pause.until)}.`
}
