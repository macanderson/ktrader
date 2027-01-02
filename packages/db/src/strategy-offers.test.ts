/** What the super user shares, and what each tenant then sees of it. Every name is invented. */
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { ensureSchema, sqlState } from "./client"
import { strategyOffers } from "./schema"
import {
  listSharedStrategies,
  listStrategyOffers,
  type OfferResults,
  type OfferWish,
  ownVersionId,
  readOfferedRule,
  saveOfferResults,
  saveStrategyOffer,
} from "./strategy-offers"
import { type OperatorScope, withAccount, withOperator } from "./tenancy"
import { createTenant } from "./tenant-users"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { NOW, RULE } from "./testing/samples"
import type { AccountViewer } from "./viewer"

let test: TestDatabase
let one: AccountViewer
let two: AccountViewer
const asOperator = <T>(work: (scope: OperatorScope) => Promise<T>) =>
  withOperator({ operatorId: "owner" }, "test", work, test.db)
const person = (n: number) => ({
  accountId: `tenant-${n}`,
  userId: `user-${n}`,
  email: `someone.${n}@example.com`,
  firstName: "Some",
  lastName: "One",
})
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
  one = await asOperator((scope) => createTenant(scope, person(1), NOW))
  two = await asOperator((scope) => createTenant(scope, person(2), NOW))
})
afterAll(() => test.close())

const WISH: OfferWish = {
  versionId: "calm-river@1",
  name: "Calm river",
  explanation: "Buys when the price is steady.",
  rule: RULE,
  results: null,
  isForAll: false,
  users: [],
}
const save = (change: Partial<OfferWish> = {}, now = NOW) =>
  asOperator((scope) => saveStrategyOffer(scope, { ...WISH, ...change }, now))
const seenBy = async (viewer: AccountViewer) =>
  (await withAccount(viewer, listSharedStrategies, test.db)).map(
    ({ versionId }) => versionId
  )
const named = ({ accountId, userId }: AccountViewer) => ({ accountId, userId })

describe("what the super user shares", () => {
  it("is nothing at the start, and nothing while nobody is chosen", async () => {
    expect(await asOperator(listStrategyOffers)).toEqual([])
    expect([await seenBy(one), await seenBy(two)]).toEqual([[], []])
    await save()
    expect([await seenBy(one), await seenBy(two)]).toEqual([[], []])
  })

  it("is seen by the chosen user alone", async () => {
    await save({ users: [named(one)] })
    expect([await seenBy(one), await seenBy(two)]).toEqual([
      ["calm-river@1"],
      [],
    ])
    expect(await asOperator(listStrategyOffers)).toMatchObject([
      { isForAll: false, users: [named(one)] },
    ])
  })

  it("is seen by every user once it is for all, and a new version is not", async () => {
    await save({ isForAll: true })
    expect([await seenBy(one), await seenBy(two)]).toEqual([
      ["calm-river@1"],
      ["calm-river@1"],
    ])
    await save({ versionId: "calm-river@2", name: "Calm river 2" })
    expect(await seenBy(two)).toEqual(["calm-river@1"])
  })

  it("ends for whoever is left out, and can begin anew", async () => {
    await save({ users: [named(two)] })
    await save({ users: [] })
    expect([await seenBy(one), await seenBy(two)]).toEqual([[], []])
    await save({ users: [named(two)] })
    expect([await seenBy(one), await seenBy(two)]).toEqual([
      [],
      ["calm-river@1"],
    ])
  })

  it("keeps its rule: another one under the same id is refused", async () => {
    const other = { ...RULE, cooldown: 60 }
    await expect(save({ rule: other })).rejects.toThrow("another rule")
    expect(ownVersionId(other)).not.toBe(ownVersionId(RULE))
    expect(ownVersionId(RULE)).toMatch(/^own-[0-9a-f]{32}@1$/)
  })
})

describe("a tenant", () => {
  it("reads what a strategy made, and keeps it while nobody can say it anew", async () => {
    const made = { trades: 140, days: 30, paid: 7_000, net: 121, margin: 95 }
    const results: OfferResults = {
      ...{ asOfTs: NOW, contracts: "Bitcoin" },
      ...{ test: made, paper: null, real: null },
    }
    await asOperator((scope) =>
      saveOfferResults(scope, new Map([["calm-river@1", results]]))
    )
    await save({ users: [named(two)], results: null })
    expect(await withAccount(two, listSharedStrategies, test.db)).toMatchObject(
      [{ versionId: "calm-river@1", results }]
    )
  })

  it("can neither read a rule nor share something with itself", async () => {
    const refused = (work: Promise<unknown>) => work.then(() => null, sqlState)
    for (const work of [
      withAccount(two, ({ db }) => db.select().from(strategyOffers), test.db),
      withAccount(
        two,
        ({ db }) => db.update(strategyOffers).set({ forAllTs: NOW }),
        test.db
      ),
      withAccount(two, ({ db }) => db.delete(strategyOffers), test.db),
    ])
      expect(await refused(work)).toBe("42501")
  })

  it("gets the rule through the server only, as it was shared", async () => {
    const [shared] = await withAccount(two, listSharedStrategies, test.db)
    if (!shared) throw new Error("nothing is shared")
    const rule = await asOperator((scope) => readOfferedRule(scope, shared))
    expect(rule && ownVersionId(rule)).toBe(ownVersionId(RULE))
    expect(
      await asOperator((scope) =>
        readOfferedRule(scope, { ...shared, ruleHash: "0".repeat(64) })
      )
    ).toBeNull()
  })
})
