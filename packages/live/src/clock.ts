/** Time and timers in one place, so that a test can run a whole hour in a moment. */
export interface Clock {
  now(): number
  /** Both start a timer and return the function that cancels it. */
  every(ms: number, run: () => void): () => void
  after(ms: number, run: () => void): () => void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  every(ms, run) {
    const timer = setInterval(run, ms)
    return () => clearInterval(timer)
  },
  after(ms, run) {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}
