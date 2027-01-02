/**
 * Learns how far the odds of the nightly numbers can be trusted from the days before the
 * app began to watch: one day at a time, back from the first one that the trust knows.
 *
 * Without them that trust starts near zero, and a rule that goes by it buys too little
 * until enough days have come in. The older a day, the less it counts, so the newest come
 * first, and those of Bitcoin before those of the other coins (`HEAD_START_MS`).
 *
 * All of these days are in Kalshi's archive, where every market costs a request of its
 * own: a day takes four and a half minutes at the pace the jobs keep. So this is the
 * least urgent of the jobs that read Kalshi's past. It gets what the nights leave of a
 * run, reads only while nobody else wants to, and goes on where it stopped.
 *
 * The markets of each day are kept for backtests (`kept-days.ts`). Nothing that is learned
 * goes by that, so a day that cannot be kept is learned from all the same.
 *
 * "jobs/earlier-days.json" remembers how far each series has come (`EarlierDays`).
 */
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import type { Coin, UpDownSeries } from "@ktrader/kalshi/coins"
import type { Candle } from "@ktrader/kalshi/normalize"

import { createBarsLoader } from "../bars"
import type { BarsLoader, BarsRest } from "../bars"
import {
  isAtTheStart,
  readEarlierDays,
  rememberEarlierDays,
} from "../earlier-days"
import type { EarlierDays } from "../earlier-days"
import { orNothing, saveIndexDay, withoutUnknown } from "../index-days"
import type { ReadIndexDay } from "../index-days"
import type { NightsOf } from "../nights"
import { addEarlierDay, nightlyTrustFrom } from "../trust"
import { keepEarlierDay } from "./kept-days"
import { sentenceOf } from "./learn"
import { KALSHI_LEASE, takeLease } from "./lease"
import type { Lease } from "./lease"
import { missingDays, nightsFrom } from "./nights"
import type { NightsDid, NightsRequest } from "./nights"
import type { JobReport, JobTools } from "./report"
import { abortAt, problemOf, sleep } from "./report"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
/** A day of markets only starts with this much time left, because one that is cut off has to be read all over again. */
const LONGEST_DAY_MS = 360 * SECOND
/** The same for a day of the index. */
const LONGEST_INDEX_DAY_MS = 60 * SECOND
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** Between two days nobody has the lease for this long: learning asks for it once a minute. */
const PAUSE_MS = MINUTE
/** How often to look whether the lease is free. */
const LOOK_AGAIN_MS = 10 * SECOND
/** Runs in which a day may fail: six hours of them, because Kalshi's weekly maintenance takes two. Then it is tried without the source of the index that fails, and left out when that does not help. */
const PATIENCE = 24

/** Bitcoin's days are taken for so much newer than they are. What is older than that counts an eighth of a new day at most, and then the other coins' newest are worth more. */
const HEAD_START_MS = 120 * DAY

/** The series whose earlier days are learned: every one whose coin has nights, Bitcoin's first. An hourly day takes half an hour in the archive. */
export const EARLIER_SERIES: readonly UpDownSeries[] = UPDOWN_SERIES.filter(
  ({ coin }) => modelOf(coin.id) !== null
)

/**
 * Markets of the past with the odds of the nights that are handed over. What Kalshi says
 * it does not have stays out, and never costs a day: a coin's index can begin after its
 * markets do, and the archive can list a market without having its prices.
 */
export const openEarlierBars =
  (rest: BarsRest): EarlierDaysRequest["openBars"] =>
  (nightsOf) =>
    createBarsLoader(
      {
        markets: (...call) => rest.markets(...call),
        candles: async (tickers, ...call) => {
          // The archive is asked for one market at a time anyway.
          const found = new Map<string, Candle[]>()
          for (const ticker of tickers) {
            const answer = await orNothing(
              rest.candles([ticker], ...call),
              new Map<string, Candle[]>()
            )
            found.set(ticker, answer.get(ticker) ?? [])
          }
          return found
        },
        cutoff: (...call) => rest.cutoff(...call),
        ...withoutUnknown(rest),
      },
      nightsOf
    )

export interface EarlierDaysRequest
  extends JobTools, Pick<NightsRequest, "openIndex"> {
  openBars: (nightsOf: NightsOf) => BarsLoader
  series?: readonly UpDownSeries[]
}

export interface EarlierDaysDid extends NightsDid {
  /** Days from before learning began that were gone through, by series. */
  earlier: Record<string, number>
}

interface Next {
  of: UpDownSeries
  days: EarlierDays
}

/** Goes on with the earlier days in the time that is left, and adds that to the report of the nights. */
export async function learnEarlierDays(
  request: EarlierDaysRequest,
  report: JobReport<NightsDid>
): Promise<JobReport<EarlierDaysDid>> {
  const { store, clock, openIndex, openBars, series = EARLIER_SERIES } = request
  const end = request.deadline - END_MARGIN_MS
  const earlier: Record<string, number> = {}
  if (store.kind === "memory")
    return { ...report, did: { ...report.did, earlier } }

  const { signal, cancel } = abortAt(clock, end, request.signal)
  const hasTimeFor = (ms: number): boolean =>
    !signal.aborted && end - clock.now() >= ms
  const failed = new Map<string, string>()
  /** Datasets that could not keep a day. `earlier-datasets.ts` reads it again. */
  const unkept = new Map<string, string>()
  let nights: readonly ModelNight[] = []
  const load = openBars(() => Promise.resolve(nights))
  const readers = new Map<Coin, ReadIndexDay>()
  const readerOf = (coin: Coin): ReadIndexDay => {
    const reader = readers.get(coin) ?? openIndex(coin)
    readers.set(coin, reader)
    return reader
  }

  /** Null when every series is at its first day, waits for its trust to begin, or has failed in this run. */
  const findNext = async (): Promise<Next | null> => {
    const reached = await readEarlierDays(store)
    const open: Next[] = []
    for (const of of series) {
      const saved = reached[of.series]
      if (failed.has(of.series) || (saved && isAtTheStart(saved))) continue
      const from = await nightlyTrustFrom(store, of.series)
      if (from === null) continue
      // The trust knows more when somebody left it a document, or a run stopped before its note.
      const isBehind = !saved || from < saved.from
      open.push({
        of,
        days: isBehind ? { from, empty: 0, failures: 0 } : saved,
      })
    }
    const rankOf = ({ of, days }: Next): number =>
      days.from + (of === BITCOIN_15M ? HEAD_START_MS : 0)
    return open.toSorted((a, b) => rankOf(b) - rankOf(a))[0] ?? null
  }

  /** The lease, as soon as nobody has it or waits for it. Null when there is no time for a day after that. */
  const takeTurn = async (): Promise<Lease | null> => {
    while (hasTimeFor(LONGEST_DAY_MS)) {
      const until = end + LEASE_MARGIN_MS
      const now = clock.now()
      const lease = await takeLease(store, KALSHI_LEASE, now, until)
      if (lease) return lease
      await sleep(clock, LOOK_AGAIN_MS)
    }
    return null
  }

  const goThrough = async ({ of, days }: Next): Promise<void> => {
    const { coin } = of
    const from = days.from - DAY
    const isPatient = days.failures < PATIENCE
    const remember = (next: Partial<EarlierDays>): Promise<void> =>
      rememberEarlierDays(store, of.series, { ...days, ...next })
    // From now on the nights job keeps the days of the index that this rests on.
    await remember({})
    try {
      // The first window opens in the night before.
      const first = from - DAY
      for (const to of await missingDays(store, coin, first, from)) {
        if (!hasTimeFor(LONGEST_INDEX_DAY_MS)) return
        const day = await readerOf(coin)(to, clock.now(), isPatient)
        if (!day) throw new Error(`${coin.name}'s index is not there yet.`)
        await saveIndexDay(store, coin.id, day)
      }
      if (!hasTimeFor(LONGEST_DAY_MS)) return
      nights = await nightsFrom(store, coin, first, from)
      const day = { series: of.series, from: from + MINUTE, to: days.from }
      const bars = await load(day, signal)
      const hasTaught = await addEarlierDay(store, of.series, bars)
      await remember({
        from,
        empty: hasTaught ? 0 : days.empty + 1,
        failures: 0,
      })
      earlier[of.series] = (earlier[of.series] ?? 0) + 1
      await keepEarlierDay(store, of.dataset, days.from, bars).catch(
        (error: unknown) => unkept.set(of.dataset, sentenceOf(error))
      )
    } catch (error) {
      if (signal.aborted) throw error
      failed.set(of.series, sentenceOf(error))
      await remember(
        isPatient ? { failures: days.failures + 1 } : { from, failures: 0 }
      )
    }
  }

  let isLeft: boolean
  let problem: string | null = null
  try {
    for (let pause = 0; ; pause = PAUSE_MS) {
      isLeft = (await findNext()) !== null
      if (!isLeft || !hasTimeFor(pause + LONGEST_DAY_MS)) break
      await sleep(clock, pause)
      const lease = await takeTurn()
      if (!lease) break
      try {
        // Whoever had the lease until now may have been another run of this job.
        const next = await findNext()
        if (next) await goThrough(next)
      } finally {
        await lease.release().catch(() => undefined)
      }
    }
  } catch (error) {
    isLeft = true
    if (!signal.aborted) problem = sentenceOf(error)
  } finally {
    cancel()
  }
  problem ??= problemOf(
    new Map([...failed, ...unkept]),
    Object.keys(earlier).length > 0
  )
  return {
    ...report,
    tookMs: clock.now() - report.startedTs,
    did: { ...report.did, problem: report.did.problem ?? problem, earlier },
    left:
      report.left ??
      (isLeft || failed.size > 0
        ? "There are earlier days left to learn from. The next run carries on."
        : null),
  }
}
