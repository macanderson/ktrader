/**
 * Learns the numbers of the price model again every night, for each coin that has some.
 *
 * Minutes after midnight UTC it reads the day that has just ended from Kalshi's chart
 * of the coin's index, nine small requests, and learns the night from the eleven weeks
 * before (`learnNights`). Only rules that ask for these numbers go by them.
 *
 * A coin without a night yet needs four months of the index first. That takes several
 * runs: a run reads for one turn and saves every day, so the next one goes on where it
 * stopped. A night that fails changes nothing. The next run tries again, and makes up
 * for every night that was missed.
 *
 * A price that closes has its nights at weekends and on holidays too. They rest on the
 * same days, and the closed ones among them are saved without asking anybody.
 *
 * "jobs/nights.json" remembers how far each coin has come (`NightsState`).
 */
import { DAYS_BEHIND_A_NIGHT, learnNights } from "@ktrader/core/pricing/nightly"
import type { MinuteMoves, ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset } from "@ktrader/db"
import { COINS, coinOfTicker } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"

import { startFor } from "../bars"
import { neededForEarlierDays } from "../earlier-days"
import {
  listIndexDays,
  readIndexDay,
  readIndexDays,
  removeIndexDay,
  removeIndexDays,
  saveIndexDay,
} from "../index-days"
import type { IndexDay, ReadIndexDay } from "../index-days"
import {
  addNights,
  readNights,
  readNightsState,
  rememberNights,
} from "../nights"
import { DATASETS } from "./history"
import { KALSHI_LEASE, SERVER_PLACE, waitForLease } from "./lease"
import type { Lease } from "./lease"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { abortAt, problemOf, reportOf } from "./report"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
/** How long one run reads from Kalshi at most. The other jobs that read its past wait for their turn. */
const TURN_MS = 400 * SECOND
/** A day of the largest chart series is 24 requests: twelve seconds at the pace the jobs keep, and more when Kalshi is slow. */
const LONGEST_STEP_MS = 60 * SECOND
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** How long a coin waits for a source, from the first day that it does not give. After that it goes on without that source until it has read that day, so that no coin is stuck for good. */
const PATIENCE_MS = DAY
/** So long after its end a day waits for both sources even when its coin has lost its patience over an earlier one. The job runs every quarter of an hour, so one short failure does not leave a day without a source for good. */
const NEW_DAY_MS = 60 * MINUTE
/** Days of the index that stay: what the next night rests on, and a few to spare. Beside them those that `jobs/earlier-days.ts` and `jobs/earlier-datasets.ts` need next. */
const DAYS_KEPT = 80

/** The coins that get their nights: every one with numbers of its own, Bitcoin first. */
export const NIGHTLY_COINS: readonly Coin[] = COINS.filter(
  ({ id }) => modelOf(id) !== null
)

export interface NightsRequest extends JobTools {
  /** `createIndexDays` of a coin, a new one for each run: it keeps charts in memory. */
  openIndex: (coin: Coin) => ReadIndexDay
  coins?: readonly Coin[]
  /**
   * Set by the bot's server when it makes the nights in place of the web app
   * (`self-learning.ts`). The note of the nights then says so, and it stands in line under
   * the server's name.
   */
  isStandIn?: boolean
  /** Until when it waits for its turn at Kalshi: `waitUntil` of `waitForLease`. */
  waitUntil?: number
}

export interface NightsDid {
  /** `waiting`: all that is left is a day whose last minutes are still on their way. */
  state: "up_to_date" | "waiting" | "behind" | "busy" | "no_file_storage"
  /** Days of the index that were read, by coin. */
  days: Record<string, number>
  /** Nights that were added, by coin. */
  nights: Record<string, number>
  /** What went wrong. A coin that failed waits for the next run, and the others go on without it: the sentence then names it. */
  problem: string | null
}

/** What one coin still needs. */
interface Work {
  coin: Coin
  /** The first night that is not learned yet. */
  first: number
  /** Days of the index to read, by their last midnight, the newest first. */
  missing: number[]
  /** `failed` and `waiting` are left to the next run. */
  state: "open" | "learned" | "failed" | "waiting"
}

const dayStart = (ts: number): number => Math.floor(ts / DAY) * DAY

export async function runNights(
  request: NightsRequest
): Promise<JobReport<NightsDid>> {
  const { store, clock, openIndex, coins = NIGHTLY_COINS } = request
  const { isStandIn = false } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  /** The midnight that has just passed. */
  const newest = dayStart(startedTs)
  const did: NightsDid = {
    state: "up_to_date",
    days: {},
    nights: {},
    problem: null,
  }
  const done = () =>
    reportOf("nights", request, startedTs, {
      did,
      left: LEFT[did.state],
      failed:
        did.problem !== null && Object.keys(did.nights).length === 0
          ? `No night was learned. ${did.problem}`
          : null,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done()
  }

  const { signal, cancel } = abortAt(clock, end, request.signal)
  let lease: Lease | null = null
  const failed = new Map<string, string>()
  const work: Work[] = []
  try {
    const state = await readNightsState(store)
    for (const coin of coins)
      if ((state.nights[coin.id] ?? 0) < newest)
        work.push(await workFor(store, coin, newest))
    if (work.some(({ missing }) => missing.length > 0)) {
      lease = await waitForLease({
        ...{ store, clock, signal, job: KALSHI_LEASE },
        until: end + LEASE_MARGIN_MS,
        ...(isStandIn ? SERVER_PLACE : { name: "nights" }),
        waitUntil: request.waitUntil,
      })
      if (!lease) did.state = "busy"
    }
    const turnEnd = Math.min(end - LONGEST_STEP_MS, clock.now() + TURN_MS)
    const readers = new Map(work.map(({ coin }) => [coin, openIndex(coin)]))

    const readDay = async (one: Work, to: number): Promise<void> => {
      const { id } = one.coin
      const stuck = state.stuck[id]
      const now = clock.now()
      // The patience belongs to the coin until the day that it is stuck on has been read.
      // Each midnight brings a newer day, which is read first and must not begin it anew.
      const isStuck = stuck !== undefined && one.missing.includes(stuck.to)
      const isNew = to !== stuck?.to && now - to < NEW_DAY_MS
      const isPatient = !isStuck || isNew || now - stuck.since < PATIENCE_MS
      try {
        const day = await readers.get(one.coin)?.(to, now, isPatient)
        if (!day) {
          one.state = "waiting"
          return
        }
        await saveIndexDay(store, id, day)
      } catch (error) {
        if (!isStuck)
          await rememberNights(store, { stuck: { [id]: { to, since: now } } })
        throw error
      }
      one.missing.shift()
      did.days[id] = (did.days[id] ?? 0) + 1
    }
    /** Reads up to `most` days of a coin, the newest first, and learns its nights once it has all of them. */
    const advance = async (one: Work, most: number): Promise<void> => {
      const { id } = one.coin
      for (let read = 0; read < most && one.state === "open"; read++) {
        const [to] = one.missing
        const isOver = signal.aborted || clock.now() >= turnEnd
        if (to === undefined || !lease || isOver) break
        await readDay(one, to)
      }
      if (one.state !== "open" || one.missing.length > 0) return
      const added = await learnCoin(store, one, newest)
      if (added > 0) did.nights[id] = added
      const made = { nights: { [id]: newest }, madeTs: clock.now() }
      await rememberNights(store, made, isStandIn)
      one.state = "learned"
      await removeIndexDays(
        store,
        id,
        newest - (DAYS_KEPT - 1) * DAY,
        await neededForEarlierDays(store, id)
      )
    }
    // Every coin gets the day that has just ended before one that is new goes back in time.
    for (const most of [1, Infinity])
      for (const one of work) {
        if (one.state !== "open") continue
        try {
          await advance(one, most)
        } catch (error) {
          if (signal.aborted) throw error
          one.state = "failed"
          failed.set(one.coin.name, sentenceOf(error))
        }
      }
    if (did.state === "up_to_date") did.state = stateOf(work)
  } catch (error) {
    did.state = "behind"
    if (!signal.aborted) did.problem = sentenceOf(error)
  } finally {
    cancel()
    await lease?.release().catch(() => undefined)
  }
  // What ended the whole run says more than what one coin lacked.
  did.problem ??= problemOf(failed, Object.keys(did.nights).length > 0)
  return done()
}

const LEFT: Record<NightsDid["state"], string | null> = {
  up_to_date: null,
  waiting:
    "The last minutes of the day are not in Kalshi's chart yet. The next run asks again.",
  behind: "There are nights left to learn. The next run carries on.",
  busy: "Another job is reading Kalshi's past right now. The next run tries again.",
  no_file_storage: "The nights need file storage. Nothing was read.",
}

const stateOf = (work: readonly Work[]): NightsDid["state"] =>
  work.some(({ state }) => state === "open" || state === "failed")
    ? "behind"
    : work.some(({ state }) => state === "waiting")
      ? "waiting"
      : "up_to_date"

/** What a coin needs until it has its night of midnight `newest`. */
async function workFor(
  store: DocumentStore,
  coin: Coin,
  newest: number
): Promise<Work> {
  const saved = await readNights(store, coin.id)
  const first = saved
    ? saved.through + DAY
    : await firstNight(store, coin, newest)
  const missing = await missingDays(store, coin, first, newest)
  return { coin, first, missing, state: "open" }
}

/**
 * The days of the index that the nights from `first` to `last` rest on and that are not
 * saved, by their last midnight, the newest first.
 */
export async function missingDays(
  store: DocumentStore,
  coin: Coin,
  first: number,
  last: number
): Promise<number[]> {
  const known = new Set(await listIndexDays(store, coin.id))
  const missing: number[] = []
  if (first <= last)
    for (let to = last; to > first - DAYS_BEHIND_A_NIGHT * DAY; to -= DAY)
      if (!known.has(to)) missing.push(to)
  return missing
}

/**
 * The first night of a coin that has none. It goes back as far as learning does and as
 * the coin's datasets do, so that both can go by the nights from their first day on.
 * And one day more, because the first window of a day opens in the night before.
 */
async function firstNight(
  store: DocumentStore,
  coin: Coin,
  newest: number
): Promise<number> {
  const own = DATASETS.filter(
    ({ series }) => coinOfTicker(series)?.id === coin.id
  )
  const manifests = await Promise.all(
    own.map(({ id }) => loadDataset(store, id))
  )
  const begins = [
    ...own.map(({ series }) => startFor(series, newest)),
    ...manifests.flatMap((manifest) => (manifest ? [manifest.info.from] : [])),
  ]
  return dayStart(Math.min(newest, ...begins)) - DAY
}

/** Learns the nights from `first` to `newest` and saves them. Says how many there were. */
async function learnCoin(
  store: DocumentStore,
  { coin, first }: Work,
  newest: number
): Promise<number> {
  // When only the note of a night was lost, there is nothing to learn.
  if (!modelOf(coin.id) || first > newest) return 0
  const nights = await nightsFrom(store, coin, first, newest)
  await addNights(store, coin.id, nights)
  if (nights.at(-1)?.ts !== newest)
    throw new Error(
      "The index hardly moved, so there was nothing to learn from it."
    )
  return nights.length
}

/** The nights from `first` to `last`, learned from the saved days of the coin's index. */
export async function nightsFrom(
  store: DocumentStore,
  coin: Coin,
  first: number,
  last: number
): Promise<ModelNight[]> {
  const model = modelOf(coin.id)
  if (!model) return []
  const from = first - DAYS_BEHIND_A_NIGHT * DAY
  const days = await readIndexDays(store, coin.id, from, last)
  if (!days) {
    for (let to = from + DAY; to <= last; to += DAY)
      if (!(await readIndexDay(store, coin.id, to)))
        await removeIndexDay(store, coin.id, to)
    throw new Error(
      "A saved day of the index was damaged. The next run reads it again."
    )
  }
  const moves: MinuteMoves = {
    from: from + MINUTE,
    moved: days.flatMap((day) => day.moved),
    // Nothing stands in for a hole of the chart when no exchange trades the price, and a hole is no quiet time.
    ...(coin.pair === null && { unknown: holesOf(days) }),
  }
  return learnNights(model, moves, first, last, coin.tradingHours)
}

/** When the minutes of these days ended that the index does not have. */
const holesOf = (days: readonly IndexDay[]): Set<number> =>
  new Set(
    days.flatMap(({ to, closes }) =>
      closes.flatMap((close, i) =>
        close === null ? [to - DAY + (i + 1) * MINUTE] : []
      )
    )
  )
