/** The fake Kalshi, a REST client pointed at it and markets of any family, for tests. */
import type { MarketSpec } from "@ktrader/core"
import { wait } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"
import { NOON, testClock, windowSpec } from "@ktrader/kalshi/testing/markets"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import type { MockOptions } from "@ktrader/kalshi/testing/mock-exchange"
import type { Clock } from "@ktrader/live/clock"

export { NOON }

/** Short waits, so that a test does not sit through Kalshi's real ones. */
export const FAST = {
  tickMs: 10,
  spacingMs: 2,
  retryMs: 20,
  longestRetryMs: 100,
  answerMs: 1_000,
  silenceMs: 2_000,
}

export interface TestExchange {
  exchange: MockExchange
  clock: ReturnType<typeof testClock>
  rest: KalshiRest
}

export async function startExchange(
  start = NOON,
  options: MockOptions = {}
): Promise<TestExchange> {
  const clock = testClock(start)
  const exchange = await MockExchange.start({
    now: () => clock.now(),
    pingMs: 100,
    ...options,
  })
  const { credentials, hosts } = exchange
  const rest = new KalshiRest({
    hosts,
    sign: (method, path, now) => authHeaders(credentials, method, path, now),
    now: clock.now,
    // Retries come quickly, so that a test of a failure does not take seconds.
    sleep: (ms, signal) => wait(Math.min(ms, 20), signal),
  })
  return { exchange, clock, rest }
}

/** A 15-minute market of any family that opens at `openTs`. */
export function marketOf(
  family: string,
  openTs: number,
  change: Partial<MarketSpec> = {}
): MarketSpec {
  const bitcoin = windowSpec(openTs)
  return {
    ...bitcoin,
    ticker: bitcoin.ticker.replace("KXBTC15M", family),
    eventTicker: bitcoin.eventTicker.replace("KXBTC15M", family),
    seriesTicker: family,
    ...change,
  }
}

/** Real timers that read the test's clock, which a test can jump ahead. */
export function liveClock(clock: { now(): number }): Clock & { stop(): void } {
  const timers = new Set<NodeJS.Timeout>()
  return {
    now: () => clock.now(),
    every(ms, run) {
      const timer = setInterval(run, ms)
      timers.add(timer)
      return () => {
        clearInterval(timer)
        timers.delete(timer)
      }
    },
    after(ms, run) {
      const timer = setTimeout(() => {
        timers.delete(timer)
        run()
      }, ms)
      timers.add(timer)
      return () => {
        clearTimeout(timer)
        timers.delete(timer)
      }
    },
    stop() {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}
