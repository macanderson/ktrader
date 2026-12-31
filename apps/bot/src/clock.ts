/**
 * The bot's time: Kalshi's, as soon as a connection has measured it.
 *
 * A market closes and an order ends by Kalshi's clock, whatever this computer's shows.
 * So the whole process goes by `kalshiClock`: turns, ages, orders, the lease and every
 * date it saves. `Connection` in packages/kalshi measures how far the two are apart, and
 * goes on measuring. It does so on `measure.base`: on the corrected clock it would find
 * only what the last correction left over.
 *
 * The first connection of a process has no other to be compared with. When it differs from
 * the computer's clock by seconds, one of the two is wrong, and the date in Kalshi's answers
 * over REST says which: see `waitOf`.
 *
 * Once the gap is known, setting the computer's clock no longer moves the bot's time. It
 * runs on by the time that passes, because one look at a wrong time could end a run, start
 * another day of the daily stop or pause a rule for hours. Until then, and without a key,
 * there is only the computer's clock. A step of it is followed, and every part of the bot
 * gets along with one: see `clockSetBack` in `trader.ts`.
 */
import { uptime } from "node:os"

import type { ClockMeasure } from "@ktrader/kalshi/connection"
import { systemClock } from "@ktrader/live/clock"
import type { Clock } from "@ktrader/live/clock"

/** Somebody set the computer's clock, or it slept, when it moved by this much more or less than the time that passed. */
const STEP_MS = 250
/** `uptime` counts whole seconds on a Mac, so less than this is no sleep. */
const SLEPT_MS = 2_000
/** The bot's time stands still for a correction back of up to this long. A larger one is a step back. */
const STAND_MS = 2_000
/** Two connections that differ by more than this do not say the same. */
const APART_MS = 1_000
/** The same for one that says Kalshi's clock is further back. As long as every message gets later, each new line would move the bot's time back by a little more. */
const APART_BACK_MS = 250
/** How long nobody may have said what counts so far, before the clock follows somebody who says something else. */
const UNSAID_MS = 10_000
/** The same for somebody who says that Kalshi's clock is further back. Messages that wait at Kalshi for some seconds look just like that, for as long as they do. */
const UNSAID_BACK_MS = 600_000
/** A first measurement this near to the computer's clock is believed at once. The dates of the second witness are no more exact. */
const NEAR_MS = 5_000
/** How long a first measurement further off waits for a second witness. */
const ALONE_MS = 10_000
/** The computer's clock is worth a word when it differs from Kalshi's by this much. */
export const CLOCK_GAP_MS = 500

export interface TimeSources {
  wall: () => number
  /** Milliseconds since some moment on a clock that nobody can set. It stands still while the computer sleeps. */
  ran: () => number
  /** The same with the sleep. Rough, and it costs the reading of a file. */
  up: () => number
}

/** Milliseconds since some moment, whatever somebody sets the computer's clock to. The time that the computer slept counts. */
export function timePassed(
  { wall, ran, up }: TimeSources = {
    wall: Date.now,
    ran: () => performance.now(),
    up: () => uptime() * 1_000,
  }
): () => number {
  let apart = wall() - ran()
  let asleep = up() - ran()
  let slept = 0
  return () => {
    const leap = wall() - ran() - apart
    if (Math.abs(leap) > STEP_MS) {
      apart += leap
      const more = up() - ran() - asleep
      if (more > SLEPT_MS) {
        asleep += more
        // The computer's clock is exact when all it did was to go on while the process slept.
        slept += Math.abs(leap - more) < SLEPT_MS ? leap : more
      }
    }
    return ran() + slept
  }
}

export interface KalshiClock extends Clock {
  /** For every connection that reads prices: see `ConnectionOptions.measure`. */
  measure: Required<ClockMeasure>
  /** How far this clock is ahead of the computer's, below zero when it is behind. 0 until it was measured. */
  gapMs(): number
  /** Resolves once Kalshi's time is known, and after `ms` in any case, or as soon after that as a measurement that waits for a second witness is believed. */
  known(ms: number): Promise<void>
}

/** @param passed `timePassed()`. A clock that only a test moves needs none: nobody sets it. */
export function kalshiClock(
  computer: Clock = systemClock,
  passed: () => number = () => computer.now()
): KalshiClock {
  let startTs = computer.now() - passed()
  let lastBase = -Infinity
  let last = -Infinity
  /** How far Kalshi's clock is ahead of `base`. Null until it was measured. */
  let ahead: number | null = null
  /** How much larger than that the difference may be. */
  let doubt = 0
  /** Since when somebody says something else, and nobody `ahead`. */
  let unsaidSince: number | null = null
  /** The last measurement while none was believed yet, and since when there has been one. */
  let first: { ms: number; doubt: number; sinceTs: number } | null = null
  /** What REST says, until a measurement is believed: `ahead` is at least and at most this. */
  let witness: { least: number; most: number } | null = null
  const waiting = new Set<() => void>()

  /** The computer's clock as long as nobody sets it, and what it would show when somebody did. Never goes back. */
  function base(): number {
    const ms = passed()
    const missing = computer.now() - ms - startTs
    if (Math.abs(missing) <= STEP_MS) startTs += missing
    // Whole milliseconds, like every time that is saved.
    lastBase = Math.max(lastBase, Math.round(startTs + ms))
    return lastBase
  }

  function now(): number {
    const next = ahead === null ? computer.now() : base() + ahead
    last = last - next > STAND_MS ? next : Math.max(last, next)
    return last
  }

  /**
   * Whether the clock follows a connection that says `ms`. There is one for each coin, and
   * the one that talks to a machine with a wrong clock would move the bot's time back and
   * forth with every message. Between two that differ, the one nearer to the computer's
   * clock counts, and the other one only when nobody has said the same as before for a while.
   *
   * One that says Kalshi's clock is further back has to agree with the computer's clock. It
   * may as well be a line on which every message is late. The bot's time would then be late
   * by as much, and every old price would look new.
   */
  function isCredible(ms: number, ahead: number): boolean {
    const isBack = ms < ahead
    const apart = Math.abs(ms - ahead) - doubt
    if (apart <= (isBack ? APART_BACK_MS : APART_MS)) return true
    const ts = base()
    const off = (gap: number): number => Math.abs(ts + gap - computer.now())
    if (off(ms) < off(ahead) && (!isBack || off(ms) <= APART_MS)) return true
    unsaidSince ??= ts
    return ts - unsaidSince >= (isBack ? UNSAID_BACK_MS : UNSAID_MS)
  }

  /** Whether the second witness allows this difference between the clocks. Without one it allows none. */
  const isWitnessed = (ms: number, doubtMs: number): boolean =>
    witness !== null &&
    ms <= witness.most + NEAR_MS &&
    ms + doubtMs >= witness.least - NEAR_MS

  /**
   * How long the first measurement still has to wait until the clock follows it. Never, when
   * the second witness and the computer's clock both contradict it. A witness that agrees
   * with neither settles nothing.
   */
  function waitOf({ ms, doubt, sinceTs }: NonNullable<typeof first>): number {
    const ts = base()
    const own = computer.now() - ts
    if (Math.abs(ms - own) <= NEAR_MS || isWitnessed(ms, doubt)) return 0
    if (isWitnessed(own, 0)) return Infinity
    return Math.max(0, sinceTs + ALONE_MS - ts)
  }

  function follow(ms: number, doubtMs: number): void {
    first = witness = unsaidSince = null
    ahead = Math.round(ms)
    doubt = doubtMs
    for (const go of waiting) go()
  }

  /** Follows the first measurement if its time has come. Returns how long that still takes, 0 when there is nothing to wait for. */
  function settle(): number {
    if (ahead !== null || first === null) return 0
    const ms = waitOf(first)
    if (ms === 0) follow(first.ms, first.doubt)
    return ms
  }

  return {
    ...computer,
    now,
    measure: {
      base,
      ahead: () => ahead,
      set(ms, doubtMs = 0) {
        if (ahead === null) {
          first = { ms, doubt: doubtMs, sinceTs: first?.sinceTs ?? base() }
          settle()
        } else if (isCredible(ms, ahead)) follow(ms, doubtMs)
      },
      witness(least, most) {
        // An answer out of a cache is too old, so the one that puts Kalshi's clock furthest ahead counts.
        if (ahead !== null || (witness && least < witness.least)) return
        witness = { least, most }
        settle()
      },
      pings: { opened: 0, sent: 0, answered: 0, slowestMs: 0 },
    },
    gapMs: () => (ahead === null ? 0 : base() + ahead - computer.now()),
    known: (ms) =>
      ahead !== null
        ? Promise.resolve()
        : new Promise((resolve) => {
            const go = (): void => {
              waiting.delete(go)
              stop()
              resolve()
            }
            const look = (): void => {
              const left = settle()
              if (left === 0 || left === Infinity) go()
              else stop = computer.after(left, look)
            }
            let stop = computer.after(ms, look)
            waiting.add(go)
          }),
  }
}
