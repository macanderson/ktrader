import type { Prediction } from "@ktrader/core"
import { FEATURES, FEATURE_VERSION } from "@ktrader/core/learning/features"
import { EVERYTHING } from "@ktrader/core/learning/skill"
import { ENGINE_VERSION } from "@ktrader/core/pricing/engine-version"
import {
  type DocumentStore,
  flushJournal,
  memoryStore,
  recordMinute,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { outcome, prediction } from "@ktrader/db/testing/samples"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { systemClock } from "../clock"
import { readSkill, SKILL_DAYS, skillDocument } from "../odds-skill"
import { type OddsSkillDid, runOddsSkill } from "./odds-skill"
import { SEALED_AFTER } from "./seal"
import { blobLike } from "./testing/market"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("./seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WINDOWS = "KXBTC15M"
const LEVELS = "KXBTCD"
/** Well before the sealed weeks. */
const OPEN = Date.UTC(2026, 10, 10)
/** Within them, when the pages were open to a person already. */
const SEALED = Date.UTC(2026, 11, 29)

let test: TestDatabase
let store: DocumentStore
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  seal.result = null
  vi.useRealTimers()
  await startOver(test)
  store = blobLike()
})

const features = FEATURES.map((name) =>
  name === "volatility" ? Math.tanh(Math.log(2)) : 0
)
interface Made {
  series?: string
  event: string
  closeTs: number
  result?: "yes" | "no"
  changes?: Partial<Prediction>
}

/** Writes a prediction five minutes before the close, and the result if there is one, as the minute job does. */
async function journal(made: readonly Made[]): Promise<void> {
  const waiting = memoryStore()
  const now = Math.max(...made.map(({ closeTs }) => closeTs)) + HOUR
  await recordMinute(waiting, now, {
    predictions: made.map(({ series = LEVELS, event, closeTs, changes }) =>
      prediction({
        ...{ ticker: `${event}-T1`, eventTicker: event, seriesTicker: series },
        ...{ ts: closeTs - 5 * MINUTE, closeTs, modelVersion: ENGINE_VERSION },
        ...{ market: 0.6, blended: 0.7, model: 0.8 },
        ...{ features, featureVersion: FEATURE_VERSION },
        ...changes,
      })
    ),
    outcomes: made.flatMap(({ series = LEVELS, event, closeTs, result }) =>
      result
        ? outcome({
            ...{ ticker: `${event}-T1`, eventTicker: event },
            ...{ seriesTicker: series, closeTs, result },
          })
        : []
    ),
    tierResults: [],
  })
  const copied = await flushJournal(waiting, now, () =>
    Promise.resolve(test.db)
  )
  expect(copied).toMatchObject({ status: "done", damaged: [] })
}

async function run(now: number): Promise<OddsSkillDid> {
  vi.useFakeTimers({ toFake: ["Date"], now })
  const report = await runOddsSkill({
    ...{ store, clock: systemClock, deadline: now + 800_000 },
    openDb: () => Promise.resolve(test.db),
  })
  expect(report.failed).toBeUndefined()
  return report.did
}
const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)
const saved = async (ts: number) =>
  (await skillDocument(dayOf(ts)).load(store)).value

describe("the job that scores the odds", () => {
  it("scores each whole day once, three hours after it ended", async () => {
    await journal([
      { event: "KXBTCD-A", closeTs: OPEN + 12 * HOUR, result: "yes" },
      // The last of the day closes at midnight, and the next one a day later.
      { event: "KXBTCD-B", closeTs: OPEN + DAY, result: "no" },
      { event: "KXBTCD-C", closeTs: OPEN + DAY + HOUR, result: "no" },
    ])
    const early = await run(OPEN + DAY + 2 * HOUR)
    expect(early.scored).not.toContain(dayOf(OPEN))
    const { scored, waiting } = await run(OPEN + DAY + 3 * HOUR)
    expect(scored).toEqual([dayOf(OPEN)])
    expect(waiting).toEqual([])
    const day = await saved(OPEN)
    expect(day).toMatchObject({ unsettled: 0, withoutSealed: true })
    expect(day?.sums[EVERYTHING]).toMatchObject({ events: 2, rows: 2 })
    // Twice an ordinary day is wild, and five minutes are left.
    expect(Object.keys(day?.sums ?? {})).toEqual([
      ...[EVERYTHING, "price_60_75", "time_2_5", "coin_BTC", "market_wild"],
    ])
    expect((await run(OPEN + DAY + 4 * HOUR)).scored).toEqual([])
  })

  it("waits for results, and after three days goes on without those that never came", async () => {
    await journal([
      { event: "KXBTCD-A", closeTs: OPEN + 12 * HOUR, result: "yes" },
      { event: "KXBTCD-B", closeTs: OPEN + 13 * HOUR },
    ])
    const waiting = await run(OPEN + 2 * DAY)
    expect(waiting.waiting).toEqual([dayOf(OPEN)])
    expect(await saved(OPEN)).toBeNull()
    await run(OPEN + 4 * DAY)
    expect(await saved(OPEN)).toMatchObject({
      ...{ unsettled: 1, sums: { [EVERYTHING]: { events: 1 } } },
    })
  })

  it("counts only what has odds of our own, of this version, and a real price", async () => {
    const closeTs = OPEN + 12 * HOUR
    const not = (event: string, changes: Partial<Prediction>): Made => ({
      ...{ event, closeTs, result: "yes", changes },
    })
    await journal([
      { event: "KXBTCD-A", closeTs, result: "yes" },
      not("KXBTCD-B", { model: null }),
      not("KXBTCD-C", { market: null }),
      not("KXBTCD-D", { modelVersion: "another" }),
    ])
    await run(OPEN + 2 * DAY)
    expect((await saved(OPEN))?.sums[EVERYTHING]?.events).toBe(1)
  })

  it("knows the coin of every series, also of hourly levels of another coin", async () => {
    await journal([
      {
        ...{ series: "KXETHD", event: "KXETHD-A", closeTs: OPEN + HOUR },
        result: "yes",
      },
      {
        ...{ series: "KXSOL15M", event: "KXSOL15M-A", closeTs: OPEN + HOUR },
        result: "no",
      },
    ])
    await run(OPEN + 2 * DAY)
    expect((await saved(OPEN))?.sums).toMatchObject({
      ...{ coin_ETH: { events: 1 }, coin_SOL: { events: 1 } },
    })
  })

  it("leaves out the contracts of the January test, also on days that a person may see", async () => {
    await journal([
      {
        ...{ series: WINDOWS, event: "KXBTC15M-A", closeTs: SEALED + HOUR },
        result: "yes",
      },
      // No result: it does not hold the day up, and it is not counted either.
      { series: WINDOWS, event: "KXBTC15M-B", closeTs: SEALED + 2 * HOUR },
      { event: "KXBTCD-A", closeTs: SEALED + HOUR, result: "no" },
    ])
    await run(SEALED + 2 * DAY)
    const day = await saved(SEALED)
    expect(day).toMatchObject({ unsettled: 0, withoutSealed: true })
    expect(day?.sums[EVERYTHING]?.events).toBe(1)
    expect(JSON.stringify(day)).not.toContain("KXBTC15M")
    // Whoever shows the numbers can say so.
    const shown = (ts: number) => readSkill(store, ts)
    expect((await shown(SEALED + 2 * DAY)).sealedAfter).toBe(SEALED_AFTER)

    // Once the result of the test is recorded, the day is made again with them.
    seal.result = "made up"
    expect((await run(SEALED + 2 * DAY)).waiting).toEqual([dayOf(SEALED)])
    await run(SEALED + 4 * DAY)
    expect(await saved(SEALED)).toMatchObject({
      ...{ unsettled: 1, withoutSealed: false },
      sums: { [EVERYTHING]: { events: 2 } },
    })
    expect((await shown(SEALED + 4 * DAY)).sealedAfter).toBeNull()
  })

  it("says what it lacks, and reads nothing without file storage", async () => {
    const tools = { clock: systemClock, deadline: Date.now() + 800_000 }
    const openDb = vi.fn(() => Promise.resolve(null))
    const memory = await runOddsSkill({
      ...{ ...tools, store: memoryStore(), openDb },
    })
    expect(memory.did.state).toBe("no_file_storage")
    expect(openDb).not.toHaveBeenCalled()
    const none = await runOddsSkill({ ...tools, store, openDb })
    expect(none).toMatchObject({ did: { state: "no_database" } })
    expect(none.missing).toEqual(["database"])
  })

  it("goes on in the next run when the time is up, and says when the database does not answer", async () => {
    const tools = { store, clock: systemClock }
    const late = await runOddsSkill({
      ...{ ...tools, deadline: Date.now() },
      openDb: () => Promise.resolve(test.db),
    })
    expect(late).toMatchObject({ did: { state: "behind", scored: [] } })
    const broken = await runOddsSkill({
      ...{ ...tools, deadline: Date.now() + 800_000 },
      openDb: () => Promise.reject(new Error("No answer.")),
    })
    expect(broken.failed).toMatch(/^The odds could not be scored\./)
  })
})

describe("what the pages read", () => {
  it("is the newest whole days together, by all 21 slices", async () => {
    await journal(
      [0, 1, 2].map((n) => ({
        ...{ event: `KXBTCD-${n}`, closeTs: OPEN + n * DAY + HOUR },
        result: "yes" as const,
      }))
    )
    const now = OPEN + 4 * DAY
    await run(now)
    const skill = await readSkill(store, now)
    expect(skill).toMatchObject({
      // These days are from before the seal, so nothing is missing from them.
      ...{ version: ENGINE_VERSION, unsettled: 0, sealedAfter: null },
      days: { from: dayOf(OPEN), to: dayOf(OPEN + 2 * DAY), count: 3 },
    })
    expect(skill.lines).toHaveLength(22)
    expect(skill.lines[0]).toMatchObject({ id: EVERYTHING, days: 3, events: 3 })
    // Later the days have gone by.
    const later = await readSkill(store, now + SKILL_DAYS * DAY)
    expect(later.days).toBeNull()
    expect(later.lines[0]?.verdict).toBe("no_results")
  })
})
