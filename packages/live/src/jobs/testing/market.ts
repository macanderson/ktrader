/**
 * A whole market for the tests of the jobs: Kalshi made up from the clock, two
 * exchanges that agree with each other, and a quiet day behind them. Runs under
 * fake timers.
 */
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import type { VenueQuote } from "@ktrader/feeds/exchanges/exchange"
import type {
  watchExchanges,
  WatchOptions,
} from "@ktrader/feeds/exchanges/watch"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import { vi } from "vitest"

import type { MinuteHistory } from "../../history"
import { createHub } from "../../hub"
import type { Hub } from "../../hub"
import { fakeKalshi } from "../../testing/fake-kalshi"
import type { FakeKalshi } from "../../testing/fake-kalshi"
import type { ResultsRest } from "../results"

const SECOND = 1_000
const MINUTE = 60 * SECOND

export interface FakeMarket {
  kalshi: FakeKalshi
  /** A hub of its own for every call, without a key and with both exchanges. */
  openHub: (watch?: typeof watchExchanges) => Hub
  watchExchanges: typeof watchExchanges
  /** Hubs that were started and not stopped. */
  hubsRunning(): number
  hubsStarted(): number
  rest: ResultsRest
  /** Two days in which Bitcoin went up and down by $30 every minute. */
  history: (now: number) => Promise<MinuteHistory>
}

export interface FakeMarketOptions {
  price?: number
  /** The series that the hubs are about. Bitcoin's 15-minute contracts unless told otherwise. */
  of?: UpDownSeries
}

/** The coin stands still at `price`, a little above the strike of every 15-minute window. Bitcoin unless another series is named. */
export function fakeMarket({
  price = 50_010,
  of = BITCOIN_15M,
}: FakeMarketOptions = {}): FakeMarket {
  const kalshi = fakeKalshi({ price })
  let [running, started] = [0, 0]

  const quoteEverySecond = (watch: WatchOptions) => {
    const quote = (venue: string, middle: number): VenueQuote => ({
      venue,
      ts: Date.now(),
      seenTs: Date.now(),
      bid: middle * 0.99998,
      ask: middle * 1.00002,
      last: null,
    })
    // As close to each other as they are on a quiet day, whatever the coin costs.
    const apart = price * 0.0001
    const send = (): void => {
      watch.onQuote(quote("kraken", price - apart))
      watch.onQuote(quote("bitstamp", price + apart))
    }
    send()
    const timer = setInterval(send, SECOND)
    return { health: () => [], stop: () => clearInterval(timer) }
  }

  const isWindow = (ticker: string): boolean =>
    ticker.startsWith(`${of.series}-`)

  return {
    kalshi,
    hubsRunning: () => running,
    hubsStarted: () => started,
    watchExchanges: quoteEverySecond,
    openHub(watch = quoteEverySecond) {
      const hub = createHub({
        rest: kalshi.rest,
        of,
        openFeed: null,
        watchExchanges: watch,
      })
      return {
        ...hub,
        start() {
          running += 1
          started += 1
          hub.start()
        },
        stop() {
          running -= 1
          hub.stop()
        },
      }
    },
    rest: {
      async event(ticker, signal) {
        const event = await kalshi.rest.event(ticker, signal)
        return {
          ...event,
          // The made-up Kalshi has trades in its windows only.
          markets: event.markets.map((row) => ({
            ...row,
            volume: isWindow(row.spec.ticker)
              ? 100 *
                kalshi.tradesBetween(row.spec.ticker, 0, row.spec.closeTs)
                  .length
              : 0,
          })),
        }
      },
      trades(ticker, { fromTs = 0, toTs = Infinity }) {
        if (kalshi.failure) return Promise.reject(kalshi.failure)
        return Promise.resolve(kalshi.tradesBetween(ticker, fromTs, toTs + 1))
      },
    },
    history(now) {
      const minutes = 2_880
      const last = Math.floor(now / MINUTE) * MINUTE
      const closes: MinuteClose[] = Array.from({ length: minutes }, (_, i) => ({
        ts: last - (minutes - 1 - i) * MINUTE,
        close: (minutes - 1 - i) % 2 === 0 ? price : price + 30,
      }))
      return Promise.resolve({ closes, statuses: [] })
    },
  }
}

/** A store in memory that says it is the Blob store, for jobs that do nothing without one. */
export const blobLike = (): DocumentStore => ({
  ...memoryStore(),
  kind: "blob",
})

/**
 * Lets the made-up clock run, a second at a time, until the job has answered.
 * A job that takes longer than `seconds` has not stopped by itself.
 */
export async function finish<T>(job: Promise<T>, seconds = 400): Promise<T> {
  const got: { answer?: { value: T }; failure?: { error: unknown } } = {}
  job.then(
    (value) => (got.answer = { value }),
    (error: unknown) => (got.failure = { error })
  )
  for (
    let passed = 0;
    !got.answer && !got.failure && passed < seconds;
    passed++
  )
    await vi.advanceTimersByTimeAsync(SECOND)
  if (got.failure) throw got.failure.error
  if (!got.answer) throw new Error("The job did not stop by itself.")
  return got.answer.value
}
