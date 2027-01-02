/** Users of tenants, whose session still counts, and what each was given. */
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { setAccountState } from "./accounts"
import { ensureSchema, sqlState } from "./client"
import { strategyShares, userProfiles, users } from "./schema"
import {
  endStrategyShare,
  listStrategyShares,
  shareStrategy,
} from "./strategy-shares"
import { OPERATOR } from "./testing/accounts"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { NOW } from "./testing/samples"
import {
  type OperatorScope,
  withAccount,
  withOperator,
  within,
} from "./tenancy"
import {
  createTenant,
  findUserByEmail,
  listUserProfiles,
  memberOfSession,
  readOwnProfile,
  saveUserProfile,
  type UserProfile,
} from "./tenant-users"
import type { AccountViewer } from "./viewer"

const person = (n: number): UserProfile => ({
  accountId: `tenant-${n}`,
  userId: `user-${n}`,
  email: `Someone.${n}@Example.com `,
  firstName: "Some",
  lastName: `One ${n}`,
})

let test: TestDatabase
const asOperator = <T>(work: (scope: OperatorScope) => Promise<T>) =>
  withOperator(OPERATOR, "test", work, test.db)
const codeOf = (work: Promise<unknown>) => work.then(() => null, sqlState)
let one: AccountViewer
let two: AccountViewer
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
  one = await asOperator((scope) => createTenant(scope, person(1), NOW))
  two = await asOperator((scope) => createTenant(scope, person(2), NOW))
})
afterAll(() => test.close())

describe("a user", () => {
  it("has a tenant of their own, a name and one address", async () => {
    expect(one).toEqual({
      accountId: "tenant-1",
      userId: "user-1",
      role: "member",
    })
    expect(await withAccount(one, readOwnProfile, test.db)).toEqual({
      ...person(1),
      email: "someone.1@example.com",
    })
    const found = (email: string) =>
      asOperator((scope) => findUserByEmail(scope, email))
    expect((await found(" SOMEONE.2@example.com"))?.accountId).toBe("tenant-2")
    expect(await found("nobody@example.com")).toBeNull()
    expect(await asOperator(listUserProfiles)).toHaveLength(2)
  })

  it("cannot take an address that is taken, or one that is none", async () => {
    for (const email of ["someone.1@example.com", "no address"])
      expect(
        await codeOf(
          asOperator((scope) => saveUserProfile(scope, { ...person(2), email }))
        )
      ).toMatch(/^23505|23514$/)
  })

  it("sees and changes their own name only, and never an address", async () => {
    await withAccount(
      one,
      async ({ db }) => {
        expect(await db.select().from(userProfiles)).toHaveLength(1)
        await db.update(userProfiles).set({ firstName: "Mine" })
      },
      test.db
    )
    const all = await asOperator(listUserProfiles)
    expect(all.map(({ firstName }) => firstName)).toEqual(["Mine", "Some"])
    expect(
      await codeOf(
        withAccount(
          one,
          ({ db }) => db.update(userProfiles).set({ email: "x@example.com" }),
          test.db
        )
      )
    ).toBe("42501")
  })

  it("is never a second super user", async () => {
    expect(
      await codeOf(
        asOperator(({ db }) =>
          db.insert(users).values({ id: "second", role: "owner" })
        )
      )
    ).toBe("23514")
  })
})

describe("a session", () => {
  it("counts for a member of an active tenant, and for nobody else", async () => {
    const who = (accountId: string, userId: string) =>
      memberOfSession({ accountId, userId, sinceTs: NOW }, test.db)
    expect(await who("tenant-1", "user-1")).toEqual(one)
    expect(await who("tenant-1", "user-2")).toBeNull()
    expect(await who("tenant-9", "user-1")).toBeNull()
    // The super user's own id in a member's session: never the owner's rights.
    await expect(who("owner", "owner")).rejects.toThrow("super user")
    expect(await who("tenant-1", "owner")).toBeNull()
  })

  it("ends at once when the tenant is suspended, and goes on when it is active again", async () => {
    for (const [state, expected] of [
      ["suspended", null],
      ["closed", null],
      ["active", two],
    ] as const) {
      await asOperator((scope) => setAccountState(scope, two.accountId, state))
      expect(await memberOfSession({ ...two, sinceTs: NOW }, test.db)).toEqual(
        expected
      )
    }
  })
})

describe("strategies given to a user", () => {
  const shares = (viewer: AccountViewer) =>
    withAccount(viewer, listStrategyShares, test.db)
  const given = {
    accountId: "tenant-1",
    userId: "user-1",
    versionId: "sample@1",
  }

  it("are none until the super user gives one, and then that user's alone", async () => {
    expect([await shares(one), await shares(two)]).toEqual([[], []])
    await asOperator((scope) => shareStrategy(scope, given, NOW))
    expect(await shares(one)).toEqual([
      { ...given, sharedTs: NOW, endedTs: null },
    ])
    expect(await shares(two)).toEqual([])
    expect(
      await asOperator((scope) => listStrategyShares(within(scope, "tenant-1")))
    ).toHaveLength(1)
  })

  it("end, and begin again", async () => {
    await asOperator((scope) => endStrategyShare(scope, given, NOW + 1))
    expect(await shares(one)).toEqual([])
    await asOperator((scope) => shareStrategy(scope, given, NOW + 2))
    expect(await shares(one)).toMatchObject([{ sharedTs: NOW + 2 }])
  })

  it("cannot be taken by a member, or given to somebody of another tenant", async () => {
    for (const viewer of [one, two])
      expect(
        await codeOf(
          withAccount(
            viewer,
            ({ db }) =>
              db.insert(strategyShares).values({
                ...viewer,
                versionId: "secret@1",
                sharedTs: NOW,
              }),
            test.db
          )
        )
      ).toBe("42501")
    expect(
      await codeOf(
        asOperator((scope) =>
          shareStrategy(scope, { ...given, accountId: "tenant-2" }, NOW)
        )
      )
    ).toBe("23503")
  })
})
