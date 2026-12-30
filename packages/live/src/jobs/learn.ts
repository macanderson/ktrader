/**
 * Keeps what ktrader has learned up to date: how far to trust its own odds on
 * each series, and what each strategy version would have made. Both read finished
 * markets from Kalshi, a day at a time at most, and save after every step.
 */
import type { MarketBars } from "@ktrader/core"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import type { Viewer } from "@ktrader/db/viewer"
import { coinOfTicker } from "@ktrader/kalshi/coins"

import type { BarsLoader, BarsRequest, PastSeries } from "../bars"
import { isBetween, PAST_SERIES } from "../bars"
import type { Clock } from "../clock"
import { nightsHoldUntil, readNightsState } from "../nights"
import type { NightsState } from "../nights"
import { advanceStrategies } from "../strategies"
import { advanceTrust } from "../trust"
import { KALSHI_LEASE, takeLease } from "./lease"
import type { Lease } from "./lease"
import { abortAt, problemOf } from "./report"

const SECOND = 1_000
/**
 * The longest step is six hours of hourly contracts, about 1,600 of Kalshi's
 * tokens: 80 seconds at the pace the jobs keep, and more when Kalshi is slow. In
 * Kalshi's archive it would be nine minutes, which is why nothing begins there
 * (`beginningOf`). A step that is cut off has to be read all over again, so a second
 * one only starts when there is this much time for it.
 */
const LONGEST_STEP_MS = 200 * SECOND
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

class Busy extends Error {}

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
    const { series, from, to } = request
    let known = last.get(series)
    if (known?.from !== from || known.to !== to) {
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

  // Most minutes there is nothing new, and then nothing is written at all:
  // the lease is only taken when something has to be read from Kalshi.
  const reading: { lease: Lease | null; hasBegun: boolean } = {
    lease: null,
    hasBegun: false,
  }
  const takeTurn = async (): Promise<void> => {
    reading.hasBegun = true
    reading.lease ??= await takeLease(
      store,
      KALSHI_LEASE,
      clock.now(),
      until + LEASE_MARGIN_MS
    )
    if (!reading.lease) throw new Busy()
  }
  const report: LearnReport = {
    steps: 0,
    state: "up_to_date",
    between: 0,
    problem: null,
  }
  /** By ticker, because a ladder rule has the 15-minute windows of its hours read once more (`strategies.ts`). */
  const between = new Set<string>()
  const { archiveEnd } = request.load
  const load: BarsLoader = Object.assign(
    rememberLast(async (bars, signal, onWaiting) => {
      await takeTurn()
      const found = await request.load(bars, signal, onWaiting)
      for (const one of found) if (isBetween(one)) between.add(one.ticker)
      report.between = between.size
      return found
    }),
    archiveEnd && {
      archiveEnd: async (signal?: AbortSignal) => {
        await takeTurn()
        return archiveEnd(signal)
      },
    }
  )

  const { signal, cancel } = abortAt(clock, until, request.signal)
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
      for (const numbers of sidesOf(series)) {
        nights ??= await readNightsState(store)
        const until = numbers
          ? nightsHoldUntil(nights, coinOfTicker(series)?.id ?? "")
          : Infinity
        const ts = (): number => Math.min(now(), until)
        if (until === 0) continue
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
      }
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
      for (const { series, advance } of advances) {
        if (failed.has(series)) continue
        // Looking whether there is news costs nothing. Reading a second day does.
        const isShort = reading.hasBegun && until - now() < LONGEST_STEP_MS
        if (signal.aborted || isShort) return reportOf("behind")
        let isBehind: boolean
        try {
          isBehind = await advance()
        } catch (error) {
          if (error instanceof Busy) return reportOf("busy")
          if (isOver()) return reportOf("behind")
          failed.set(series, sentenceOf(error))
          continue
        }
        hasWorked = true
        if (!isBehind) continue
        moved = true
        report.steps += 1
      }
    }
    return reportOf("up_to_date")
  } finally {
    cancel()
    await reading.lease?.release().catch(() => undefined)
  }
}

/** An error as something that fits into a report. Kalshi's messages never hold a key. */
export const sentenceOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong."
