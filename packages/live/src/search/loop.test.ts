import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import type { Lane, SearchPlan } from "@ktrader/core/search/plan"
import { HOLD } from "@ktrader/core/search/rule"
import { TIERS_VERSION } from "@ktrader/core/search/tiers"
import type { DocumentStore } from "@ktrader/db"
import {
  listExperiments,
  memoryStore,
  NO_EXPERIMENT_REGISTRY,
  publishDataset,
  saveShard,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase, startOver } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { Clock } from "../clock"
import { takeLease } from "../jobs/lease"
import { blobLike } from "../jobs/testing/market"
import { OWNER } from "../jobs/testing/scores"
import { loopProblem, runSearch, SEARCH_LEASE } from "./loop"
import {
  FIRST_SETTINGS,
  HASH_LENGTH,
  scoredDocument,
  settingsDocument,
  stateDocument,
} from "./records"
import type { SearchProof, SearchSettings, SearchState } from "./records"
import { changeSettings, readPlan } from "./settings"
import { readSearch } from "./summary"

vi.setConfig({ testTimeout: 120_000 })

const SECOND = 1_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const FIRST = Date.UTC(2026, 3, 6)
const SEARCH_DAYS = 30
const DAYS = 52
const NOW = Date.UTC(2027, 0, 4)

const axis = (variable: string, lookback = 0) => ({
  variable,
  lookback,
  transform: { kind: "now" as const },
})
const lane = (id: string, variable: string): Lane => ({
  id,
  words: "Prices and time.",
  base: [],
  axes: [axis("price@1"), axis(variable)],
  depth: 2,
  triples: 0,
  ways: [{ order: { kind: "take" }, exit: { ...HOLD, stop: 20 }, most: 1 }],
  waysFor: 5,
  perRound: 60,
})
const plan: SearchPlan = {
  ...{ id: "made-up", version: 1, seed: 9, dataset: "btc-15m" },
  search: { from: FIRST, to: FIRST + SEARCH_DAYS * DAY },
  check: { from: FIRST + SEARCH_DAYS * DAY, to: FIRST + DAYS * DAY },
  quantiles: [0.25, 0.5, 0.75],
  lanes: [lane("time", "minutes-left@1"), lane("spread", "spread@1")],
  known: [],
}
const proof: SearchProof = {
  ...{ tiers: TIERS_VERSION, plan: "made-up@1" },
  ...{ parityRules: 24, parityOff: 0 },
  ...{ emptyRounds: 100, emptyPassed: 2, plantedRounds: 10, plantedFound: 8 },
}
const settings: SearchSettings = {
  ...FIRST_SETTINGS,
  ...{ isOn: true, plan, proof, ts: NOW, by: "test", why: "A test." },
}

/** A clock on which every look at it takes `tick`, and every wait its time without anybody waiting. */
function clockAt(start: number, tick = 0): Clock & { at: number } {
  const clock = {
    at: start,
    now: () => (clock.at += tick),
    every: () => () => undefined,
    after(ms: number, run: () => void) {
      // The end of the run is a timer too, and nothing here runs that long.
      if (ms > 60 * SECOND) return () => undefined
      clock.at += ms
      const timer = setImmediate(run)
      return () => clearImmediate(timer)
    },
  }
  return clock
}

let database: TestDatabase
beforeAll(async () => {
  database = await openTestDatabase()
  await ensureSchema(database.db)
})
afterAll(() => database.close())
beforeEach(() => startOver(database))

const days = bitcoinDays({ seed: 21, days: DAYS, firstDay: FIRST })
async function storeWithDays(
  wish: SearchSettings = settings
): Promise<DocumentStore> {
  const store = blobLike()
  await saveDays(store, "btc-15m")
  await settingsDocument.replace(store, wish, null)
  return store
}
async function saveDays(store: DocumentStore, id: string): Promise<void> {
  const shards = []
  for (const { windows } of days)
    shards.push(await saveShard(store, id, windows))
  await publishDataset(
    store,
    {
      ...{ id, title: id, kind: "updown", stepMs: 60_000 },
      ...{ lockedFrom: Date.UTC(2026, 10, 30), source: "Made up for a test." },
    },
    shards
  )
}

const run = (store: DocumentStore, clock: Clock, seconds = 800) =>
  runSearch({
    ...{ store, clock, viewer: OWNER },
    openDb: () => Promise.resolve(database.db),
    deadline: clock.now() + seconds * SECOND,
  })
const stateOf = async (store: DocumentStore): Promise<SearchState> => {
  const { value } = await stateDocument.load(store)
  if (!value) throw new Error("The loop has no state.")
  return value
}
const experiments = async () => {
  const page = await listExperiments(database.db, OWNER, {
    subject: "strategy-search",
    limit: 50,
  })
  if (page === NO_EXPERIMENT_REGISTRY) throw new Error("No registry.")
  return page.rows
}
const hashesOf = async (store: DocumentStore): Promise<string[]> => {
  const { parts } = await stateOf(store)
  const all: string[] = []
  for (let part = 0; part < parts; part++) {
    const { value } = await scoredDocument(part).load(store)
    for (let at = 0; at < (value?.hashes.length ?? 0); at += HASH_LENGTH)
      all.push(value?.hashes.slice(at, at + HASH_LENGTH) ?? "")
  }
  return all
}

describe("the loop of the search", () => {
  it("does nothing until somebody turns it on", async () => {
    const store = await storeWithDays({ ...settings, isOn: false })
    const report = await run(store, clockAt(NOW))
    expect(report.did).toMatchObject({ state: "off", scored: 0 })
    expect((await stateDocument.load(store)).value).toBeNull()
    expect(await experiments()).toEqual([])
  })

  it("registers a round before it scores, counts every rule, and records what came of it", async () => {
    const store = await storeWithDays()
    const report = await run(store, clockAt(NOW))
    expect(report.failed).toBeUndefined()
    const state = await stateOf(store)
    expect(state.round).toBeNull()
    expect(state.rounds).toHaveLength(1)
    const [note] = state.rounds
    expect(note).toMatchObject({ number: 1, plan: "made-up@1", lane: "time" })
    expect(note?.scored).toBeGreaterThanOrEqual(50)
    expect(state.totals.scored).toBe(note?.scored)
    const hashes = await hashesOf(store)
    expect(hashes).toHaveLength(note?.scored ?? 0)
    expect(new Set(hashes).size).toBe(hashes.length)
    const [experiment] = await experiments()
    expect(experiment).toMatchObject({
      id: "strategy-search-round-1",
      status: "done",
      data: { source: "btc-15m", from: "2026-04-06", to: "2026-05-27" },
    })
    expect(experiment?.result).toContain(
      `of ${note?.scored.toString() ?? ""} passed`
    )
  })

  it("comes to the same when it is stopped again and again", async () => {
    const whole = await storeWithDays()
    await run(whole, clockAt(NOW))
    await startOver(database)
    const broken = await storeWithDays()
    // So slow that a run ends after a part of the round.
    const clock = clockAt(NOW, 400)
    let runs = 0
    do {
      await run(broken, clock, 75)
      runs++
    } while ((await stateOf(broken)).rounds.length === 0 && runs < 60)
    expect(runs).toBeGreaterThan(2)
    const [a, b] = [await stateOf(whole), await stateOf(broken)]
    const numbers = ({ rounds: [note], totals, coverage }: SearchState) => ({
      totals,
      coverage,
      note: note && { ...note, startedTs: 0, endedTs: 0 },
    })
    expect(numbers(b)).toEqual(numbers(a))
    expect((await hashesOf(broken)).toSorted()).toEqual(
      (await hashesOf(whole)).toSorted()
    )
    expect(await experiments()).toHaveLength(1)
  })

  it("waits for its hour, takes the lanes in turn, and then says that it has nothing left", async () => {
    const store = await storeWithDays()
    const clock = clockAt(NOW)
    await run(store, clock)
    const second = await run(store, clock)
    expect(second.did.state).toBe("waiting")
    expect(second.left).toBe("It waits for the time of the next round.")
    const lanes: string[] = []
    let last = ""
    for (let day = 1; day <= 12 && !last.startsWith("Every lane"); day++) {
      clock.at = NOW + day * 25 * HOUR
      last = (await run(store, clock)).left ?? ""
    }
    const state = await stateOf(store)
    lanes.push(...state.rounds.map(({ lane: id }) => id))
    expect(lanes.slice(0, 2)).toEqual(["time", "spread"])
    expect(last).toContain("Every lane is through")
    expect(state.waitsFor).toBe(last)
    const scored = state.totals.scored
    const again = await run(store, clock)
    expect(again.did).toMatchObject({ state: "waiting", scored: 0 })
    expect((await stateOf(store)).totals.scored).toBe(scored)
    // A rule that is in both lanes was scored once.
    const hashes = await hashesOf(store)
    expect(new Set(hashes).size).toBe(hashes.length)
  })

  it("scores the same rules anew on another series, and counts them as more tries", async () => {
    const store = await storeWithDays()
    await saveDays(store, "eth-15m")
    const clock = clockAt(NOW)
    await run(store, clock)
    const other = { ...plan, id: "made-up-eth", dataset: "eth-15m" }
    const refused = await changeSettings(
      store,
      {
        ...{ plan: other, proof: { ...proof, plan: "made-up-eth@1" } },
        ...{ by: "test", why: "Another series." },
      },
      clock.at
    )
    expect(refused).toBeNull()
    clock.at = NOW + 25 * HOUR
    expect((await run(store, clock)).failed).toBeUndefined()
    const { rounds, totals } = await stateOf(store)
    const [bitcoin, ether] = rounds
    expect(bitcoin?.scored).toBeGreaterThan(0)
    expect(ether?.scored).toBe(bitcoin?.scored)
    expect(ether?.copies).toBe(bitcoin?.copies)
    expect(totals.scored).toBe(2 * (bitcoin?.scored ?? 0))
    expect(ether?.bar).toBeGreaterThan(bitcoin?.bar ?? Infinity)
  })

  it("never runs twice at once", async () => {
    const store = await storeWithDays()
    const clock = clockAt(NOW)
    const lease = await takeLease(store, SEARCH_LEASE, NOW, NOW + HOUR)
    expect(lease).not.toBeNull()
    const report = await run(store, clock)
    expect(report.did).toMatchObject({ state: "busy", scored: 0 })
  })

  it("stops for the day at its limit, and keeps its place when it is turned off", async () => {
    const store = await storeWithDays({ ...settings, minutesADay: 0.1 })
    const clock = clockAt(NOW, 400)
    await run(store, clock)
    const later = await run(store, clock)
    expect(later.left).toBe("It has computed for as long as it may today.")
    const { round, nextTs } = await stateOf(store)
    expect(round).not.toBeNull()
    expect(nextTs).toBe((Math.floor(NOW / DAY) + 1) * DAY)
    await changeSettings(
      store,
      { isOn: false, by: "test", why: "Enough." },
      clock.at
    )
    clock.at = NOW + DAY
    expect((await run(store, clock)).did.state).toBe("off")
    expect((await stateOf(store)).round).toEqual(round)
    expect((await readSearch(store, clock.at)).round?.number).toBe(1)
  })

  it("begins no round that it cannot register", async () => {
    const store = await storeWithDays()
    const clock = clockAt(NOW)
    const report = await runSearch({
      ...{ store, clock, viewer: OWNER, deadline: NOW + 800 * SECOND },
      openDb: () => Promise.resolve(null),
    })
    expect(report.left).toMatch(/registry/)
    expect((await stateOf(store)).totals.scored).toBe(0)
  })

  it("stands still when its state is damaged, instead of counting from zero", async () => {
    const store = await storeWithDays()
    await store.compareAndSwap(
      "search/state.json",
      new TextEncoder().encode("{}"),
      null
    )
    const report = await run(store, clockAt(NOW))
    expect(report.failed).toMatch(/cannot be read/)
  })

  it("needs a store that lasts", async () => {
    const report = await run(memoryStore(), clockAt(NOW))
    expect(report.did.state).toBe("no_file_storage")
  })
})

describe("what has to hold before it may run", () => {
  const problem = (change: Partial<SearchProof>): string | null =>
    loopProblem({ plan, proof: { ...proof, ...change } })

  it("is a proof about this very plan and these bars", () => {
    expect(problem({})).toBeNull()
    expect(loopProblem({ plan, proof: null })).toMatch(/Nobody has shown/)
    expect(problem({ plan: "made-up@2" })).toMatch(/another plan/)
    expect(problem({ tiers: TIERS_VERSION + 1 })).toMatch(/other bars/)
    expect(problem({ parityOff: 1 })).toMatch(/backtest/)
    expect(problem({ parityRules: 19 })).toMatch(/twenty/)
    expect(problem({ emptyRounds: 99 })).toMatch(/100/)
    expect(problem({ emptyPassed: 6 })).toMatch(/level/)
    expect(problem({ plantedFound: 0 })).toMatch(/planted/)
  })

  it("is refused by the change too, and turning it off is not", async () => {
    const store = blobLike()
    const wish = { by: "test", why: "A test." }
    expect(await changeSettings(store, { ...wish, isOn: true }, NOW)).toBe(
      "It has no plan."
    )
    expect((await settingsDocument.load(store)).value).toBeNull()
    expect(
      await changeSettings(store, { ...wish, isOn: true, plan, proof }, NOW)
    ).toBeNull()
    expect(
      await changeSettings(store, { ...wish, isOn: false }, NOW)
    ).toBeNull()
    const read = await readSearch(store, NOW)
    expect(read).toMatchObject({ isOn: false, problem: null, why: "A test." })
  })

  it("is a plan whose name stands for what it says", async () => {
    const store = blobLike()
    const wish = { by: "test", why: "A test." }
    const other = { ...plan, seed: 10 }
    expect(await changeSettings(store, { ...wish, plan }, NOW)).toBeNull()
    expect(await changeSettings(store, { ...wish, plan }, NOW)).toBeNull()
    expect(await changeSettings(store, { ...wish, plan: other }, NOW)).toMatch(
      /made-up@1 is there already/
    )
    expect(
      await changeSettings(
        store,
        { ...wish, plan: { ...other, version: 2 } },
        NOW
      )
    ).toBeNull()
  })

  it("is a plan that keeps to the open days and can be read", () => {
    expect(readPlan(JSON.stringify(plan))).toEqual(plan)
    expect(readPlan("no json")).toMatch(/cannot be read/)
    expect(readPlan("{}")).toMatch(/There is no dataset/)
    const locked = {
      ...plan,
      check: { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 11, 7) },
    }
    expect(readPlan(JSON.stringify(locked))).toMatch(/locked/)
  })
})
