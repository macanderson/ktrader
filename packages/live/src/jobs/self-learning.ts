/**
 * One turn of learning for a bot whose web app does not learn any more.
 *
 * What a bot trades by comes from two jobs of the web app: how far to trust our own odds
 * (`learn.ts`) and the nightly numbers (`nights.ts`). When nothing new has come for hours,
 * the bot starts a small process that runs this, for what it trades and for nothing else.
 * `apps/bot/src/self-learning.ts` says when.
 *
 * It is the jobs' own work with the jobs' own functions, into the same documents and under
 * the same lease. So the jobs, two bots, and this can meet at any moment and count nothing
 * twice, and a job that comes back goes on where this has stopped. What only the pages need
 * is left to the jobs: the results of strategies, the datasets, and the archive.
 *
 * Only one thing differs: what this has learned says so (`standInFrom` in `trust.ts` and
 * `nights.ts`), until a job of the web app has learned the same thing again. That is how
 * the bot, its messages, and `jobsHealth` tell whether those jobs learn. The notes of their
 * runs cannot: a run ends well when there was nothing left to do.
 */
import type { DocumentStore } from "@ktrader/db"
import { loadDataset } from "@ktrader/db"
import { coinOfTicker } from "@ktrader/kalshi/coins"

import type { BarsLoader, PastSeries } from "../bars"
import { createBarsLoader } from "../bars"
import type { Clock } from "../clock"
import { createIndexDays, minutesOf, readIndexDays } from "../index-days"
import { withNightlyOdds } from "../nightly-odds"
import { createNightsOf, readNights, readNightsState } from "../nights"
import { beginNightlyTrust, readLearning, readTrust } from "../trust"
import type { Lessons } from "../trust"
import { DATASETS, isDatasetBehind, readHistoryState } from "./history"
import { steadyBulkRest } from "./kalshi"
import { learn, sentenceOf } from "./learn"
import { KALSHI_LEASE, SERVER_PLACE, waitForLease } from "./lease"
import { indexFrom } from "./nightly-days"
import { NIGHTLY_COINS, runNights } from "./nights"
import type { NightsRequest } from "./nights"
import { withSavedBars } from "./saved-bars"
import { savedDays } from "./saved-days"

const SECOND = 1_000
/** For giving the lease back and for the report. */
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/**
 * So much of a turn is left for learning when the wait for the lease was in vain, and for
 * reading when it was not. Of a turn of the bot (`TURN_MS` in `apps/bot/src/self-learning.ts`)
 * three minutes are for the wait then: a job that takes turns gives the lease back after two.
 */
const LEFT_AFTER_WAIT_MS = 215 * SECOND

/** What is late, and how much time there is for it. */
export interface SelfLearningOrder {
  /** Kalshi's time when the order was given. */
  now: number
  /** The turn has to have ended by then. */
  until: number
  /** The series whose trust in the usual odds is late. */
  usual: readonly PastSeries[]
  /** The same for the trust in the odds of the nightly numbers. */
  nightly: readonly PastSeries[]
  /** The coins whose newest night is late, by id. */
  nights: readonly string[]
}

/** How far each has come: a moment by series, and the newest night by coin. */
export type SelfLearningProgress = Record<
  "usual" | "nightly" | "nights",
  Record<string, number>
>

export interface SelfLearningReport {
  state:
    | "up_to_date"
    /** There is more to learn than fits into one turn, or something failed. The next turn goes on. */
    | "behind"
    /** Another job reads Kalshi's past, and this one waited for its turn in vain. Saved days were learned from all the same. */
    | "busy"
  /** What went wrong, in plain sentences. */
  problem: string | null
  /** Only what this turn has moved. */
  moved: SelfLearningProgress
  /**
   * Days of the index that this turn read for the nights. A coin gets its nights only once
   * all its days are there, so for many turns this can be all that shows of the work.
   */
  daysRead: number
}

export interface SelfLearningRequest {
  store: DocumentStore
  clock: Clock
  order: SelfLearningOrder
  load: BarsLoader
  openIndex: NightsRequest["openIndex"]
  signal?: AbortSignal
}

/**
 * What a turn reads with. One client for all of it, so that everything together stays at
 * `BULK_PACE`: that is what the lease stands for. What the datasets hold is not read from
 * Kalshi again, as in the minute job.
 */
export function selfLearningReaders(
  store: DocumentStore,
  clock: Pick<Clock, "now">,
  signal: AbortSignal
): Pick<SelfLearningRequest, "load" | "openIndex"> {
  const rest = steadyBulkRest(signal)
  const nightsOf = createNightsOf(() => store)
  return {
    load: withSavedBars(
      () => store,
      createBarsLoader(rest, nightsOf),
      () => clock.now()
    ),
    openIndex: (coin) => {
      const readDay = createIndexDays(rest, coin)
      return async (...asked) => {
        const day = await readDay(...asked)
        // A chart that was cut off looks like one that Kalshi does not have, and a saved
        // day keeps its holes for good.
        signal.throwIfAborted()
        return day
      }
    },
  }
}

export async function runSelfLearning(
  request: SelfLearningRequest
): Promise<SelfLearningReport> {
  const { store, clock, order, load, openIndex, signal } = request
  const { until, usual, nightly, nights } = order
  // One wait for the whole turn, whatever asks for the lease first.
  const waitUntil = until - LEFT_AFTER_WAIT_MS
  const before = await progressOf(store, order)
  const problems: string[] = []
  let daysRead = 0
  const reportOf = async (
    state: SelfLearningReport["state"]
  ): Promise<SelfLearningReport> => ({
    state,
    problem: problems.length > 0 ? problems.join(" ") : null,
    moved: movedSince(before, await progressOf(store, order)),
    daysRead,
  })

  // The nights come first: a day without its night has no nightly odds to learn from.
  let isBehind = false
  // Whoever has the lease holds up only what comes from Kalshi. Saved days are learned from all the same.
  let isBusy = false
  /** The sentence of the nights job while a day is not in Kalshi's chart yet. */
  let waits: string | null = null
  if (nights.length > 0) {
    const { did, left } = await runNights({
      store,
      clock,
      openIndex,
      signal,
      coins: NIGHTLY_COINS.filter(({ id }) => nights.includes(id)),
      deadline: until,
      isStandIn: true,
      waitUntil,
    })
    daysRead = Object.values(did.days).reduce((all, one) => all + one, 0)
    if (did.state === "busy") isBusy = true
    else if (did.state !== "up_to_date") isBehind = true
    if (did.state === "waiting") waits = left
    if (did.problem !== null) problems.push(did.problem)
  }

  try {
    if ((await beginMissing(request, waitUntil, problems)) === "busy")
      isBusy = true
  } catch (error) {
    problems.push(sentenceOf(error))
  }

  const { state, problem } = await learn({
    store,
    load,
    clock,
    until: until - END_MARGIN_MS,
    signal,
    trustOnly: { usual, nightly },
    isStandIn: true,
    waitUntil,
  })
  if (problem !== null) problems.push(problem)
  if (state === "busy") isBusy = true
  else if (state !== "up_to_date" || problems.length > 0) isBehind = true
  const report = await reportOf(
    isBusy ? "busy" : isBehind ? "behind" : "up_to_date"
  )
  // A turn that did nothing did not run out of time when it waits for Kalshi, so it says
  // why. After one that did something the wait is no problem: the next one comes soon.
  const didNothing =
    daysRead === 0 &&
    Object.values(report.moved).every((side) => Object.keys(side).length === 0)
  return report.state === "behind" && report.problem === null && didNothing
    ? { ...report, problem: waits }
    : report
}

async function progressOf(
  store: DocumentStore,
  { usual, nightly, nights }: SelfLearningOrder
): Promise<SelfLearningProgress> {
  const [byUsual, byNightly, made] = await Promise.all([
    readLearning(store, usual),
    readLearning(store, nightly, "nightly"),
    readNightsState(store),
  ])
  const isAsked = ([coin]: [string, number]): boolean => nights.includes(coin)
  return {
    usual: byUsual.through,
    nightly: byNightly.through,
    nights: Object.fromEntries(Object.entries(made.nights).filter(isAsked)),
  }
}

function movedSince(
  before: SelfLearningProgress,
  now: SelfLearningProgress
): SelfLearningProgress {
  const moved = (side: keyof SelfLearningProgress): Record<string, number> =>
    Object.fromEntries(
      Object.entries(now[side]).filter(([key, ts]) => before[side][key] !== ts)
    )
  return {
    usual: moved("usual"),
    nightly: moved("nightly"),
    nights: moved("nights"),
  }
}

/**
 * Begins the trust in the odds of the nightly numbers where there is none, from the days
 * that the history job has saved. It takes the lease although it asks Kalshi for nothing:
 * whoever holds it may replace the days that are read here, and one that is gone would be
 * passed over in silence. A series whose dataset has days to come begins later, as it does
 * for the history job, and is told in `problems`.
 */
async function beginMissing(
  { store, clock, order: { nightly, until }, signal }: SelfLearningRequest,
  waitUntil: number,
  problems: string[]
): Promise<"done" | "busy"> {
  const missing: PastSeries[] = []
  const history = await readHistoryState(store)
  for (const series of nightly) {
    if (await readTrust(store, series, "nightly")) continue
    const plan = planOf(series)
    if (plan && isDatasetBehind(history, plan, clock.now()))
      problems.push(
        `The history job has not saved all days of ${series}, so its trust in the nightly numbers has not begun.`
      )
    else missing.push(series)
  }
  if (missing.length === 0) return "done"
  const lease = await waitForLease({
    ...{ store, clock, signal, waitUntil, job: KALSHI_LEASE },
    until: until + LEASE_MARGIN_MS,
    ...SERVER_PLACE,
  })
  if (!lease) return "busy"
  const isOver = (): boolean =>
    signal?.aborted === true || clock.now() > until - END_MARGIN_MS
  try {
    for (const series of missing)
      await beginNightlyTrust(
        store,
        series,
        daysOf(store, series, isOver),
        clock.now(),
        true
      )
    return "done"
  } finally {
    await lease.release().catch(() => undefined)
  }
}

const planOf = (series: PastSeries) =>
  DATASETS.find((one) => one.series === series)

/**
 * The saved days of a series that its coin's nights cover, oldest first. A day that the
 * history job has not given their odds yet gets them here, for this lesson only: the trust
 * begins once, and a day that it lacks then stays out for good.
 */
async function* daysOf(
  store: DocumentStore,
  series: PastSeries,
  isOver: () => boolean
): AsyncGenerator<Lessons> {
  const coin = coinOfTicker(series)
  if (!coin) return
  const plan = planOf(series)
  const manifest = plan && (await loadDataset(store, plan.id))
  const known = await readNights(store, coin.id)
  if (!manifest || !known) return
  for await (const day of savedDays(store, manifest)) {
    if (day.through > known.through) return
    if (isOver())
      throw new Error(
        `There was no time to read all saved days of ${series}, so its trust in the nightly numbers has not begun.`
      )
    const from = indexFrom(coin, day.through)
    const index = day.bars.every(({ nightly }) => nightly)
      ? null
      : await readIndexDays(store, coin.id, from, day.through)
    yield index
      ? {
          ...day,
          bars: withNightlyOdds(
            day.bars,
            minutesOf(index),
            known.nights,
            coin.tradingHours
          ),
        }
      : day
  }
}
