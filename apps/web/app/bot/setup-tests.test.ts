import type { RunMoney } from "@ktrader/core/account"
import {
  BEST_SETUPS,
  BEST_VERSIONS,
  findVersion,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { DOLLAR } from "@ktrader/core/units"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { memoryStore, updateDocument } from "@ktrader/db"
import { keyOfSet, SCORED_SETS } from "@ktrader/live/jobs/score-sets"
import {
  scoresDocument,
  type SetScore,
  setScoresDocument,
  type StrategyScore,
} from "@ktrader/live/scores"
import { afterEach, describe, expect, it, vi } from "vitest"

import { readSetupTests } from "./setup-tests"
import { planOfSetup } from "./setups"
import type { BotOwner } from "./side"

const OWNER: Viewer = { userId: "owner", role: "owner" }
const FROM = Date.UTC(2026, 9, 29)
const THROUGH = Date.UTC(2026, 11, 29)
const NEWEST = { engine: ENGINE_VERSION, sets: true, grows: true }
/** Of a bot from before nightly numbers and several strategies. */
const BEFORE = { engine: undefined, sets: undefined, grows: undefined }

/** Made-up money. `end` tells one test from another. */
const money = (end: number): RunMoney => ({
  start: 100 * DOLLAR,
  end: end * DOLLAR,
  days: 61,
  kScores: null,
})
const BASE = { testedTs: THROUGH, scoring: 1, from: FROM, through: THROUGH }

const ofSet = (end: number): SetScore => ({
  ...BASE,
  parts: [{ hash: "a", series: "KXBTC15M", share: 0.5 }],
  versions: { "btc-15m": "1" },
  days: 61,
  account: money(end),
})
const ofStrategy = (hash: string, account?: RunMoney): StrategyScore => ({
  ...BASE,
  parts: [{ hash, share: 1 }],
  version: "1",
  days: 61,
  stats: {
    ...{ trades: 40, markets: 38, days: 61, net: 90, margin: 110, t: 1.4 },
    ...{ winRate: 0.62, avgPaid: 5_900, pnl: 3_600_000, fees: 4 * DOLLAR },
    ...{ maxDrawdown: 9 * DOLLAR, worstDay: -5 * DOLLAR, bestDay: 6 * DOLLAR },
  },
  verdict: "could_be_luck",
  ...(account && { account }),
})

const hashOf = (id = ""): string => {
  const version = findVersion(id)
  if (!version) throw new Error(`The catalog has no ${id}.`)
  return version.hash
}

const writeSets = (
  store: DocumentStore,
  sets: Record<string, SetScore>
): Promise<unknown> =>
  updateDocument(store, setScoresDocument(OWNER), () => ({ sets }))
const writeStrategies = (
  store: DocumentStore,
  strategies: Record<string, StrategyScore>
): Promise<unknown> =>
  updateDocument(store, scoresDocument(OWNER, "btc-15m"), () => ({
    strategies,
  }))

const read = (store: DocumentStore) => readSetupTests({ store, viewer: OWNER })

afterEach(() => void vi.restoreAllMocks())

describe("the nightly tests of our setups", () => {
  it("are found for every setup of the card under the name that its plan gives it", async () => {
    const store = memoryStore()
    // As the job writes them: a line for each set, and one for the strategy that trades alone.
    await writeSets(
      store,
      Object.fromEntries(
        SCORED_SETS.map((set, at) => [keyOfSet(set), ofSet(200 + at)])
      )
    )
    const alone = hashOf(BEST_VERSIONS[0])
    await writeStrategies(store, { [alone]: ofStrategy(alone, money(300)) })
    const tests = await read(store)
    // The page of the bot with real money reads the same ones.
    const real: BotOwner = { ...OWNER, side: "real" }
    expect(await readSetupTests({ store, viewer: real })).toEqual(tests)
    expect(
      BEST_SETUPS.map((setup) => tests?.[planOfSetup(setup, NEWEST)?.key ?? ""])
    ).toEqual(
      [200, 201, 300].map((end) => ({
        days: 61,
        from: FROM,
        through: THROUGH,
        account: money(end),
      }))
    )
  })

  it("are there for the version that an older bot trades alone", async () => {
    const store = memoryStore()
    const [setup] = BEST_SETUPS.slice(-1)
    const plan = setup && planOfSetup(setup, BEFORE)
    if (!plan) throw new Error("An older bot trades one of its versions.")
    expect(plan.better).toHaveLength(1)
    const older = BEST_VERSIONS.map(hashOf).find((hash) =>
      plan.key.startsWith(hash)
    )
    if (!older) throw new Error("The key names the version.")
    await writeStrategies(store, { [older]: ofStrategy(older, money(250)) })
    expect(await read(store)).toEqual({
      [plan.key]: {
        days: 61,
        from: FROM,
        through: THROUGH,
        account: money(250),
      },
    })
  })

  it("say why a setup cannot be tested", async () => {
    const store = memoryStore()
    const problem = "On Ethereum: no day has our odds."
    const { parts, versions } = ofSet(0)
    await writeSets(store, {
      a: { parts, versions, testedTs: THROUGH, scoring: 1, problem },
    })
    expect(await read(store)).toEqual({ a: { problem } })
  })

  it("are none before the first night, of a damaged document, and of a test that says nothing of money", async () => {
    const store = memoryStore()
    expect(await read(store)).toEqual({})
    await store.write("strategies/owner/scores/sets.json", "{")
    const alone = hashOf(BEST_VERSIONS[0])
    await writeStrategies(store, { [alone]: ofStrategy(alone) })
    expect(await read(store)).toEqual({})
  })

  it("are null when storage does not answer, and the log says so", async () => {
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined)
    const store: DocumentStore = {
      ...memoryStore(),
      read: () => Promise.reject(new Error("Storage is away.")),
    }
    expect(await read(store)).toBeNull()
    expect(logged).toHaveBeenCalledOnce()
    expect(String(logged.mock.calls[0]?.[0])).toContain(
      "reading the nightly tests of our setups"
    )
  })
})
