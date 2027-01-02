/**
 * Keeps us inside Kalshi's rate limit without ever running into it. Every
 * request costs tokens, and the bucket they come from refills at a steady pace.
 * Safe in the browser.
 */

export interface TokenBudget {
  /** Waits for `cost` tokens and takes them. Callers are served in the order they asked. */
  take(cost: number, signal?: AbortSignal): Promise<void>
  /**
   * Takes `cost` tokens only when nobody waits and at least `keep` stay for the others.
   * False when not, and then nothing was taken. For reads that nothing depends on.
   */
  tryTake(cost: number, keep: number): boolean
  /** Kalshi knows better: it told us how many tokens are really left. */
  correct(remaining: number): void
}

export interface Pace {
  /** The most that can be saved up. */
  capacity: number
  perSecond: number
}

export interface BudgetOptions extends Pace {
  /**
   * Holds what was saved up back from going out all at once: `capacity` is the most
   * at one moment, and `perSecond` how fast the rest follows. For savings that are
   * larger than what Kalshi takes from one address at a time.
   */
  burst?: Pace
  /** Asked each time in place of `perSecond`, for a pace that changes while it is used. */
  perSecondNow?: () => number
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
async function untilAborted(
  work: Promise<void>,
  signal: AbortSignal
): Promise<void> {
  let stop = (): void => undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = () => {
      reject(signal.reason as Error)
    }
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
  })
  try {
    await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener("abort", stop)
  }
}

export function createBudget({
  capacity,
  perSecond,
  burst,
  perSecondNow,
  now = Date.now,
  sleep = wait,
}: BudgetOptions): TokenBudget {
  // A request takes its tokens out of every one of these.
  const buckets = [{ capacity, perSecond }, ...(burst ? [burst] : [])].map(
    (pace) => ({ ...pace, tokens: pace.capacity })
  )
  let countedTs = now()
  let line: Promise<unknown> = Promise.resolve()
  /** Callers of `take` that are not served yet. */
  let inLine = 0

  const refill = (): void => {
    const [own] = buckets
    if (own && perSecondNow) own.perSecond = perSecondNow()
    const ts = now()
    const seconds = Math.max(0, ts - countedTs) / 1_000
    for (const bucket of buckets)
      bucket.tokens = Math.min(
        bucket.capacity,
        bucket.tokens + seconds * bucket.perSecond
      )
    countedTs = ts
  }

  /** How long until every bucket holds `cost`, or is full: to wait for more would last for ever. Zero when they all do. */
  const msUntil = (cost: number): number =>
    Math.max(
      ...buckets.map((bucket) => {
        const missing = Math.min(cost, bucket.capacity) - bucket.tokens
        return missing <= 0
          ? 0
          : Math.ceil((missing / bucket.perSecond) * 1_000)
      })
    )

  const serve = async (cost: number, signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted()
    refill()
    for (let ms = msUntil(cost); ms > 0; ms = msUntil(cost)) {
      await sleep(ms, signal)
      refill()
    }
    // All of it, also what a bucket never holds. That falls below zero, and the next request waits for it.
    for (const bucket of buckets) bucket.tokens -= cost
  }

  return {
    take(cost, signal) {
      inLine++
      const turn = line
        .then(() => serve(cost, signal))
        .finally(() => {
          inLine--
        })
      // Someone giving up must not hold up those behind.
      line = turn.catch(() => undefined)
      return signal ? untilAborted(turn, signal) : turn
    },
    tryTake(cost, keep) {
      if (inLine > 0) return false
      refill()
      if (buckets.some(({ tokens }) => tokens - cost < keep)) return false
      for (const bucket of buckets) bucket.tokens -= cost
      return true
    },
    correct(remaining) {
      refill()
      for (const bucket of buckets)
        bucket.tokens = Math.min(bucket.tokens, remaining)
    },
  }
}
