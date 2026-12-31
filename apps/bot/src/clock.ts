/**
 * The bot's time: Kalshi's, as soon as a connection has measured it.
 *
 * A market closes and an order ends by Kalshi's clock, whatever this computer's shows.
 * So the whole process goes by `kalshiClock`: turns, ages, orders, the lease and every
 * date it saves. `Connection` in packages/kalshi measures how far the two are apart, and
 * goes on measuring. It does so on `measure.base`: on the corrected clock it would find
 * only what the last correction left over.
 *
 * Once the gap is known, setting the computer's clock no longer moves the bot's time. It
 * runs on by the time that passes, because one look at a wrong time could end a run, start
 * another day of the daily stop or pause a rule for hours. Until then, and without a key,
 * there is only the computer's clock. A step of it is followed, and every part of the bot
 * gets along with one: see `clockSetBack` in `trader.ts`.
 */
import { uptime } from "node:os"

import type { ClockMeasure, PingCounts } from "@ktrader/kalshi/connection"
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
  measure: ClockMeasure & { pings: PingCounts }
  /** How far this clock is ahead of the computer's, below zero when it is behind. 0 until it was measured. */
  gapMs(): number
  /** Resolves once Kalshi's time is known, and after `ms` in any case. */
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
  function isCredible(ms: number): boolean {
    if (ahead === null) return true
    const isBack = ms < ahead
    const apart = Math.abs(ms - ahead) - doubt
    if (apart <= (isBack ? APART_BACK_MS : APART_MS)) return true
    const ts = base()
    const off = (gap: number): number => Math.abs(ts + gap - computer.now())
    if (off(ms) < off(ahead) && (!isBack || off(ms) <= APART_MS)) return true
    unsaidSince ??= ts
    return ts - unsaidSince >= (isBack ? UNSAID_BACK_MS : UNSAID_MS)
  }

  return {
    ...computer,
    now,
    measure: {
      base,
      ahead: () => ahead,
      set(ms, doubtMs = 0) {
        if (!isCredible(ms)) return
        unsaidSince = null
        ahead = Math.round(ms)
        doubt = doubtMs
        for (const go of waiting) go()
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
            const stop = computer.after(ms, go)
            waiting.add(go)
          }),
  }
}
