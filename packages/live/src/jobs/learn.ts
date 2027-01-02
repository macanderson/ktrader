/**
 * Keeps what ktrader has learned up to date: how far to trust its own odds on
 * each series, and what each strategy version would have made. Both read finished
 * markets, a day at a time at most, and save after every step.
 *
 * Days that the history job has saved cost Kalshi nothing (`BarsLoader.saved`), and are
 * learned from even while another job reads there. For the rest every series gets its
 * turn (`learn-turns.ts`).
 */
import type { MarketBars } from "@ktrader/core"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { errorWords } from "@ktrader/db/error-words"
import type { Viewer } from "@ktrader/db/viewer"
import { coinOfTicker } from "@ktrader/kalshi/coins"

import type { BarsLoader, BarsRequest, PastSeries } from "../bars"
import { isBetween, PAST_SERIES } from "../bars"
import type { Clock } from "../clock"
import { haveOddsOf } from "../nightly-odds"
import { nightsHoldUntil, readNightsState } from "../nights"
import type { NightsState } from "../nights"
import { advanceStrategies } from "../strategies"
import { advanceTrust } from "../trust"
import { readTurns } from "./learn-turns"
import {
  HEAD_START_MS,
  KALSHI_LEASE,
  SERVER_PLACE,
  takeLease,
  waitForLease,
} from "./lease"
import type { Lease, Queued } from "./lease"
import { abortAt, problemOf } from "./report"

const SECOND = 1_000
/**
 * The longest step is six hours of hourly contracts, about 1,600 of Kalshi's
 * tokens: 80 seconds at the pace the jobs keep, and several times as much when Kalshi
 * refuses most requests. In Kalshi's archive it would be nine minutes, which is why
 * nothing begins there (`beginningOf`). A second step only starts when there is this
 * much time for it. Of one that is cut off the last part has to be read once more
 * (`saved-bars.ts`), and all of it when it is about the last hours.
 */
const LONGEST_STEP_MS = 200 * SECOND
/** Held for a whole run, so that a run started in the meantime does not learn the same. */
const LEARNING_LEASE = "learning"
/** The minute job asks again within the minute, and keeps its place in line until then. The bot's server waits instead. */
const PLACE: Queued = {
  name: "learning",
  forMs: 90 * SECOND,
  headStartMs: HEAD_START_MS,
}
/** How long after its end a run that never came back still blocks the next one. */
const LEASE_MARGIN_MS = 30 * SECOND

interface LearnTools {
  store: DocumentStore
  load: BarsLoader
  clock: Clock
  /** Stop reading from Kalshi at this moment. */
  until: number
  signal?: AbortSignal
}

/** All of it, for every series: what the web app's minute job wants. */
export interface LearnRequest extends LearnTools {
  /** Whose strategies are followed. */
  viewer: Viewer
}

/**
 * Only the trust in our own odds, and only of these series: what a bot trades by. The
 * strategies wait for the minute job, which makes up for them by itself.
 */
export interface LearnTrustRequest extends LearnTools {
  trustOnly: {
    usual: readonly PastSeries[]
    /** By the odds of the nightly numbers. */
    nightly: readonly PastSeries[]
  }
  /** Set by the bot's server when it learns in place of the web app. The trust then says so (`standInFrom` in `trust.ts`). */
  isStandIn?: boolean
  /** Until when it waits for its turn at Kalshi: `waitUntil` of `waitForLease`. */
  waitUntil?: number
}

export interface LearnReport {
  /** Steps after which there was more: a day of 15-minute windows or six hours of hourly contracts each. */
  steps: number
  state:
    | "up_to_date"
    /** There is more to read than fits into one run. The next run carries on. */
    | "behind"
    /** Another job is reading Kalshi's past right now, or waits for its turn: a run of this one, the datasets or the archive. */
    | "busy"
    /** Without the Blob store there is nowhere to keep what was learned. */
    | "no_file_storage"
  /**
   * Markets among those read that were settled at a value between yes and no. The
   * trust learns nothing from them, because neither side was right. The strategies
   * count the money they paid.
   */
  between: number
  /**
   * What went wrong, in plain sentences. A series that could not be read is left for
   * the next run, and the others go on without it: each coin learns from itself, so
   * one that fails holds nobody up.
   */
  problem: string | null
}

/** This run asks Kalshi nothing for this series any more. */
class NotNow extends Error {}

/**
 * Remembers the last answer for each series. The strategies read what the trust has
 * just read, and for hourly contracts that is a minute or more at Kalshi each time.
 */
function rememberLast(load: BarsLoader): BarsLoader {
  const last = new Map<
    BarsRequest["series"],
    { from: number; to: number; bars: MarketBars[]; waiting: number[] }
  >()
  return async (request, signal, onWaiting) => {
    const { series, from, to, numbers } = request
    let known = last.get(series)
    const isSame = known?.from === from && known.to === to
    if (!known || !isSame || !haveOddsOf(known.bars, numbers)) {
      const waiting: number[] = []
      const bars = await load(request, signal, (ts) => waiting.push(ts))
      known = { from, to, bars, waiting }
      last.set(series, known)
    }
    for (const closeTs of known.waiting) onWaiting?.(closeTs)
    return known.bars
  }
}

export async function learn(
  request: LearnRequest | LearnTrustRequest
): Promise<LearnReport> {
  const { store, clock, until } = request
  if (store.kind === "memory")
    return { steps: 0, state: "no_file_storage", between: 0, problem: null }

  // The bot's server says itself what is late. The turns are those of the minute job, which
  // has the strategies to catch up with whatever the server has learned.
  const turns = "trustOnly" in request ? null : await readTurns(store)
  /** When a lease runs out that this run did not give back. */
  const end = until + LEASE_MARGIN_MS
  const { signal, cancel } = abortAt(clock, until, request.signal)
  // Most minutes there is nothing new, and then nothing is written at all:
  // the leases are only taken when something has to be read.
  const leases = new Map<string, Lease>()
  const reading: {
    /** Why this run reads nothing more from Kalshi. */
    stopped: "behind" | "busy" | null
    /** The series that is learned from right now. */
    series: PastSeries
    /** Whether Kalshi was asked for it in this step. */
    hasTurn: boolean
  } = { stopped: null, series: "", hasTurn: false }
  const take = async (
    job: string,
    ask = () => takeLease(store, job, clock.now(), end)
  ): Promise<void> => {
    if (leases.has(job)) return
    if (reading.stopped !== null) throw new NotNow()
    const lease = await ask()
    if (!lease) {
      reading.stopped = "busy"
      throw new NotNow()
    }
    leases.set(job, lease)
  }
  const takeKalshi = (): Promise<Lease | null> =>
    "trustOnly" in request
      ? waitForLease({
          ...{ store, clock, signal, job: KALSHI_LEASE, until: end },
          ...SERVER_PLACE,
          waitUntil: request.waitUntil,
        })
      : takeLease(store, KALSHI_LEASE, clock.now(), end, PLACE)
  /** `from` is the first close that is wanted. 0 for somebody who does not know yet where to begin. */
  const takeTurn = async (from: number): Promise<void> => {
    if (reading.hasTurn) return
    const now = clock.now()
    if (turns?.canWait(reading.series, from, now)) throw new NotNow()
    const kalshi = leases.get(KALSHI_LEASE)
    if (kalshi && until - now < LONGEST_STEP_MS) {
      reading.stopped = "behind"
      leases.delete(KALSHI_LEASE)
      await kalshi.release()
    }
    await take(LEARNING_LEASE)
    await take(KALSHI_LEASE, takeKalshi)
    reading.hasTurn = true
    await turns?.begin(reading.series, now)
  }
  const report: LearnReport = {
    steps: 0,
    state: "up_to_date",
    between: 0,
    problem: null,
  }
  /** By ticker, because a ladder rule has the 15-minute windows of its hours read once more (`strategies.ts`). */
  const between = new Set<string>()
  const count = (found: readonly MarketBars[]): void => {
    for (const one of found) if (isBetween(one)) between.add(one.ticker)
    report.between = between.size
  }
  const { archiveEnd, saved } = request.load
  const load: BarsLoader = Object.assign(
    rememberLast(async (bars, signal, onWaiting) => {
      await takeTurn(bars.from)
      const found = await request.load(bars, signal, onWaiting)
      count(found)
      return found
    }),
    archiveEnd && {
      archiveEnd: async (signal?: AbortSignal) => {
        await takeTurn(0)
        return archiveEnd(signal)
      },
    },
    saved && {
      saved: async (...asked: Parameters<typeof saved>) => {
        const found = await saved(...asked)
        if (!found) return null
        // Another run may read from Kalshi right now, but no other one learns.
        await take(LEARNING_LEASE)
        count(found.bars)
        return found
      },
    }
  )

  /** Asked anew each time: the time runs out while a step reads. */
  const isOver = (): boolean => signal.aborted
  const now = (): number => clock.now()
  const isStandIn = "trustOnly" in request && request.isStandIn === true
  let nights: NightsState | null = null
  /** The sides of a series that this run learns: the usual odds, those of the nightly numbers, or both. */
  const sidesOf = (series: PastSeries): readonly Numbers[] =>
    ([undefined, "nightly"] as const).filter(
      (numbers) =>
        !("trustOnly" in request) ||
        request.trustOnly[numbers ?? "usual"].includes(series)
    )
  // The strategies come right after the trust that they go by, while the markets are at
  // hand. The odds of the nightly numbers teach from the same markets once more, until
  // the end of the newest night: later ones do not have such odds yet.
  const wanted = PAST_SERIES.filter((series) => sidesOf(series).length > 0)
  const advances = wanted.map((series) => ({
    series,
    advance: async (): Promise<boolean> => {
      let isBehind = false
      let isStopped = false
      for (const numbers of sidesOf(series)) {
        nights ??= await readNightsState(store)
        const until = numbers
          ? nightsHoldUntil(nights, coinOfTicker(series)?.id ?? "")
          : Infinity
        const ts = (): number => Math.min(now(), until)
        if (until === 0) continue
        try {
          const trust = advanceTrust(
            store,
            series,
            load,
            ts(),
            signal,
            numbers,
            isStandIn
          )
          if (await trust) isBehind = true
          if ("trustOnly" in request) continue
          const strategies = advanceStrategies(
            store,
            request.viewer,
            series,
            load,
            ts(),
            signal,
            STRATEGY_VERSIONS,
            numbers
          )
          if (await strategies) isBehind = true
        } catch (error) {
          if (!(error instanceof NotNow)) throw error
          isStopped = true
        }
      }
      // One side can go on with saved days while the other one waits for Kalshi.
      if (isStopped && !isBehind) throw new NotNow()
      return isBehind
    },
  }))
  /** The series that failed in this run, each with what went wrong. They are left alone until the next run. */
  const failed = new Map<string, string>()
  /** Whether any series could be read in this run. */
  let hasWorked = false
  const reportOf = (state: LearnReport["state"]): LearnReport => ({
    ...report,
    // A series that failed has not caught up, whatever the others did.
    state: state === "up_to_date" && failed.size > 0 ? "behind" : state,
    problem: problemOf(failed, hasWorked),
  })
  try {
    for (let moved = true; moved;) {
      moved = false
      for (const { series, advance } of turns?.inOrder(advances) ?? advances) {
        if (failed.has(series)) continue
        if (signal.aborted) return reportOf("behind")
        Object.assign(reading, { series, hasTurn: false })
        let isBehind: boolean
        try {
          isBehind = await advance()
          if (reading.hasTurn) await turns?.end(series, isBehind)
        } catch (error) {
          // The others may have saved days left to learn from.
          if (error instanceof NotNow) continue
          if (isOver()) return reportOf("behind")
          failed.set(series, sentenceOf(error))
          // One that fails for days would have all others wait for it. Without the store nothing goes on anyway.
          await turns?.end(series, false).catch(() => undefined)
          continue
        }
        hasWorked = true
        if (!isBehind) continue
        moved = true
        report.steps += 1
      }
    }
    return reportOf(reading.stopped ?? "up_to_date")
  } finally {
    cancel()
    for (const lease of leases.values())
      await lease.release().catch(() => undefined)
  }
}

/**
 * An error as something that fits into a report, which `system_health` gives to an agent. Kalshi's
 * messages never hold a key, and of an error of the database no value is left.
 */
export const sentenceOf = (error: unknown): string =>
  error instanceof Error ? errorWords(error) : "Something went wrong."
