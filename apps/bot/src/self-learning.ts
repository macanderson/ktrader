/**
 * Learns in place of the web app for as long as that does not.
 *
 * What the bot trades by comes from two scheduled jobs of the web app: the minute job
 * learns how far to trust our odds, and the nights job makes the nightly numbers. When
 * nothing new has come for hours, this starts a process that makes up for both, for what
 * the bots trade and nothing else, one turn at a time (`self-learning-process.ts`). The
 * first thread does it for the bots of all threads (`Crew.learned`).
 *
 * It goes by what that thread reads every minute anyway. So nothing more is read, and while the
 * jobs work nothing starts. What the process has learned says so in what is read
 * (`StandInFrom`), until the web app learns it again: that is how this knows that the jobs
 * are back. Whatever becomes of the process, the bot only hears of it here, and trades on.
 */
import type { TradedLeg } from "@ktrader/core/plan-legs"
import { numbersOf } from "@ktrader/core/pricing/nightly"
import { COINS, coinOfTicker } from "@ktrader/kalshi/coins"
import { stepOf } from "@ktrader/live/bars"
import type { Clock } from "@ktrader/live/clock"
import type {
  SelfLearningOrder,
  SelfLearningProgress,
} from "@ktrader/live/jobs/self-learning"
import type { NightlyReading } from "@ktrader/live/nightly-numbers"
import type { Learning } from "@ktrader/live/trust"

import { minuteOf, seriesLearned } from "./inputs"
import { reasonOf } from "./log"
import type { Log } from "./log"
import { listed } from "./nights"
import type {
  SelfLearningEnd,
  SelfLearningProcess,
} from "./self-learning-process"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The jobs run every minute and every quarter of an hour, and wait three hours for a result at most (`RESULT_WAIT_MS`). */
export const LATE_MS = 4 * HOUR
/** How long the jobs have to show that they work once the bot sees that something is old. They may be catching up. */
export const FIRST_WAIT_MS = 15 * MINUTE
/** What has waited this long goes along with what is late. Otherwise it would soon need a turn of its own. */
const ALONG_MS = HOUR
/** Waiting for its turn at Kalshi is in it. A turn can hold the lease for the rest, and a job that comes back waits for it. */
export const TURN_MS = 400 * SECOND
/** This long after its turn a process is told to end, and then it is killed. */
export const GRACE_MS = 30 * SECOND
export const KILL_MS = 10 * SECOND
/** Between two turns while there is more to learn. Whoever else reads Kalshi's past has its turn then. */
export const PAUSE_MS = 2 * MINUTE
/** After a turn that came to nothing, or not to everything. */
export const LONG_PAUSE_MS = 15 * MINUTE

type Side = keyof SelfLearningProgress
const SIDES = ["usual", "nightly", "nights"] as const

/** How far all has come that the bot trades by: by series, and the newest night by coin. Null where there is nothing yet. */
export type LearnedSoFar = Record<Side, Record<string, number | null>>

/** The same for all that the bot's server has learned last, whoever trades it: how far the web app had come before. */
export type StandInFrom = Record<Side, Record<string, number>>

export const standInFromOf = (
  { standInFrom: usual }: Pick<Learning, "standInFrom">,
  { standInFrom }: Pick<NightlyReading, "standInFrom">
): StandInFrom => ({ usual, ...standInFrom })

/** One thing that is learned, for a list of them: "usual KXBTC15M", "nights BTC". */
export const keyOf = (side: Side, name: string): string => `${side} ${name}`

/** The names of what bots trade by: series, and the coins of `nights` by id. */
export type LearnedNames = Record<Side, readonly string[]>

/**
 * What these strategies trade by. One by the nightly numbers needs the nights of its coins,
 * also where nothing is learned about its contracts.
 */
export const namesLearned = (legs: readonly TradedLeg[]): LearnedNames => ({
  usual: seriesLearned(legs),
  nightly: seriesLearned(legs, "nightly"),
  nights: legs
    .filter(({ rule }) => numbersOf(rule) === "nightly")
    .flatMap(({ markets }) => markets)
    .flatMap(({ series }) => coinOfTicker(series)?.id ?? []),
})

/** How far that has come for these bots together. */
export const learnedSoFar = (
  learning: Pick<Learning, "through">,
  { numbers, through }: Pick<NightlyReading, "numbers" | "through">,
  names: readonly LearnedNames[]
): LearnedSoFar => {
  const each = (
    side: Side,
    at: (name: string) => number | undefined
  ): Record<string, number | null> =>
    Object.fromEntries(
      names.flatMap((one) => one[side]).map((name) => [name, at(name) ?? null])
    )
  return {
    usual: each("usual", (series) => learning.through[series]),
    nightly: each("nightly", (series) => through[series]),
    nights: each("nights", (coin) => numbers.nights[coin]?.at(-1)?.ts),
  }
}

interface Thing {
  side: Side
  name: string
  at: number | null
  /** Since then there has been something to learn, and nobody but the bot's own process has done any of it. */
  quietTs: number
}

export interface SelfLearningOptions {
  clock: Pick<Clock, "now" | "after">
  log: Log
  start: (order: SelfLearningOrder) => SelfLearningProcess
  /** Hears when memory ran out in the last turn, and null when that is over. */
  onMemory?: (outOfMemoryTs: number | null) => void
}

export interface SelfLearning {
  /** Once a minute, with a reading that began at `now`. Never throws, and waits for nothing. */
  look(now: number, soFar: LearnedSoFar, standInFrom: StandInFrom): void
  /** Nothing starts any more, and a process that runs is told to end. */
  stop(): void
}

/** Since when a thing waits, as this look sees it. */
function quietSince(
  { side, name, at }: Omit<Thing, "quietTs">,
  known: Thing | undefined,
  now: number,
  isOwnWork: boolean
): number {
  // Nobody can tell for how long something is missing that has never been there.
  if (at === null) return known?.at === null ? known.quietTs : now
  const dueTs = at + (side === "nights" ? DAY : stepOf(name))
  if (!known) return Math.max(dueTs, now - LATE_MS + FIRST_WAIT_MS)
  if (known.at === at) return known.quietTs
  return Math.max(known.quietTs, dueTs, isOwnWork ? 0 : now)
}

/** What a turn has moved, for a sentence. Null when that was nothing. */
function doneWords({
  usual,
  nightly,
  nights,
}: SelfLearningProgress): string | null {
  const series = [
    ...new Set([...Object.keys(usual), ...Object.keys(nightly)]),
  ].sort()
  const until = Math.min(...Object.values(usual), ...Object.values(nightly))
  const coins = COINS.filter(({ id }) => id in nights).map(({ name }) => name)
  const parts = [
    ...(series.length > 0
      ? [`about ${listed(series)} until ${minuteOf(until)}`]
      : []),
    ...(coins.length > 0 ? [`the nightly numbers for ${listed(coins)}`] : []),
  ]
  return parts.length > 0 ? parts.join(", and ") : null
}

export function createSelfLearning({
  clock,
  log,
  start,
  onMemory = () => undefined,
}: SelfLearningOptions): SelfLearning {
  let things = new Map<string, Thing>()
  /** When the reading of the last look began. */
  let lookedTs = -Infinity
  let running: SelfLearningProcess | null = null
  /** When the last turn ended, and when the next one may begin. */
  let [endedTs, nextTs] = [-Infinity, -Infinity]
  let hasStopped = false
  /** What was learned in place of the web app and not by the web app since, by `keyOf`. */
  const standsIn = new Set<string>()
  const told = { done: -Infinity, problem: -Infinity, busy: -Infinity }
  /** When memory ran out in the last turn. Null once a turn has ended well or nothing is late any more. */
  let outOfMemoryTs: number | null = null
  const setMemory = (ts: number | null): void => {
    if (outOfMemoryTs === ts) return
    outOfMemoryTs = ts
    onMemory(ts)
  }
  const onceAnHour = (what: keyof typeof told, tell: () => void): void => {
    if (clock.now() - told[what] < HOUR) return
    told[what] = clock.now()
    tell()
  }

  /** Says once that the web app has learned all of it again that this has learned in its place. */
  const hearJobs = (standInFrom: StandInFrom): void => {
    let isBack = false
    for (const key of standsIn) {
      const thing = things.get(key)
      // What the bot no longer trades says nothing about the jobs.
      if (!thing) standsIn.delete(key)
      // While there is nothing to read, nobody can tell who learns it.
      else if (
        thing.at !== null &&
        standInFrom[thing.side][thing.name] === undefined
      ) {
        standsIn.delete(key)
        isBack = true
      }
    }
    if (isBack && standsIn.size === 0)
      log(
        "info",
        "The web app's scheduled jobs learn again what the bots trade by. The bot's server has stopped doing it.",
        { event: "self_learning" }
      )
  }

  const hearEnd = (
    keys: readonly string[],
    wasTooLong: boolean,
    { report, detail, isOutOfMemory = false }: SelfLearningEnd
  ): void => {
    running = null
    endedTs = clock.now()
    if (hasStopped) return
    if (report) setMemory(null)
    else if (isOutOfMemory) setMemory(endedTs)
    const done = report && doneWords(report.moved)
    const problem =
      report === null
        ? wasTooLong
          ? "Its process did not end in time."
          : isOutOfMemory
            ? "Its process ran out of memory."
            : "Its process crashed."
        : report.state === "behind" && !done && report.daysRead === 0
          ? (report.problem ?? "Its time was over before anything was learned.")
          : report.problem
    const goesOn = report?.state === "behind" && problem === null
    nextTs = endedTs + (goesOn ? PAUSE_MS : LONG_PAUSE_MS)
    // What did not move had nothing new. It waits as long as before until it is late.
    if (report?.state === "up_to_date")
      for (const key of keys) {
        const thing = things.get(key)
        if (thing) thing.quietTs = Math.max(thing.quietTs, endedTs)
      }
    const about = { event: "self_learning", detail } as const
    if (report && done) {
      const isFirst = standsIn.size === 0
      for (const side of SIDES)
        for (const name of Object.keys(report.moved[side]))
          standsIn.add(keyOf(side, name))
      if (isFirst) {
        told.done = endedTs
        log(
          "warn",
          `The bot's server has learned in place of the web app, whose scheduled jobs have not done it for hours: ${done}. It goes on until they work again. Look at the web app's scheduled jobs.`,
          about
        )
      } else
        onceAnHour("done", () =>
          log(
            "info",
            `The bot's server has learned in place of the web app again: ${done}.`,
            about
          )
        )
    }
    if (problem !== null)
      onceAnHour("problem", () =>
        log(
          "warn",
          `The bot's server tried to learn in place of the web app and could not do all of it. It tries again in ${LONG_PAUSE_MS / MINUTE} minutes, and the bot trades on with what was learned last. ${problem}`,
          about
        )
      )
    else if (report?.state === "busy")
      onceAnHour("busy", () =>
        log(
          "info",
          `The bot's server waited in vain for its turn to learn in place of the web app: another job reads Kalshi's past. It keeps its place, tries again in ${LONG_PAUSE_MS / MINUTE} minutes, and the bot trades on with what was learned last.`,
          about
        )
      )
  }

  const begin = (): void => {
    const now = clock.now()
    const waiting = [...things].filter(
      ([, { quietTs }]) => now - quietTs > ALONG_MS
    )
    const namesOf = (side: Side): string[] =>
      waiting.flatMap(([, thing]) => (thing.side === side ? [thing.name] : []))
    const order = {
      now,
      until: now + TURN_MS,
      usual: namesOf("usual"),
      nightly: namesOf("nightly"),
      nights: namesOf("nights"),
    }
    const keys = waiting.map(([key]) => key)
    let process: SelfLearningProcess
    try {
      process = start(order)
    } catch (error) {
      hearEnd(keys, false, { report: null, detail: reasonOf(error) })
      return
    }
    running = process
    let wasTooLong = false
    const timers = [
      clock.after(TURN_MS + GRACE_MS, () => {
        wasTooLong = true
        process.end()
      }),
      clock.after(TURN_MS + GRACE_MS + KILL_MS, () => process.kill()),
    ]
    void process.ended.then((end) => {
      for (const cancel of timers) cancel()
      hearEnd(keys, wasTooLong, end)
    })
  }

  return {
    look(now, soFar, standInFrom) {
      if (hasStopped || now <= lookedTs) return
      // What has moved since the look before may be the work of a turn that ran since then.
      const isOwnWork = running !== null || endedTs >= lookedTs
      lookedTs = now
      const before = things
      things = new Map()
      for (const side of SIDES)
        for (const [name, at] of Object.entries(soFar[side])) {
          const key = keyOf(side, name)
          const known = before.get(key)
          const thing = { side, name, at }
          const quietTs = quietSince(thing, known, now, isOwnWork)
          things.set(key, { ...thing, quietTs })
        }
      // A reading from before the end of a turn does not have all that it has learned.
      if (now > endedTs) hearJobs(standInFrom)
      const isLate = [...things.values()].some(
        ({ quietTs }) => now - quietTs > LATE_MS
      )
      if (!isLate) setMemory(null)
      else if (running === null && now >= nextTs) begin()
    },
    stop() {
      hasStopped = true
      running?.end()
    },
  }
}
