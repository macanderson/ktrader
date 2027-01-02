/**
 * Kalshi's REST API. It holds no key itself and loads in a browser, but Kalshi
 * refuses requests that come from a web page, so it is only useful on a server.
 */
import { WRONG_SIZE } from "@ktrader/core"
import type { Book, MarketSpec, Print, Qty, Quote } from "@ktrader/core"

import { createBudget, wait } from "./budget"
import type { TokenBudget } from "./budget"
import type { ClockMeasure } from "./connection"
import { isPlayMoney, LIVE_HOSTS } from "./hosts"
import type { KalshiHosts } from "./hosts"
import {
  bookFrom,
  candleFrom,
  eventFeesFrom,
  printFrom,
  quoteFromMarket,
  seriesFrom,
  specFrom,
} from "./normalize"
import type { Candle, MarketContext, SeriesInfo } from "./normalize"
import { asRow, optional, readQty, readRows, readText, readTime } from "./wire"
import type { Row } from "./wire"

/** Kalshi refused a request, or never answered it. */
export class KalshiError extends Error {
  override readonly name = "KalshiError"
  constructor(
    message: string,
    /** The HTTP status. Null when no answer arrived. */
    readonly status: number | null,
    /** Kalshi's own name for the problem, such as "not_found". */
    readonly code: string | null
  ) {
    super(message)
  }
}

export interface RestOptions {
  hosts?: Pick<KalshiHosts, "read" | "write">
  /** Without exactly `true` here, only reading works on the exchange that takes real money. */
  allowLive?: boolean
  /** Adds the signature headers. Without it only public data can be read. */
  sign?: (method: string, path: string, now: number) => Record<string, string>
  /** Share one between clients that run behind the same address or key. */
  budget?: TokenBudget
  /** Orders have a budget of their own. */
  writeBudget?: TokenBudget
  fetch?: typeof globalThis.fetch
  now?: () => number
  /** Tells `witness` what the date of each answer says about Kalshi's clock. For a `now` that goes by Kalshi's time. */
  measure?: Pick<ClockMeasure, "base" | "witness">
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** 0 to 1. Spreads retries out, so that many clients do not come back in step. */
  random?: () => number
  timeoutMs?: number
  /** How often a read is attempted in total, 4 times unless told otherwise. */
  tries?: number
  /** So many answers of "too many requests" do not count as tries. They pass in seconds, and an outage does not. */
  patience?: number
  /** Ends every read that has no signal of its own. Orders go on. */
  signal?: AbortSignal
}

type Query = Record<
  string,
  string | number | boolean | readonly string[] | null | undefined
>

export interface Call {
  method: "GET" | "POST" | "PUT" | "DELETE"
  /** As Kalshi writes it, "/markets/{ticker}". This is also what its cost is filed under. */
  path: string
  params?: Record<string, string>
  query?: Query
  body?: unknown
  signal?: AbortSignal
  timeoutMs?: number
  /** Goes out at once instead of waiting for the budget. For stopping, never for reading. */
  urgent?: boolean
  /**
   * Goes out only when nobody waits for the budget and so many tokens stay in it. Otherwise
   * it is not sent, and the answer is `NOT_ASKED`. For notes that no order depends on.
   */
  spare?: number
}

/** What came back. Nothing is thrown for a refusal: the caller knows what it means. */
export interface Answer {
  /** Null when no answer arrived. The request may still have been carried out. */
  status: number | null
  /** The parsed JSON. Null when there was none or it was damaged. */
  body: unknown
  code: string | null
  message: string
  /** How long Kalshi asked us to stay away. */
  retryAfterMs: number | null
  /** The time in the signature. Kalshi does not accept the request later than 30 seconds after it. */
  signedTs: number
}

/** The answer to a `Call.spare` that stayed here, because the rate limit is near. */
export const NOT_ASKED: Answer = {
  status: null,
  body: null,
  code: "not_asked",
  message: "Not asked: the rate limit is near.",
  retryAfterMs: null,
  signedTs: 0,
}

/**
 * Tokens per request. Kalshi publishes some at `GET /account/endpoint_costs`,
 * the rest was read off its answers. Each answer that states its cost corrects this.
 */
const COSTS: Record<string, number> = {
  "GET /markets": 100,
  "GET /historical/markets": 100,
  "GET /markets/trades": 50,
  "GET /markets/candlesticks": 50,
  "GET /historical/markets/{ticker}/candlesticks": 50,
  "GET /portfolio/orders/{order_id}": 2,
  "DELETE /portfolio/events/orders/{order_id}": 2,
}
const DEFAULT_COST = 10

const MINUTE = 60_000
const SERIES_MAX_AGE = 10 * MINUTE
/** The most that is added to a wait before the next try, so that a patient reader still uses all of them. */
const LONGEST_SPREAD_MS = 15_000

export interface MarketRow {
  spec: MarketSpec
  quote: Quote
  /** Contracts traded so far. */
  volume: Qty
  openInterest: Qty
  /** When Kalshi settled it. Left out before that, and when Kalshi does not say. */
  settledTs?: number
}

export interface EventInfo {
  ticker: string
  seriesTicker: string
  title: string
  markets: MarketRow[]
}

export interface MarketFilter {
  /** One of these three. At most 100 tickers at a time. */
  seriesTicker?: string
  eventTicker?: string
  tickers?: readonly string[]
  status?: "unopened" | "open" | "paused" | "closed" | "settled"
  /** Close times, epoch ms, both ends included. */
  closesFrom?: number
  closesTo?: number
  /** Stop after this many markets. */
  max?: number
  /** Read Kalshi's archive, which holds everything settled before `cutoff()`. */
  archive?: boolean
}

export interface Period {
  /** Epoch ms, both ends included. */
  fromTs: number
  toTs: number
  archive?: boolean
}

export class KalshiRest {
  private readonly hosts: Pick<KalshiHosts, "read" | "write">
  private readonly budget: TokenBudget
  private readonly writeBudget: TokenBudget
  private readonly fetch: typeof globalThis.fetch
  private readonly now: () => number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly costs = new Map(Object.entries(COSTS))
  private readonly seriesSeen = new Map<
    string,
    { ts: number; info: SeriesInfo }
  >()

  constructor(private readonly options: RestOptions = {}) {
    this.hosts = options.hosts ?? LIVE_HOSTS
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? wait
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init))
    const clock = { now: this.now, sleep: this.sleep }
    // Half of what Kalshi allows one address, so two processes can share it.
    this.budget =
      options.budget ??
      createBudget({ capacity: 300, perSecond: 100, ...clock })
    // What the lowest account tier allows for orders.
    this.writeBudget =
      options.writeBudget ??
      createBudget({ capacity: 100, perSecond: 100, ...clock })
  }

  /** Sends one request once. Only throws when `signal` is aborted, or when the request could spend real money and may not. */
  async send(call: Call): Promise<Answer> {
    const { method, signal } = call
    const reading = method === "GET"
    const url = address(reading ? this.hosts.read : this.hosts.write, call)
    // The address it really goes to decides, not what somebody meant to set up.
    if (!reading && this.options.allowLive !== true && !isPlayMoney(url))
      throw new Error("Trading with real money is not allowed here.")
    const budget = reading ? this.budget : this.writeBudget
    const endpoint = `${method} ${call.path}`
    const cost = this.costs.get(endpoint) ?? DEFAULT_COST
    if (call.spare !== undefined) {
      if (!budget.tryTake(cost, call.spare)) return NOT_ASKED
    } else if (!call.urgent) await budget.take(cost, signal)

    const signedTs = Math.trunc(this.now())
    const headers = {
      accept: "application/json",
      ...(call.body !== undefined && { "content-type": "application/json" }),
      ...this.options.sign?.(method, url.pathname, signedTs),
    }
    const limit = AbortSignal.timeout(
      call.timeoutMs ?? this.options.timeoutMs ?? 8_000
    )
    const { measure } = this.options
    const askedTs = measure?.base() ?? 0
    try {
      const response = await this.fetch(url, {
        method,
        headers,
        body: call.body === undefined ? undefined : JSON.stringify(call.body),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
        cache: "no-store",
        // Following one would send an order a second time, or our signature to someone else.
        redirect: "error",
      })
      if (measure) compareClocks(measure, askedTs, response)
      this.learn(endpoint, budget, response)
      return { ...(await readAnswer(response)), signedTs }
    } catch {
      signal?.throwIfAborted()
      return {
        status: null,
        body: null,
        code: null,
        message: limit.aborted
          ? "Kalshi did not answer in time."
          : "The connection to Kalshi failed.",
        retryAfterMs: null,
        signedTs,
      }
    }
  }

  /** Not every answer says what it cost: Kalshi serves some from a cache. */
  private learn(
    endpoint: string,
    budget: TokenBudget,
    response: Response
  ): void {
    const cost = headerNumber(response, "x-ratelimit-cost")
    const remaining = headerNumber(response, "x-ratelimit-remaining")
    if (cost !== null) this.costs.set(endpoint, cost)
    if (response.status === 429) budget.correct(0)
    else if (remaining !== null) budget.correct(remaining)
  }

  /** A GET that is tried again after a hiccup. Throws a `KalshiError` when Kalshi says no. */
  async read(
    path: string,
    call: Pick<Call, "params" | "query" | "signal"> = {}
  ): Promise<Row> {
    const { tries = 4, patience = 0, random = Math.random } = this.options
    const signal = call.signal ?? this.options.signal
    let refusals = 0
    for (let attempt = 1; ; attempt++) {
      const answer = await this.send({ method: "GET", path, ...call, signal })
      const { status, body } = answer
      if (isOk(answer) && body !== null) return asRow(body, path)
      if (status === 429) refusals++
      const counted = attempt - Math.min(refusals, patience)
      const least = answer.retryAfterMs ?? (status === 429 ? 1_000 : 0)
      // Being sent away for longer than a minute is as good as a no.
      const mayHelp = least <= MINUTE && (isOk(answer) || worthRetrying(answer))
      if (counted >= tries || !mayHelp)
        throw new KalshiError(answer.message, status, answer.code)
      const spread = Math.min(LONGEST_SPREAD_MS, 500 * 2 ** (attempt - 1))
      await this.sleep(least + random() * spread, signal)
    }
  }

  /** Reads a list page after page until there are no more, `max` rows are in, or `enough` says stop. */
  async list(
    path: string,
    field: string,
    {
      query,
      signal,
      max = Infinity,
      enough = () => false,
    }: Pick<Call, "query" | "signal"> & {
      max?: number
      enough?: (page: Row[]) => boolean
    }
  ): Promise<Row[]> {
    const found: Row[] = []
    const cursors = new Set<string>()
    for (let cursor: string | null = null; ;) {
      const body: Row = await this.read(path, {
        query: { ...query, cursor },
        signal,
      })
      const page = readRows(body, field)
      found.push(...page)
      // Only a missing marker means the end. An empty page can have more behind it.
      cursor = optional(readText, body, "cursor")
      // One that Kalshi cannot read starts again at the first page, for ever.
      if (cursor === null || cursors.has(cursor)) break
      if (found.length >= max || enough(page)) break
      cursors.add(cursor)
    }
    return found.slice(0, max)
  }

  /** Remembered for ten minutes. */
  async series(ticker: string, signal?: AbortSignal): Promise<SeriesInfo> {
    const seen = this.seriesSeen.get(ticker)
    if (seen && this.now() - seen.ts < SERIES_MAX_AGE) return seen.info
    const body = await this.read("/series/{series_ticker}", {
      params: { series_ticker: ticker },
      signal,
    })
    const info = seriesFrom(body.series)
    this.seriesSeen.set(ticker, { ts: this.now(), info })
    return info
  }

  /** One event with all its markets, and the only read that knows fees set for a single event. Up to 5 seconds old. */
  async event(ticker: string, signal?: AbortSignal): Promise<EventInfo> {
    const body = await this.read("/events/{event_ticker}", {
      params: { event_ticker: ticker },
      query: { with_nested_markets: true },
      signal,
    })
    const event = asRow(body.event, "event")
    const seriesTicker = readText(event, "series_ticker")
    const title = readText(event, "title")
    const fees =
      eventFeesFrom(event) ?? (await this.series(seriesTicker, signal)).fees
    const context = { fees, seriesTicker, eventTitle: title }
    const ts = this.now()
    return {
      ticker,
      seriesTicker,
      title,
      markets: readRows(event, "markets").map((row) =>
        marketRow(row, context, ts)
      ),
    }
  }

  /**
   * Lists markets. Costs ten times as much as `event` and can be 15 seconds old,
   * so it is for looking things up, not for following prices. Fees are those of
   * the series.
   */
  async markets(
    filter: MarketFilter,
    signal?: AbortSignal
  ): Promise<MarketRow[]> {
    const { closesFrom = -Infinity, closesTo = Infinity, archive } = filter
    const closeTs = (row: Row): number => readTime(row, "close_time")
    const rows = await this.list(
      archive ? "/historical/markets" : "/markets",
      "markets",
      {
        query: {
          limit: Math.min(1_000, filter.max ?? 1_000),
          series_ticker: filter.seriesTicker,
          event_ticker: filter.eventTicker,
          tickers: filter.tickers?.join(","),
          // The archive only knows the three filters above.
          ...(!archive && {
            status: filter.status,
            min_close_ts: seconds(filter.closesFrom, Math.floor),
            max_close_ts: seconds(filter.closesTo, Math.ceil),
          }),
        },
        signal,
        max: filter.max,
        // It lists the newest first, so a page of nothing but older ones is the end.
        enough: (page) =>
          page.length > 0 && page.every((row) => closeTs(row) < closesFrom),
      }
    )
    const ts = this.now()
    // A market can turn up on two pages when its close time changes in between.
    const found = new Map<string, MarketRow>()
    for (const row of rows) {
      if (closeTs(row) < closesFrom || closeTs(row) > closesTo) continue
      const seriesTicker =
        filter.seriesTicker ?? readText(row, "event_ticker").replace(/-.*$/, "")
      const { fees } = await this.series(seriesTicker, signal)
      const market = marketRow(row, { fees, seriesTicker }, ts)
      found.set(market.spec.ticker, market)
    }
    return [...found.values()]
  }

  /** Whole order books, never cached. A ticker that does not exist comes back empty. */
  async books(
    tickers: readonly string[],
    signal?: AbortSignal
  ): Promise<Book[]> {
    const books: Book[] = []
    for (const group of chunks(tickers, 100)) {
      const body = await this.read("/markets/orderbooks", {
        query: { tickers: group },
        signal,
      })
      const ts = this.now()
      for (const row of readRows(body, "orderbooks"))
        books.push(bookFrom(row.orderbook_fp, readText(row, "ticker"), ts))
    }
    return books
  }

  /**
   * The trades of one market, oldest first. With `max`, only the latest ones.
   * `onPage` gets every page that has more behind it as it arrives, newest first,
   * for a caller that wants to keep them when it has to stop halfway.
   */
  async trades(
    ticker: string,
    period: Partial<Period> & {
      max?: number
      onPage?: (prints: Print[]) => void
    },
    signal?: AbortSignal
  ): Promise<Print[]> {
    const { fromTs = -Infinity, toTs = Infinity, max, archive, onPage } = period
    const isInside = ({ ts }: Print): boolean => ts >= fromTs && ts <= toTs
    const rows = await this.list(
      archive ? "/historical/trades" : "/markets/trades",
      "trades",
      {
        query: {
          ticker,
          limit: Math.min(1_000, max ?? 1_000),
          min_ts: seconds(period.fromTs, Math.floor),
          max_ts: seconds(period.toTs, Math.ceil),
        },
        signal,
        max,
        enough(page) {
          onPage?.(page.map(printFrom).filter(isInside))
          return false
        },
      }
    )
    // Kalshi lists the newest first, and pages can overlap while trading goes on.
    const prints = new Map(
      rows.map(printFrom).map((print) => [print.id, print])
    )
    return [...prints.values()]
      .filter(isInside)
      .reverse()
      .sort((a, b) => a.ts - b.ts)
  }

  /** Candles by market, oldest first. Quiet minutes can be missing. */
  async candles(
    tickers: readonly string[],
    { fromTs, toTs, minutes, archive }: Period & { minutes: 1 | 60 | 1440 },
    signal?: AbortSignal
  ): Promise<Map<string, Candle[]>> {
    const found = new Map(
      tickers.map((ticker) => [ticker, new Map<number, Candle>()])
    )
    const keep = (ticker: string, rows: Row[]): void => {
      for (const candle of rows.map(candleFrom))
        found.get(ticker)?.set(candle.endTs, candle)
    }
    // Kalshi answers at most 5,000 periods for one market and 10,000 for several together.
    const span = 5_000 * minutes * MINUTE
    for (let start = fromTs; start <= toTs; start += span) {
      const end = Math.min(toTs, start + span)
      const query = {
        start_ts: seconds(start, Math.floor),
        end_ts: seconds(end, Math.floor),
        period_interval: minutes,
      }
      if (archive) {
        for (const ticker of tickers) {
          const path = "/historical/markets/{ticker}/candlesticks"
          const body = await this.read(path, {
            params: { ticker },
            query,
            signal,
          })
          keep(ticker, readRows(body, "candlesticks"))
        }
        continue
      }
      const periods = Math.ceil((end - start) / (minutes * MINUTE)) + 1
      const together = Math.min(100, Math.floor(10_000 / periods))
      for (const group of chunks(tickers, Math.max(1, together))) {
        const body = await this.read("/markets/candlesticks", {
          query: { ...query, market_tickers: group.join(",") },
          signal,
        })
        for (const market of readRows(body, "markets"))
          keep(
            readText(market, "market_ticker"),
            readRows(market, "candlesticks")
          )
      }
    }
    return new Map(
      [...found].map(([ticker, candles]) => [
        ticker,
        [...candles.values()].sort((a, b) => a.endTs - b.endTs),
      ])
    )
  }

  /** Markets that settled and trades that happened before these moments are only in the archive. */
  async cutoff(
    signal?: AbortSignal
  ): Promise<{ marketsTs: number; tradesTs: number }> {
    const body = await this.read("/historical/cutoff", { signal })
    return {
      marketsTs: readTime(body, "market_settled_ts"),
      tradesTs: readTime(body, "trades_created_ts"),
    }
  }
}

function marketRow(row: Row, context: MarketContext, ts: number): MarketRow {
  // The bot reads its markets through here as well, so a time that makes no sense is left out and refuses nothing.
  const settledTs =
    typeof row.settlement_ts === "string" ? Date.parse(row.settlement_ts) : NaN
  return {
    spec: specFrom(row, context),
    quote: quoteFromMarket(row, ts),
    volume: optional(readQty, row, "volume_fp") ?? 0,
    openInterest: optional(readQty, row, "open_interest_fp") ?? 0,
    ...(Number.isFinite(settledTs) && { settledTs }),
  }
}

export const isOk = ({ status }: Pick<Answer, "status">): boolean =>
  status !== null && status >= 200 && status < 300

/** No answer, too busy, or a fault on Kalshi's side. Anything else will not get better by asking again. */
export const worthRetrying = ({ status }: Pick<Answer, "status">): boolean =>
  status === null || status === 408 || status === 429 || status >= 500

function address(base: string, { path, params = {}, query = {} }: Call): URL {
  const url = new URL(
    base +
      path.replace(/\{(\w+)\}/g, (_, name: string) =>
        encodeURIComponent(params[name] ?? "")
      )
  )
  for (const [name, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue
    for (const item of typeof value === "object" ? value : [value])
      url.searchParams.append(name, String(item))
  }
  return url
}

/**
 * What a refusal means for whoever reads it, for documented codes whose own words do not say it.
 * They are at https://docs.kalshi.com/getting_started/order_errors. The bot knows a refusal for its
 * size by these words (`isWrongSize`).
 */
const MEANINGS = new Map<string | null, string>([
  ["invalid_order_size", WRONG_SIZE],
])

async function readAnswer(
  response: Response
): Promise<Omit<Answer, "signedTs">> {
  const text = await response.text()
  let body: unknown = null
  try {
    body = JSON.parse(text) as unknown
  } catch {
    // An empty or damaged body stays null. The status still says something.
  }
  // Kalshi has three ways to phrase an error.
  const top = isObject(body) ? body : {}
  const error = isObject(top.error) ? top.error : top
  const code = typeof error.code === "string" ? error.code : null
  const words = [error.message, error.details, top.msg].filter(
    (part) => typeof part === "string" && part !== ""
  )
  const after = headerNumber(response, "retry-after")
  const answered =
    `Kalshi answered ${response.status}: ${words.join(", ") || (code ?? "no reason given")}`.slice(
      0,
      300
    )
  const meaning = MEANINGS.get(code)
  return {
    status: response.status,
    body,
    code,
    message: meaning === undefined ? answered : `${meaning} ${answered}`,
    retryAfterMs: after === null ? null : after * 1_000,
  }
}

const isObject = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Kalshi wrote the date after the question left and before the answer was here. */
function compareClocks(
  { base, witness }: Pick<ClockMeasure, "base" | "witness">,
  askedTs: number,
  response: Response
): void {
  const ts = Date.parse(response.headers.get("date") ?? "")
  // One that lay in a cache has the date at which it was made.
  if (Number.isNaN(ts) || (headerNumber(response, "age") ?? 0) > 0) return
  // The date has no milliseconds: it was up to a second later than that.
  witness?.(ts - base(), ts + 1_000 - askedTs)
}

function headerNumber(response: Response, name: string): number | null {
  const text = response.headers.get(name)
  const value = Number(text)
  return text !== null && text !== "" && Number.isFinite(value) ? value : null
}

const seconds = (
  ts: number | undefined,
  round: (value: number) => number
): number | undefined =>
  ts === undefined || !Number.isFinite(ts) ? undefined : round(ts / 1_000)

function chunks<T>(items: readonly T[], size: number): T[][] {
  const groups: T[][] = []
  for (let i = 0; i < items.length; i += size)
    groups.push(items.slice(i, i + size))
  return groups
}
