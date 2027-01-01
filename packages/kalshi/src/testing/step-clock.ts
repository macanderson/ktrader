/**
 * A clock for tests that stands still until it is told to run. Its timers fire
 * in order as it passes them, so an hour of waiting takes no time and every run
 * is the same.
 */
import type { Timers } from "../connection"

interface Due {
  at: number
  /** The older of two that are due at the same moment goes first. */
  order: number
  run: () => void
  isOff: boolean
}

export class StepClock {
  readonly timers: Timers = {
    after: (ms, run) => this.at(this.ts + ms, run),
    every: (ms, run) => {
      let stop = (): void => undefined
      const again = (): void => {
        stop = this.at(this.ts + ms, again)
        run()
      }
      stop = this.at(this.ts + ms, again)
      return () => {
        stop()
      }
    },
  }
  private ts: number
  private order = 0
  /** A heap: the next one due is in front. */
  private readonly waiting: Due[] = []

  constructor(start: number) {
    this.ts = start
  }

  readonly now = (): number => this.ts

  /** Runs `run` when the clock reaches `ts`, or next if that is past. Returns how to call it off. */
  at(ts: number, run: () => void): () => void {
    const due: Due = {
      // Whole milliseconds, like a real clock.
      at: Math.max(Math.ceil(ts), this.ts),
      order: this.order++,
      run,
      isOff: false,
    }
    const { waiting } = this
    let i = waiting.push(due) - 1
    while (i > 0) {
      const above = (i - 1) >> 1
      const parent = waiting[above]
      if (!parent || !isBefore(due, parent)) break
      waiting[i] = parent
      i = above
    }
    waiting[i] = due
    return () => {
      due.isOff = true
    }
  }

  /** Moves ahead to `until` and runs what falls due on the way. `afterEach` runs after every one of them. */
  runUntil(until: number, afterEach?: () => void): void {
    for (;;) {
      const next = this.waiting[0]
      if (!next || next.at > until) break
      this.take()
      if (next.isOff) continue
      // Later than it was due after a `stall`.
      this.ts = Math.max(this.ts, next.at)
      next.run()
      afterEach?.()
    }
    this.ts = Math.max(this.ts, until)
  }

  /** Time passes and nothing runs, as on a thread that stands still. What fell due meanwhile runs next. */
  stall(ms: number): void {
    this.ts += ms
  }

  private take(): void {
    const { waiting } = this
    const last = waiting.pop()
    if (!last || waiting.length === 0) return
    let i = 0
    for (;;) {
      const left = 2 * i + 1
      const [a, b] = [waiting[left], waiting[left + 1]]
      if (!a) break
      const child = b && isBefore(b, a) ? left + 1 : left
      const smaller = b && isBefore(b, a) ? b : a
      if (!isBefore(smaller, last)) break
      waiting[i] = smaller
      i = child
    }
    waiting[i] = last
  }
}

const isBefore = (a: Due, b: Due): boolean =>
  a.at < b.at || (a.at === b.at && a.order < b.order)
