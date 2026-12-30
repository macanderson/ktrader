/**
 * A coin's price at the end of every minute of the last two days, for the
 * volatility model. Bitcoin's unless another coin is named.
 *
 * Bitstamp and Kraken publish one-minute candles that a browser may read. A
 * minute's price is the geometric mean of the exchanges that traded in it. When
 * none did, the last price stands, as it did in the study behind the model.
 * Kraken only goes back twelve hours, so before that Bitstamp is alone. That
 * hardly matters: adding Kraken changes the size of one-minute moves by under 1%.
 */
import type { SourceStatus } from "@ktrader/core"

import { explain, getText, SourceError, type Fetch } from "./http"
import { get, list, num, parseJson } from "./json"

export interface MinuteClose {
  /** The end of the minute. */
  ts: number
  close: number
  /** False when nobody traded, so this is an older price. */
  traded: boolean
}

export interface MinuteHistory {
  /**
   * Oldest first, without holes. Shorter than asked when only Kraken answered,
   * and empty when nobody did.
   */
  closes: MinuteClose[]
  statuses: SourceStatus[]
}

export interface Candle {
  /** The end of the minute. */
  ts: number
  close: number
  volume: number
}

const MINUTE = 60_000
/** Exchanges need a moment to publish a minute that has just ended. */
const PUBLISH_MS = 5_000
const BITSTAMP_PAGE = 1_000

export interface HistoryOptions {
  now: number
  minutes?: number
  /** The coin, by its symbol: "ETH". Bitcoin unless given. */
  symbol?: string
  fetch?: Fetch
}

export async function loadMinuteHistory({
  now,
  minutes = 2 * 24 * 60,
  symbol = "BTC",
  fetch,
}: HistoryOptions): Promise<MinuteHistory> {
  // Kraken answers to both names of Bitcoin's pair. This one is what was always asked for.
  const krakenPair = symbol === "BTC" ? "XBTUSD" : `${symbol}/USD`
  const to = Math.floor((now - PUBLISH_MS) / MINUTE) * MINUTE
  const from = to - (minutes - 1) * MINUTE

  const sources = [
    {
      id: "bitstamp-history",
      label: "Bitstamp price history",
      load: () => loadBitstampCandles({ symbol, from, to, fetch }),
    },
    {
      id: "kraken-history",
      label: "Kraken price history",
      load: async () =>
        parseKrakenCandles(
          await readJson(
            `https://api.kraken.com/0/public/OHLC?pair=${krakenPair}&interval=1`,
            fetch
          )
        ),
    },
  ]

  const loaded = await Promise.all(
    sources.map(async ({ id, label, load }) => {
      try {
        const candles = await load()
        if (candles.length === 0)
          throw new SourceError("The answer has no candles.")
        return { candles, status: { id, label, okTs: now, error: null } }
      } catch (error) {
        const status = { id, label, okTs: null, error: explain(error) }
        return { candles: [], status }
      }
    })
  )
  return {
    closes: mergeCandles(
      loaded.map((one) => one.candles),
      from,
      to
    ),
    statuses: loaded.map((one) => one.status),
  }
}

const readJson = async (url: string, fetch?: Fetch): Promise<unknown> =>
  parseJson((await getText(url, { fetch })).body)

export interface CandlesRequest extends Pick<
  HistoryOptions,
  "symbol" | "fetch"
> {
  /** The ends of the first and the last minute. */
  from: number
  to: number
}

/**
 * Bitstamp's candles of the minutes that ended from `from` to `to`, as far back as
 * you like. A page is always whole, so some later ones can follow. Fails when
 * Bitstamp does not answer.
 */
export async function loadBitstampCandles({
  symbol = "BTC",
  from,
  to,
  fetch,
}: CandlesRequest): Promise<Candle[]> {
  const pair = `${symbol.toLowerCase()}usd`
  const minutes = (to - from) / MINUTE + 1
  const pages = Array.from(
    { length: Math.ceil(minutes / BITSTAMP_PAGE) },
    (_, page) => {
      const start = from / 1_000 - 60 + page * BITSTAMP_PAGE * 60
      return readJson(
        `https://www.bitstamp.net/api/v2/ohlc/${pair}/?step=60&limit=${BITSTAMP_PAGE}&start=${start}`,
        fetch
      )
    }
  )
  return (await Promise.all(pages)).flatMap(parseBitstampCandles)
}

/** One close for every minute from the first trade until the last minute any exchange knows about. */
export function mergeCandles(
  exchanges: readonly (readonly Candle[])[],
  from: number,
  to: number
): MinuteClose[] {
  const minutes = new Map<number, { logs: number; exchanges: number }>()
  let last = -Infinity
  for (const { ts, close, volume } of exchanges.flat()) {
    if (ts < from || ts > to) continue
    last = Math.max(last, ts)
    if (volume <= 0 || close <= 0) continue
    const minute = minutes.get(ts) ?? { logs: 0, exchanges: 0 }
    minute.logs += Math.log(close)
    minute.exchanges++
    minutes.set(ts, minute)
  }

  const closes: MinuteClose[] = []
  let close = 0
  for (let ts = Math.min(...minutes.keys()); ts <= last; ts += MINUTE) {
    const minute = minutes.get(ts)
    if (minute) close = Math.exp(minute.logs / minute.exchanges)
    closes.push({ ts, close, traded: minute !== undefined })
  }
  return closes
}

/** https://www.bitstamp.net/api/#tag/Market-info/operation/GetOHLCData */
export function parseBitstampCandles(body: unknown): Candle[] {
  const candles = get(get(body, "data"), "ohlc")
  if (!Array.isArray(candles))
    throw new SourceError("The answer has no candles.")
  return candles.flatMap((candle) =>
    toCandle(
      get(candle, "timestamp"),
      get(candle, "close"),
      get(candle, "volume")
    )
  )
}

/** https://docs.kraken.com/api/docs/rest-api/get-ohlc-data */
export function parseKrakenCandles(body: unknown): Candle[] {
  // Kraken reports its errors with HTTP 200.
  const [error] = list(get(body, "error"))
  if (typeof error === "string") throw new SourceError(`Kraken said: ${error}`)
  // The key is Kraken's own name for the pair, next to a cursor called "last".
  const result = Object.entries(get(body, "result") ?? {}).find(
    ([key]) => key !== "last"
  )
  if (!result) throw new SourceError("The answer has no candles.")
  return list(result[1]).flatMap((row) => {
    const [time, , , , close, , volume] = list(row)
    return toCandle(time, close, volume)
  })
}

/** Both exchanges stamp a candle with its first second. */
function toCandle(time: unknown, close: unknown, volume: unknown): Candle[] {
  const [seconds, price, size] = [num(time), num(close), num(volume)]
  return seconds === null || price === null || size === null
    ? []
    : [{ ts: seconds * 1_000 + MINUTE, close: price, volume: size }]
}
