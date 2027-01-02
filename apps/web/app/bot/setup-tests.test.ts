import type { RunMoney } from "@ktrader/core/account"
import { BEST_SETUPS } from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { DOLLAR } from "@ktrader/core/units"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { memoryStore, updateDocument } from "@ktrader/db"
import { keyOfSet, SCORED_SETS } from "@ktrader/live/jobs/score-sets"
import {
  SET_SCORING,
  type SetScore,
  setScoresDocument,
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
const ofSet = (end: number): SetScore => ({
  ...{
    testedTs: THROUGH,
    scoring: SET_SCORING,
    from: FROM,
    through: THROUGH,
    days: 61,
  },
  parts: [{ hash: "a", series: "KXBTC15M", share: 0.5 }],
  versions: { "btc-15m": "1" },
  account: money(end),
})

const writeSets = (
  store: DocumentStore,
  sets: Record<string, SetScore>
): Promise<unknown> =>
  updateDocument(store, setScoresDocument(OWNER), () => ({ sets }))

const read = (store: DocumentStore) =>
  readSetupTests({ store, viewer: OWNER, caller: "person" })

afterEach(() => void vi.restoreAllMocks())

describe("the nightly tests of our setups", () => {
  it("are found for every setup of the card under the name that its plan gives it", async () => {
    const store = memoryStore()
    // As the job writes them: a line for each setup, and more for what older engines trade of it.
    await writeSets(
      store,
      Object.fromEntries(
        SCORED_SETS.map((set, at) => [keyOfSet(set), ofSet(200 + at)])
      )
    )
    const tests = await read(store)
    // The page of the bot with real money reads the same ones.
    const real: BotOwner = { ...OWNER, side: "real" }
    expect(
      await readSetupTests({ store, viewer: real, caller: "person" })
    ).toEqual(tests)
    expect(
      BEST_SETUPS.map((setup) => tests?.[planOfSetup(setup, NEWEST)?.key ?? ""])
    ).toEqual(
      BEST_SETUPS.map((_, at) => ({
        days: 61,
        from: FROM,
        through: THROUGH,
        account: money(200 + at),
      }))
    )
  })

  it("have a line for what each older bot can trade of a setup", () => {
    const keys = SCORED_SETS.map(keyOfSet)
    const older = Array.from({ length: ENGINE_VERSION }, (_, engine) => ({
      ...NEWEST,
      engine,
    }))
    const plans = [BEFORE, ...older].map((bot) =>
      BEST_SETUPS.flatMap((setup) => planOfSetup(setup, bot) ?? [])
    )
    // Every bot is offered something, and an old one trades an older version of it.
    expect(plans[0]?.map(({ better }) => better.length)).toEqual([1])
    for (const { key } of plans.flat()) expect(keys).toContain(key)
  })

  it("say from when on a strategy was in the test, when its data begins later", async () => {
    const store = memoryStore()
    const joined = [null, FROM + 5 * 86_400_000]
    await writeSets(store, { a: { ...ofSet(200), joined } })
    expect(await read(store)).toMatchObject({ a: { days: 61, joined } })
  })

  it("say why a setup cannot be tested", async () => {
    const store = memoryStore()
    const problem = "On Ethereum: no day has our odds."
    const { parts, versions } = ofSet(0)
    await writeSets(store, {
      a: { parts, versions, testedTs: THROUGH, scoring: SET_SCORING, problem },
    })
    expect(await read(store)).toEqual({ a: { problem } })
  })

  it("are missing for a setup that was tested by another way of scoring, until the job is back at it", async () => {
    const store = memoryStore()
    const old = { ...ofSet(300), scoring: SET_SCORING - 1 }
    await writeSets(store, { a: old, b: ofSet(200) })
    expect(Object.keys((await read(store)) ?? {})).toEqual(["b"])
  })

  it("are none before the first night and of a damaged document", async () => {
    const store = memoryStore()
    expect(await read(store)).toEqual({})
    await store.write("strategies/owner/scores/sets.json", "{")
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
