/**
 * Keeps us inside Kalshi's rate limit without ever running into it. Every
 * request costs tokens, and the bucket they come from refills at a steady pace.
 * Safe in the browser.
 */

export interface TokenBudget {
  /** Waits for `cost` tokens and takes them. Callers are served in the order they asked. */
  take(cost: number, signal?: AbortSignal): Promise<void>
  /** Kalshi knows better: it told us how many tokens are really left. */
  correct(remaining: number): void
}

export interface BudgetOptions {
  /** The most that can be saved up. */
  capacity: number
  perSecond: number
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/** Resolves after `ms`. Rejects at once when the signal is aborted. */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal?.reason as Error)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop)
      resolve()
    }, ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener("abort", stop, { once: true })
  })
}

/** The same as `work`, but rejects at once when the signal is aborted. */
function untilAborted(work: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason as Error)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    const leave = (): void => signal.removeEventListener("abort", stop)
    work.then(
      () => {
        leave()
        resolve()
      },
      (error: unknown) => {
        leave()
        reject(error as Error)
      }
    )
  })
}

export function createBudget({
  capacity,
  perSecond,
  now = Date.now,
  sleep = wait,
}: BudgetOptions): TokenBudget {
  let tokens = capacity
  let countedTs = now()
  let line: Promise<unknown> = Promise.resolve()

  const refill = (): void => {
    const ts = now()
    const earned = (Math.max(0, ts - countedTs) / 1_000) * perSecond
    tokens = Math.min(capacity, tokens + earned)
    countedTs = ts
  }

  const serve = async (cost: number, signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted()
    refill()
    while (tokens < cost) {
      await sleep(Math.ceil(((cost - tokens) / perSecond) * 1_000), signal)
      refill()
    }
    tokens -= cost
  }

  return {
    take(cost, signal) {
      // More than the bucket holds would wait for ever.
      const turn = line.then(() => serve(Math.min(cost, capacity), signal))
      // Someone giving up must not hold up those behind.
      line = turn.catch(() => undefined)
      return signal ? untilAborted(turn, signal) : turn
    },
    correct(remaining) {
      refill()
      tokens = Math.min(tokens, remaining)
    },
  }
}
