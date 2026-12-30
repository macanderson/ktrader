/**
 * Kalshi's public REST API, made up from the clock alone, for tests that run
 * hours in a moment. Strikes and results appear as late as they really do.
 */
import type { Book, MarketSpec, Print, Quote, Side } from "@ktrader/core"
import { BITCOIN_15M, upDownOf, upDownOfTicker } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import {
  isHourly,
  nextEvents,
  parseEvent,
  parseMarket,
  windowMs,
} from "@ktrader/kalshi/tickers"
import type { Row } from "@ktrader/kalshi/wire"

import type { HubRest } from "../hub"
import { hourSpecs, windowSpec } from "./specs"

const SECOND = 1_000

/** What each request costs at the real one. */
const TOKENS = { event: 10, books: 10, trades: 50 }
/** What fits into one answer. */
const [TRADES_AT_ONCE, BOOKS_AT_ONCE] = [1_000, 100]

export const REFUSAL = "Kalshi answered 429: too many requests"

export interface FakeKalshi {
  rest: HubRest
  requests: { kind: keyof typeof TOKENS; ts: number; tokens: number }[]
  /** Every request fails with this error until it is null again. */
  failure: Error | null
  /** The same for one kind of request only. */
  readonly refused: Set<keyof typeof TOKENS>
  /** Events Kalshi knows nothing about. */
  readonly unlisted: Set<string>
  /** Contracts that are paused. */
  readonly paused: Set<string>
  /** The contracts of an event as they are now. */
  contracts(eventTicker: string): MarketSpec[]
  /** The trades of a window from one moment until just before another, oldest first. */
  tradesBetween(ticker: string, from: number, to: number): Print[]
}

export interface FakeOptions {
  now?: () => number
  /** What the coin costs, always. Contracts settle there too. Bitcoin's price unless told otherwise. */
  price?: number
  /** How far below the price the strike of an up-or-down contract is. */
  below?: number
  tradesPerSecond?: number
}

export function fakeKalshi({
  now = Date.now,
  price = 50_010,
  below = 10,
  tradesPerSecond = 5,
}: FakeOptions = {}): FakeKalshi {
  const every = SECOND / tradesPerSecond

  function contracts(eventTicker: string): MarketSpec[] {
    const event = parseEvent(eventTicker)
    if (!event || fake.unlisted.has(eventTicker))
      throw new KalshiError("Kalshi answered 404: not found", 404, "not_found")
    const { closeTs, series } = event
    const upDown = upDownOf(series)
    if (upDown) {
      const openTs = closeTs - windowMs(upDown)
      return [current(windowSpec(openTs, {}, upDown), 2 * SECOND)]
    }
    const [hour] = isHourly(series) ? nextEvents(series, closeTs - 1, 1) : []
    if (!hour) throw new Error(`no such hour: ${eventTicker}`)
    return hourSpecs({ closeTs, openTs: hour.openTs, spacing: hour.spacing })
      .filter((spec) => spec.eventTicker === eventTicker)
      .map((spec) => current(spec, 95 * SECOND))
  }

  function current(spec: MarketSpec, resultAfter: number): MarketSpec {
    const ts = now()
    const { openTs, closeTs, kind, capStrike } = spec
    const isStruck = ts >= openTs + SECOND / 2
    const floorStrike =
      kind === "updown" && isStruck ? price - below : spec.floorStrike
    const pays =
      price >= (floorStrike ?? 0) && (capStrike === null || price <= capStrike)
    const result: Side | null =
      ts < closeTs + resultAfter ? null : pays ? "yes" : "no"
    return {
      ...spec,
      floorStrike,
      status:
        result !== null
          ? "determined"
          : ts >= closeTs
            ? "closed"
            : ts < openTs
              ? "unopened"
              : fake.paused.has(spec.ticker)
                ? "paused"
                : "open",
      result,
      // The average follows a second after the result.
      settledAt: ts < closeTs + resultAfter + SECOND ? null : price,
    }
  }

  function tradesBetween(ticker: string, from: number, to: number): Print[] {
    const closeTs = parseMarket(ticker)?.closeTs ?? 0
    const length = windowMs(upDownOfTicker(ticker) ?? BITCOIN_15M)
    const firstTs = Math.max(from, closeTs - length)
    const prints: Print[] = []
    for (
      let n = Math.ceil(firstTs / every);
      n * every < Math.min(to, closeTs);
      n++
    )
      prints.push({
        id: `${ticker}/${n}`,
        ticker,
        ts: n * every,
        price: 5_000,
        qty: 100,
        taker: n % 2 === 0 ? "yes" : "no",
        block: false,
      })
    return prints
  }

  const quote = (ticker: string): Quote => ({
    ticker,
    ts: now(),
    bid: 4_900,
    bidQty: 300,
    ask: 5_100,
    askQty: 200,
    last: 5_000,
  })

  const book = (ticker: string): Book => ({
    ticker,
    ts: now(),
    bids: [
      { price: 4_900, qty: 300 },
      { price: 4_800, qty: 900 },
    ],
    asks: [{ price: 5_100, qty: 200 }],
  })

  async function answer<T>(
    kind: keyof typeof TOKENS,
    body: () => T,
    signal?: AbortSignal
  ): Promise<T> {
    fake.requests.push({ kind, ts: now(), tokens: TOKENS[kind] })
    await Promise.resolve()
    signal?.throwIfAborted()
    if (fake.failure) throw fake.failure
    if (fake.refused.has(kind)) throw new KalshiError(REFUSAL, 429, "too_many")
    return body()
  }

  const fake: FakeKalshi = {
    requests: [],
    failure: null,
    refused: new Set(),
    unlisted: new Set(),
    paused: new Set(),
    contracts,
    tradesBetween,
    rest: {
      event: (ticker, signal) =>
        answer(
          "event",
          () => ({
            ticker,
            seriesTicker: ticker.replace(/-.*$/, ""),
            title: ticker,
            markets: contracts(ticker).map((spec) => ({
              spec,
              quote: quote(spec.ticker),
              volume: 0,
              openInterest: 0,
            })),
          }),
          signal
        ),
      async books(tickers, signal) {
        const found: Book[] = []
        for (let i = 0; i < tickers.length; i += BOOKS_AT_ONCE) {
          const some = tickers.slice(i, i + BOOKS_AT_ONCE)
          found.push(...(await answer("books", () => some.map(book), signal)))
        }
        return found
      },
      async list(_path, _field, { query = {}, signal, enough }) {
        const fromTs = Number(query.min_ts) * SECOND
        const prints = tradesBetween(
          String(query.ticker),
          fromTs,
          now()
        ).reverse()
        const found: Row[] = []
        for (;;) {
          const from = found.length
          const page = await answer(
            "trades",
            () => prints.slice(from, from + TRADES_AT_ONCE).map(tradeRow),
            signal
          )
          found.push(...page)
          if (found.length === prints.length || enough?.(page)) return found
        }
      },
    },
  }
  return fake
}

/** A trade as Kalshi writes it. */
export const tradeRow = (print: Print): Row => ({
  trade_id: print.id,
  ticker: print.ticker,
  created_time: new Date(print.ts).toISOString(),
  yes_price_dollars: (print.price / 10_000).toFixed(4),
  count_fp: (print.qty / 100).toFixed(2),
  taker_outcome_side: print.taker,
  is_block_trade: print.block,
})
