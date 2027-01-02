/**
 * Sharing strategies from both sides, over the database and the documents of three tenants: the
 * super user, Anna and Bert. Every name is invented. `apps/bot/src/member-process.test.ts` has what
 * the bot of a user does when sharing ends.
 */
import { CAPABILITIES } from "@ktrader/capabilities/registry"
import type { Rule } from "@ktrader/core"
import { rulesOf } from "@ktrader/core/plan-legs"
import {
  bodyHash,
  STRATEGIES,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { DOLLAR } from "@ktrader/core/units"
import type * as Db from "@ktrader/db"
import { changeBotControl, readBotControl, writeBotStatus } from "@ktrader/db"
import { saveRule } from "@ktrader/db/personal"
import {
  type OfferResults,
  ownVersionId,
  saveOfferResults,
} from "@ktrader/db/strategy-offers"
import { withOperator } from "@ktrader/db/tenancy"
import {
  deployAndSignIn,
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { SharedStartAsked, SharingAsked } from "../../lib/sharing/api"
import { findPage } from "../../lib/settings/registry"
import { storageOf } from "../storage"
import { invokeWithWhy } from "../testing/invoke"
import {
  ANNA,
  BERT,
  fillTenants,
  type Person,
  THE_OWNER,
  watchedStore,
} from "../testing/tenants"
import { botStatus, NOW, testTools } from "../testing/tools"

import {
  planSharedStart,
  readShared,
  sharedIdOf,
  startShared,
  stopShared,
} from "./member"
import {
  changeSharing,
  readSharing,
  refreshSharedResults,
  type SharingTools,
} from "./owner"

const { world } = vi.hoisted(() => ({
  world: {
    db: null as Db.Db | null,
    store: null as Db.DocumentStore | null,
  },
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getDb: () => Promise.resolve(world.db),
  getDocuments: () => world.store,
}))
vi.mock("next/cache", () => ({
  cacheLife: () => undefined,
  cacheTag: () => undefined,
}))

let test: TestDatabase
let watched: ReturnType<typeof watchedStore>
beforeAll(async () => {
  test = await openTestDatabase()
  await signInAsOwner(test)
  // As in production: row-level security holds for the login.
  await deployAndSignIn(test, "ktrader_runtime, made after accounts")
  world.db = test.db
  world.store = watchedStore().store
  await fillTenants(test.db, world.store)
})
afterAll(() => test.close())
beforeEach(async () => {
  // Nobody has a bot or a started strategy yet, and nothing is shared.
  watched = watchedStore()
  world.store = watched.store
  const { offers } = await shared()
  for (const strategy of offers) await share({ strategy, isForAll: false })
})

/** Two versions of one strategy of the catalog. */
const [OLD, NEW] = ((): [string, string] => {
  const two = STRATEGIES.find(({ versions }) => versions.length > 1)?.versions
  const [first, second] = STRATEGY_VERSIONS.filter(({ id }) =>
    two?.some((one) => one.id === id)
  )
  if (!first || !second) throw new Error("No strategy has two versions.")
  return [first.id, second.id]
})()
const ruleOf = (id: string): Rule => {
  const found = STRATEGY_VERSIONS.find((one) => one.id === id)
  if (!found) throw new Error(`There is no ${id}.`)
  return found.rule
}

const owners = (person: Person = THE_OWNER): SharingTools => {
  const { viewer } = person
  const storage = storageOf(viewer)
  const tools = testTools(viewer, storage.openDb)
  const bot = async (side: "paper" | "real") => ({
    ...(await tools.bot(side)),
    store: storage.store,
    caller: "person" as const,
  })
  return {
    ...{ viewer, openDb: storage.openDb, now: () => NOW },
    bots: async () => ({ paper: await bot("paper"), real: await bot("real") }),
  }
}
const users = ({ viewer }: Person) => ({
  ...{ viewer, store: storageOf(viewer).store, now: () => NOW },
})
const share = (asked: Partial<SharingAsked> & { strategy: string }) =>
  changeSharing(owners(), {
    ...{ isForAll: false, users: [] },
    ...{ name: "Calm river", explanation: "It waits for a steady price." },
    ...asked,
  })
const idOf = ({ viewer }: Person): string => viewer.userId
const shown = async () => {
  const read = await readSharing(owners())
  if (!read.ok) throw new Error(read.refusal.error)
  return read.value
}
const shared = async () => ({
  offers: (await shown()).rows
    .filter(({ offer }) => offer && (offer.isForAll || offer.users.length > 0))
    .map(({ strategy }) => strategy),
})
const seenBy = async (person: Person) => {
  const read = await readShared(users(person))
  if (!read.ok) throw new Error(read.refusal.error)
  return read.value
}
const namesSeenBy = async (person: Person): Promise<string[]> =>
  (await seenBy(person)).strategies.map(({ name }) => name)
/** The process that runs the bot of this user says that it is there. */
const botRuns = ({ viewer }: Person, more: object = {}) =>
  writeBotStatus(
    storageOf(viewer).store,
    { ...viewer, side: "paper" },
    { ...botStatus("paper"), ...more }
  )
const controlOf = async ({ viewer }: Person, side: "paper" | "real") =>
  (await readBotControl(storageOf(viewer).store, { ...viewer, side })).control
const start = (person: Person, versionId: string, more: object = {}) =>
  startShared(users(person), {
    id: sharedIdOf(person.viewer, versionId),
    ...{ money: "paper", mostToLose: 20, confirms: false },
    ...more,
  })

describe("at the start", () => {
  it("nothing is shared, and every version and saved rule is there to share", async () => {
    const { rows, users: everybody } = await shown()
    for (const { id } of STRATEGY_VERSIONS)
      expect(rows.map(({ strategy }) => strategy)).toContain(id)
    expect(rows.every(({ offer }) => !offer?.isForAll)).toBe(true)
    expect(rows.flatMap(({ offer }) => offer?.users ?? [])).toEqual([])
    expect(everybody.map(({ userId }) => userId).sort()).toEqual(
      [ANNA, BERT].map(idOf).sort()
    )
    for (const person of [ANNA, BERT])
      expect(await seenBy(person)).toMatchObject({ strategies: [], bot: null })
  })

  it("says of each strategy what is missing", async () => {
    for (const { scores, unscored, results } of (await shown()).rows) {
      if (scores === null) expect(unscored).not.toBe("")
      expect(results.test.sure).toBe("none")
    }
  })
})

describe("sharing", () => {
  it("with one user shows it to nobody else", async () => {
    expect(await share({ strategy: OLD, users: [idOf(ANNA)] })).toMatchObject({
      ok: true,
      value: expect.stringContaining("First zzanna Last zzanna") as string,
    })
    expect(await namesSeenBy(ANNA)).toEqual(["Calm river"])
    expect(await namesSeenBy(BERT)).toEqual([])
  })

  it("with all leaves a newer version and a changed rule off", async () => {
    await share({ strategy: OLD, isForAll: true })
    expect(await namesSeenBy(BERT)).toEqual(["Calm river"])
    expect(await shared()).toEqual({ offers: [OLD] })
    expect((await shown()).rows.find((row) => row.strategy === NEW)).toEqual(
      expect.objectContaining({ offer: null })
    )
  })

  it("takes a saved rule, and a change to it is another strategy", async () => {
    const db = await storageOf(THE_OWNER.viewer).openDb()
    if (!db) throw new Error("No database.")
    const save = (next: Rule) =>
      saveRule(
        db,
        THE_OWNER.viewer,
        { id: "mine", name: "Mine", rule: next },
        NOW
      )
    await save(ruleOf(OLD))
    const strategy = ownVersionId(ruleOf(OLD))
    expect((await share({ strategy, isForAll: true })).ok).toBe(true)
    expect(await namesSeenBy(ANNA)).toEqual(["Calm river"])
    await save(ruleOf(NEW))
    const { rows } = await shown()
    expect(
      rows.find((row) => row.strategy === ownVersionId(ruleOf(NEW)))?.offer
    ).toBeNull()
    // What was shared stays what it was, and can still be ended.
    expect(rows.find((row) => row.strategy === strategy)).toMatchObject({
      offer: { isForAll: true },
    })
  })

  it("needs a name and an explanation, a strategy and users that exist", async () => {
    const status = async (asked: Parameters<typeof share>[0]) => {
      const answer = await share(asked)
      return answer.ok ? 200 : answer.status
    }
    expect(await status({ strategy: NEW, isForAll: true, name: " " })).toBe(400)
    expect(await status({ strategy: "calm-river@1", isForAll: true })).toBe(404)
    expect(await status({ strategy: OLD, users: ["user-nobody"] })).toBe(404)
    expect(await status({ strategy: OLD, users: [idOf(THE_OWNER)] })).toBe(404)
    expect(await shared()).toEqual({ offers: [] })
  })

  it("is the super user's alone", async () => {
    const asked = { strategy: OLD, isForAll: true, users: [] }
    for (const answer of [
      await changeSharing(owners(ANNA), asked),
      await readSharing(owners(ANNA)),
    ])
      expect(answer).toMatchObject({ ok: false, status: 403 })
    await expect(refreshSharedResults(owners(ANNA))).rejects.toThrow(
      "super user"
    )
    expect(findPage("sharing")?.sections[0]?.fields[0]?.needs).toBe("system")
  })

  it("writes down what it made, for those who may read it", async () => {
    await share({ strategy: OLD, users: [idOf(ANNA)] })
    await refreshSharedResults(owners())
    const [one] = (await seenBy(ANNA)).strategies
    expect(one?.results).toMatchObject({
      asOfTs: NOW,
      test: { trades: 0, sure: "none", onTen: null },
    })
  })
})

describe("what is written down of the results", () => {
  const made = { trades: 140, days: 30, paid: 7_000, net: 121, margin: 95 }
  const known: OfferResults = {
    ...{ asOfTs: NOW - 1, contracts: "Bitcoin" },
    ...{ test: made, paper: made, real: null },
  }
  const write = (results: OfferResults) =>
    withOperator(
      { operatorId: "owner" },
      "test",
      (scope) => saveOfferResults(scope, new Map([[OLD, results]])),
      test.db
    )
  const readByAnna = async () => (await seenBy(ANNA)).strategies[0]?.results
  beforeEach(async () => {
    await share({ strategy: OLD, users: [idOf(ANNA)] })
    await write(known)
  })

  it("stays while the database or the store does not answer", async () => {
    const down = () => Promise.reject(new Error("No answer."))
    const tools = owners()
    const broken: SharingTools = {
      ...tools,
      async bots() {
        const { paper, real } = await tools.bots()
        return { paper: { ...paper, openDb: down }, real }
      },
    }
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await refreshSharedResults(broken)
    expect(await readByAnna()).toMatchObject({
      ...{ asOfTs: NOW - 1, paper: { trades: 140 } },
    })
    await changeSharing(broken, {
      ...{ strategy: OLD, isForAll: true, users: [] },
      name: "Calm lake",
    })
    expect(await namesSeenBy(ANNA)).toEqual(["Calm lake"])
    expect(await readByAnna()).toMatchObject({ test: { trades: 140 } })
    vi.mocked(console.error).mockRestore()
  })

  it("stays when an agent shares it, who reads no sealed day", async () => {
    const { viewer } = THE_OWNER
    const storage = storageOf(viewer)
    const tools = {
      ...testTools(viewer, storage.openDb),
      store: storage.store,
    }
    expect(
      await invokeWithWhy(
        "strategy_share",
        {
          ...{ strategy: OLD, isForAll: false },
          ...{ users: [idOf(ANNA)], name: "Calm lake" },
        },
        { ...{ viewer, via: "http", conversation: null, tools } }
      )
    ).toMatchObject({ ok: true })
    expect(await namesSeenBy(ANNA)).toEqual(["Calm lake"])
    expect(await readByAnna()).toMatchObject({
      ...{ asOfTs: NOW - 1, test: { trades: 140 } },
    })
  })
})

describe("what a user is told", () => {
  it("holds no rule, no version and nothing of the super user", async () => {
    await share({ strategy: OLD, users: [idOf(ANNA)] })
    await botRuns(ANNA)
    await start(ANNA, OLD)
    const text = JSON.stringify(await seenBy(ANNA))
    for (const secret of [
      ...[OLD, bodyHash(ruleOf(OLD)), THE_OWNER.mark, BERT.mark, "rule"],
      ...[STRATEGY_VERSIONS.find(({ id }) => id === OLD)?.name ?? "no name"],
    ])
      expect(text).not.toContain(secret)
  })

  it("has an id for each strategy that is this user's alone", () => {
    expect(sharedIdOf(ANNA.viewer, OLD)).not.toBe(sharedIdOf(BERT.viewer, OLD))
    expect(sharedIdOf(ANNA.viewer, OLD)).not.toBe(sharedIdOf(ANNA.viewer, NEW))
  })

  it("has an id that nobody can work out from the names in the public catalog", () => {
    const withKey = (key: string): string => {
      vi.stubEnv("OWNER_ACCESS_KEY", key)
      return sharedIdOf(ANNA.viewer, OLD)
    }
    const one = withKey("a".repeat(40))
    expect(withKey("b".repeat(40))).not.toBe(one)
    expect(withKey("a".repeat(40))).toBe(one)
    vi.unstubAllEnvs()
  })
})

describe("a start", () => {
  beforeEach(async () => {
    await share({ strategy: OLD, users: [idOf(ANNA)] })
    for (const person of [ANNA, BERT]) await botRuns(person)
  })

  it("is on paper, in the user's own bot, with careful limits", async () => {
    expect((await start(ANNA, OLD)).ok).toBe(true)
    const control = await controlOf(ANNA, "paper")
    expect(control).toMatchObject({
      ...{ enabled: true, mode: "paper", armedUntil: null },
      limits: { maxTotalLoss: 20 * DOLLAR, maxDailyLoss: 10 * DOLLAR },
      money: { maxTrade: 2 * DOLLAR },
    })
    expect(control.plan && rulesOf(control.plan).map(bodyHash)).toEqual([
      bodyHash(ruleOf(OLD)),
    ])
    expect((await seenBy(ANNA)).bot).toMatchObject({
      ...{ name: "Calm river", state: "waiting", mostToLose: 20 * DOLLAR },
    })
    // Nothing of anybody else moved.
    expect((await controlOf(ANNA, "real")).enabled).toBe(false)
    expect((await controlOf(BERT, "paper")).enabled).toBe(false)
    for (const side of ["paper", "real"] as const)
      expect((await controlOf(THE_OWNER, side)).enabled).toBe(false)
    const names = Object.keys(await watched.everything())
    expect(names.filter((name) => name.startsWith("bot/owner/"))).toEqual([])
  })

  it("is refused with one answer for every id that is not shared with this user", async () => {
    const asked = { money: "paper", mostToLose: 20, confirms: false } as const
    const refusals = await Promise.all(
      [
        // The version and the rule by their own names, another version, and the id that somebody else has for it.
        ...[OLD, `version:${OLD}`, bodyHash(ruleOf(OLD)), "nothing"],
        ...[sharedIdOf(ANNA.viewer, NEW), sharedIdOf(BERT.viewer, OLD)],
      ].map((id) => startShared(users(ANNA), { id, ...asked }))
    )
    refusals.push(
      await start(BERT, OLD),
      await startShared(users(BERT), {
        ...asked,
        id: sharedIdOf(ANNA.viewer, OLD),
      })
    )
    for (const refusal of refusals)
      expect(refusal).toEqual({
        ...{ ok: false, status: 404 },
        refusal: {
          reason: "not_shared",
          error: expect.any(String) as string,
        },
      })
    for (const person of [ANNA, BERT])
      expect((await controlOf(person, "paper")).enabled).toBe(false)
  })

  it("is refused by the agent, the command line and the API in the same way", async () => {
    const { viewer } = ANNA
    const storage = storageOf(viewer)
    const tools = {
      ...testTools(viewer, storage.openDb),
      store: storage.store,
    }
    const as = (name: string, input: object) =>
      invokeWithWhy(name, input, {
        ...{ viewer, via: "http", conversation: null, tools },
      })
    const guess = sharedIdOf(ANNA.viewer, NEW)
    expect(await as("shared_strategy_start", { id: guess })).toMatchObject({
      ok: false,
      status: 404,
    })
    // The commands of the super user's bots take a version by its name, and no user has them.
    for (const name of [
      ...(["bot_assign_strategy", "bot_create", "bot_start"] as const),
      ...(["strategy_share", "strategy_sharing_read"] as const),
    ]) {
      expect(["system", "practice_bot"]).toContain(CAPABILITIES[name].needs)
      expect(
        await as(name, { bot: "paper", strategy: `version:${OLD}` })
      ).toMatchObject({ ok: false })
    }
    expect((await controlOf(ANNA, "paper")).enabled).toBe(false)
    const id = sharedIdOf(ANNA.viewer, OLD)
    expect(await as("shared_strategy_start", { id })).toMatchObject({
      ok: true,
    })
    expect((await controlOf(ANNA, "paper")).enabled).toBe(true)
    expect(await as("shared_strategy_stop", {})).toMatchObject({
      ok: true,
    })
    expect((await controlOf(ANNA, "paper")).enabled).toBe(false)
  })

  it("with real money is refused, and no key of anybody is looked for", async () => {
    vi.stubEnv("KALSHI_TRADE_API_KEY_ID", "the-owners-key")
    vi.stubEnv("KALSHI_TRADE_PRIVATE_KEY", "the-owners-secret")
    watched.touched.clear()
    expect(await start(ANNA, OLD, { money: "real" })).toMatchObject({
      refusal: { reason: "not_confirmed" },
    })
    const refused = await start(ANNA, OLD, { money: "real", confirms: true })
    expect(refused).toMatchObject({
      status: 409,
      refusal: { reason: "no_real_money" },
    })
    expect(JSON.stringify(refused)).not.toContain("the-owners")
    for (const name of watched.touched) expect(name).not.toMatch(/owner|key/)
    for (const side of ["paper", "real"] as const)
      expect((await controlOf(ANNA, side)).enabled).toBe(false)
    vi.unstubAllEnvs()
  })

  it("needs a limit that makes sense, a bot that runs, and one at a time", async () => {
    for (const mostToLose of [0, 4, 101, 7.5, -20, Number.NaN])
      expect(await start(ANNA, OLD, { mostToLose })).toMatchObject({
        refusal: { reason: "most_to_lose" },
      })
    await botRuns(ANNA, { heartbeatTs: NOW - 3_600_000 })
    expect(await start(ANNA, OLD)).toMatchObject({
      ...{ status: 409, refusal: { reason: "not_now" } },
    })
    await botRuns(ANNA)
    expect((await start(ANNA, OLD)).ok).toBe(true)
    expect(await start(ANNA, OLD)).toMatchObject({ status: 409 })
  })

  it("can be stopped at any time, also by somebody who started nothing", async () => {
    await start(ANNA, OLD)
    expect((await stopShared(users(ANNA))).ok).toBe(true)
    expect((await controlOf(ANNA, "paper")).enabled).toBe(false)
    expect((await seenBy(ANNA)).bot?.state).toBe("off")
    expect((await stopShared(users(BERT))).ok).toBe(true)
  })

  it("is not for the super user, whose bots stay as they are", async () => {
    const { viewer } = THE_OWNER
    const own = { ...viewer, side: "paper" } as const
    const { store } = storageOf(viewer)
    await changeBotControl(store, own, NOW, () => ({ enabled: true }))
    const before = await controlOf(THE_OWNER, "paper")
    const asked: SharedStartAsked = {
      ...{ id: "x", money: "paper" },
      ...{ mostToLose: 20, confirms: false },
    }
    for (const answer of [
      await readShared(users(THE_OWNER)),
      await planSharedStart(users(THE_OWNER), asked),
      await startShared(users(THE_OWNER), asked),
      await stopShared(users(THE_OWNER)),
    ])
      expect(answer).toMatchObject({ ok: false, status: 403 })
    await share({ strategy: NEW, isForAll: true })
    expect(await controlOf(THE_OWNER, "paper")).toEqual(before)
  })
})

describe("when sharing ends while somebody trades it", () => {
  beforeEach(async () => {
    await share({ strategy: OLD, isForAll: true })
    await botRuns(ANNA)
    await start(ANNA, OLD)
  })

  it("the super user reads first who that is", async () => {
    const row = (await shown()).rows.find(({ strategy }) => strategy === OLD)
    expect(row?.usedBy).toEqual([
      {
        ...{ userId: idOf(ANNA), name: "First zzanna Last zzanna" },
        ...{ isOn: true, holds: 0 },
      },
    ])
    const end = { strategy: OLD, users: [idOf(BERT)] }
    const refused = await share(end)
    expect(refused).toMatchObject({
      ...{ status: 409, refusal: { reason: "in_use" } },
    })
    expect(!refused.ok && refused.refusal.error).toContain("First zzanna")
    expect(await namesSeenBy(ANNA)).toEqual(["Calm river"])
    // Nobody who trades it loses it here.
    expect((await share({ strategy: OLD, users: [idOf(ANNA)] })).ok).toBe(true)
    expect((await share({ ...end, seen: [idOf(ANNA)] })).ok).toBe(true)
    expect(await namesSeenBy(ANNA)).toEqual([])
  })

  it("the user reads that it ended, and the order to the bot stays as it was", async () => {
    const before = await controlOf(ANNA, "paper")
    await share({ strategy: OLD, seen: [idOf(ANNA)] })
    expect(await seenBy(ANNA)).toMatchObject({
      ...{ strategies: [], bot: { name: "Calm river", state: "ended" } },
    })
    // It still has to handle what it holds. Its process asks the database what it may open.
    expect(await controlOf(ANNA, "paper")).toEqual(before)
    await stopShared(users(ANNA))
    expect(await start(ANNA, OLD)).toMatchObject({ status: 404 })
  })
})
