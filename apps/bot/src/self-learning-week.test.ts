/** The bot's server learns with the real functions, on one store with nobody else. */
import type { TradedLeg } from "@ktrader/core/plan-legs"
import { DAYS_BEHIND_A_NIGHT } from "@ktrader/core/pricing/nightly"
import { ruleWith } from "@ktrader/core/sim/testing"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN } from "@ktrader/kalshi/coins"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import type { Clock } from "@ktrader/live/clock"
import { saveIndexDay } from "@ktrader/live/index-days"
import { learn } from "@ktrader/live/jobs/learn"
import { runNights } from "@ktrader/live/jobs/nights"
import { runSelfLearning } from "@ktrader/live/jobs/self-learning"
import type { SelfLearningOrder } from "@ktrader/live/jobs/self-learning"
import { createNightlyReader } from "@ktrader/live/nightly-numbers"
import { readNightsState } from "@ktrader/live/nights"
import { fakePast } from "@ktrader/live/testing/fake-past"
import {
  indexDayOf,
  leaveNightlyTrust,
  leaveNights,
} from "@ktrader/live/testing/nights"
import { readLearning } from "@ktrader/live/trust"
import { expect, it } from "vitest"

import {
  createSelfLearning,
  learnedSoFar,
  namesLearned,
  standInFromOf,
} from "./self-learning"
import { sharedStore } from "./testing/bot-process"
import { leaveLearning } from "./testing/learning"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Half past nine in the evening, and from then on no job of the web app runs. */
const STOPPED = Date.UTC(2026, 11, 28, 21, 30)
const WEEK_LATER = STOPPED + 7 * DAY
const WINDOWS = "KXBTC15M"
const EDGE = { kind: "edge", minEdge: 5, odds: "blended" } as const
/** One strategy by the usual odds and one by the nightly numbers. */
const LEGS: TradedLeg[] = [EDGE, { ...EDGE, numbers: "nightly" } as const].map(
  (entry, i) => ({
    id: `leg-${i}`,
    rule: ruleWith({ entry }),
    markets: [{ series: WINDOWS, share: 0.5 }],
  })
)

/** What the jobs have left when they stop. */
async function left(): Promise<DocumentStore> {
  const store = sharedStore()
  const midnight = Math.floor(STOPPED / DAY) * DAY
  for (let day = 0; day <= DAYS_BEHIND_A_NIGHT; day++)
    await saveIndexDay(store, "BTC", indexDayOf(midnight - day * DAY))
  await leaveNights(store, "BTC", [midnight - DAY, midnight])
  await leaveLearning(store, STOPPED)
  await leaveNightlyTrust(store, WINDOWS, STOPPED)
  return store
}

const kalshi = () => ({
  load: fakePast({ ours: 0.7, nightly: 0.6 }).load,
  openIndex: () => (to: number) => Promise.resolve(indexDayOf(to)),
})

/** Both jobs of the web app until there is nothing left, for what the bot trades. */
async function jobsRun(store: DocumentStore, clock: Clock): Promise<void> {
  const { load, openIndex } = kalshi()
  const [deadline, coins] = [clock.now() + HOUR, [BITCOIN]]
  await runNights({ store, clock, openIndex, coins, deadline })
  const trustOnly = { usual: [WINDOWS], nightly: [WINDOWS] }
  const report = await learn({ store, clock, load, until: deadline, trustOnly })
  expect(report.state).toBe("up_to_date")
}

/** What was learned, byte by byte, and the note of the nights without `came`: when each one came is not the same for the two. */
const documents = async (store: DocumentStore): Promise<unknown[]> => {
  const { came: _, ...nights } = await readNightsState(store)
  const learned = [
    `trust/${WINDOWS}`,
    `trust/nightly/${WINDOWS}`,
    "model/nights/BTC",
  ].map(async (name) =>
    new TextDecoder().decode((await store.read(`${name}.json`))?.body)
  )
  return [...(await Promise.all(learned)), nights]
}

it("stays up to date for a week without the web app, and leaves what its jobs would have made", async () => {
  const [store, untouched] = [await left(), await left()]
  const step = new StepClock(STOPPED)
  const clock: Clock = { now: step.now, ...step.timers }
  const orders: SelfLearningOrder[] = []
  const lines: string[] = []
  let turn: Promise<unknown> = Promise.resolve()
  const learning = createSelfLearning({
    clock,
    log: (_, message) => lines.push(message),
    start(order) {
      orders.push(order)
      const ended = runSelfLearning({ store, clock, order, ...kalshi() }).then(
        (report) => ({ report, detail: "" })
      )
      turn = ended
      return { ended, end: () => undefined, kill: () => undefined }
    },
  })
  const readNightly = createNightlyReader(store)
  const oldest = { usual: 0, nightly: 0, nights: 0 }
  while (step.now() < WEEK_LATER) {
    step.runUntil(step.now() + MINUTE)
    const now = step.now()
    const known = await readLearning(store, [WINDOWS])
    const reading = await readNightly()
    const soFar = learnedSoFar(known, reading, [namesLearned(LEGS)])
    for (const side of ["usual", "nightly", "nights"] as const)
      for (const at of Object.values(soFar[side]))
        oldest[side] = Math.max(oldest[side], (now - (at ?? 0)) / HOUR)
    learning.look(now, soFar, standInFromOf(known, reading))
    await turn
  }
  // One turn every four hours and a quarter: a window closes, and then its lesson is four hours late.
  expect(orders.length).toBeGreaterThan(36)
  expect(orders.length).toBeLessThan(42)
  expect(oldest.usual).toBeLessThan(4.5)
  // A day has no nightly odds before its night, and a night waits for an hour before it goes along.
  expect(oldest.nightly).toBeLessThan(5.5)
  expect(oldest.nights).toBeLessThan(24 + 5.5)
  expect(lines[0]).toMatch(
    /^The bot's server has learned in place of the web app, whose/
  )
  expect(lines.slice(1).every((line) => line.includes("web app again: "))).toBe(
    true
  )

  // All of it says until when the web app has learned by itself.
  const standInFrom = async () =>
    standInFromOf(await readLearning(store, [WINDOWS]), await readNightly())
  const night = Math.floor(STOPPED / DAY) * DAY
  expect(await standInFrom()).toEqual({
    usual: { [WINDOWS]: STOPPED },
    nightly: { [WINDOWS]: STOPPED },
    nights: { BTC: night },
  })

  // The jobs come back. They find the same as if the bot's server had done nothing, only less to do.
  expect(await documents(store)).not.toEqual(await documents(untouched))
  await jobsRun(store, clock)
  // The night of today is there already, so nobody knows yet whether the nights job works.
  expect(await standInFrom()).toEqual({
    usual: {},
    nightly: {},
    nights: { BTC: night },
  })
  step.runUntil(Math.ceil(WEEK_LATER / DAY) * DAY + 10 * MINUTE)
  await jobsRun(store, clock)
  await jobsRun(untouched, clock)
  expect(await documents(store)).toEqual(await documents(untouched))
  // The bot's server made each night in time. Without it a week of them came at once.
  const heldUntil = async (of: DocumentStore) =>
    (await readNightsState(of)).came?.BTC?.map((one) => one.heldUntil)
  const last = Math.ceil(WEEK_LATER / DAY) * DAY
  expect(await heldUntil(store)).toEqual([last - DAY, last])
  expect(await heldUntil(untouched)).toEqual([night + DAY])
  expect(await standInFrom()).toEqual({ usual: {}, nightly: {}, nights: {} })
})
