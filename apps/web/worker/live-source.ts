/**
 * The real market: Kalshi's prices and the official index from our own server.
 * An estimate straight from the exchanges goes along with it, and the engine fills in
 * with that while the index is missing.
 */
import type { FeedHealth, LiveEvent } from "@ktrader/core"
import type { SocketConstructor } from "@ktrader/feeds/exchanges/socket"
import { exchangesFor, watchExchanges } from "@ktrader/feeds/exchanges/watch"
import type { ExchangeWatch } from "@ktrader/feeds/exchanges/watch"
import { createIndexEstimator } from "@ktrader/feeds/index-estimate"
import type { IndexReading } from "@ktrader/feeds/index-estimate"
import { BITCOIN, BITCOIN_15M } from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import { createClock } from "./clock"
import type { Intake, Source } from "./source"
import { createStartLoader, SIGNED_OUT_STATUS } from "./start-data"
import type { Fetch } from "./start-data"
import { createStream } from "./stream"
import type { EventSourceConstructor } from "./stream"

const ASK_TIMEOUT_MS = 10_000
/** This device's clock does not go back by more than this unless it was set. */
const SET_BACK_MS = 1_000

export interface LiveOptions {
  /** Address of our server. */
  origin: string
  /** The series that the engine is about. Bitcoin's 15-minute contracts unless given. */
  of?: UpDownSeries
  /** Called when the server says that the owner's session has ended. Nothing more will come until they sign in. */
  onSignedOut?(): void
  /** The browser's own unless given. */
  EventSource?: EventSourceConstructor
  WebSocket?: SocketConstructor
  fetch?: Fetch
}

export function createLiveSource(
  engine: Intake,
  {
    origin,
    of = BITCOIN_15M,
    onSignedOut,
    EventSource,
    WebSocket,
    fetch = (input, init) => globalThis.fetch(input, init),
  }: LiveOptions
): Source {
  const clock = createClock()
  const { coin } = of
  const estimator = createIndexEstimator({ decimals: coin.indexDecimals })
  const stream = createStream({
    url: `${origin}/api/stream`,
    onEvent: receive,
    onBroken: () => void askWhy(),
    EventSource,
  })
  let start = loader()
  let exchanges: ExchangeWatch | null = null
  /** How the server's own sources are doing. */
  let server: FeedHealth[] = []
  let second = 0
  /** This device's clock when it was last looked at. */
  let looked = -Infinity

  function loader() {
    return createStartLoader({
      url: `${origin}/api/start`,
      onData: (inputs) => engine.update(inputs),
      onSignedOut,
      fetch,
    })
  }

  /**
   * A stream that breaks does not say why. The server does: when the owner's
   * session has ended, trying again is no use and the page has to know.
   */
  async function askWhy(): Promise<void> {
    try {
      const signal = AbortSignal.timeout(ASK_TIMEOUT_MS)
      const { status } = await fetch(`${origin}/api/session`, { signal })
      if (status === SIGNED_OUT_STATUS) onSignedOut?.()
    } catch {
      // No answer: the server is down or the network is. The stream keeps trying.
    }
  }

  function receive(event: LiveEvent): void {
    if (event.type === "hello") clock.set(event.now)
    if (event.type === "quotes")
      for (const { ts } of event.quotes) clock.heard(ts)
    if (event.type === "index") {
      clock.heard(event.tick.ts)
      // The exchanges are watched for one coin, and another one's index says nothing about it.
      if (
        event.tick.source === "official" &&
        (event.coin ?? BITCOIN.id) === coin.id
      )
        estimator.addOfficial(event.tick, Date.now())
    }
    if (event.type === "markets")
      // Only what the coin's own windows settled on says where its index was: another
      // coin's window closes at the same minute.
      for (const { seriesTicker, closeTs, settledAt } of event.markets)
        if (seriesTicker === of.series && settledAt !== null)
          estimator.addSettlement(closeTs, settledAt)
    if (event.type === "health") server = event.feeds
    else engine.push(event)
  }

  function addEstimate(reading: IndexReading): void {
    // Dated by a clock that nobody has checked yet, it could stand in the future and block what comes after it.
    if (clock.offset === null) return
    const venues = reading.used.length
    // Exchanges that contradict each other do not tell a price.
    if (reading.confidence === "poor" && venues > 1) return
    const ts = reading.ts + clock.offset
    const tick = { ts, value: reading.value, source: reading.source, venues }
    engine.push({ type: "index", tick, coin: coin.id })
  }

  /** A hello is the only thing that says how far the server is from the new time, and it comes with a new connection. */
  function noticeSetBack(): void {
    const now = Date.now()
    const isSetBack = now < looked - SET_BACK_MS
    looked = now
    if (!isSetBack) return
    estimator.clockSetBack()
    stream.close()
    stream.open()
  }

  return {
    open() {
      stream.open()
      exchanges ??= watchExchanges({
        onQuote: (quote) => estimator.addQuote(quote),
        exchanges: exchangesFor(coin.pair, coin.exchanges),
        WebSocket,
      })
      // Whatever was loaded before the break is old by now.
      start = loader()
    },
    close() {
      stream.close()
      exchanges?.stop()
      exchanges = null
    },
    advance(last) {
      noticeSetBack()
      start.check(last?.index?.sd15m === null)
      const now = clock.now()
      const thisSecond = Math.floor(now / 1_000)
      if (thisSecond === second) return now
      second = thisSecond

      // Always, so that the odds find one the moment the official index is too old for them.
      const estimate = estimator.estimate(Date.now())
      if (estimate) addEstimate(estimate)
      const reading = estimator.read(Date.now())
      const trouble = stream.trouble()
      const doubt = reading && doubtAbout(reading)
      const feeds = [
        ...(trouble ? [trouble] : server),
        ...start.trouble(),
        ...(exchanges?.health() ?? []),
        ...(doubt ? [doubt] : []),
      ]
      engine.push({ type: "health", feeds })
      return now
    },
  }
}

/** What there is to say against the coin's current price, whichever source it has. */
function doubtAbout({ note, confidence, ts }: IndexReading): FeedHealth | null {
  if (note === null) return null
  return {
    id: "price-check",
    label: "Price check",
    state: confidence === "poor" ? "down" : "delayed",
    lastTs: ts,
    delayMs: null,
    note,
  }
}
