/** What a link and a code can do, over a real Postgres: once, in time, and for an open account alone. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { setAccountState } from "./accounts"
import { ensureSchema, sqlState } from "./client"
import { signInLinks, userAccess } from "./schema"
import {
  addSignInLink,
  endSessions,
  MOST_CODE_TRIES,
  noteInvited,
  sessionsFrom,
  type UserRef,
  takeSignInCode,
  pressSignInLink,
} from "./sign-in-links"
import { type OperatorScope, withAccount, withOperator } from "./tenancy"
import { createTenant, listUsers, memberOfSession } from "./tenant-users"
import { OPERATOR } from "./testing/accounts"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { NOW } from "./testing/samples"

const MINUTE = 60_000
const hash = (letter: string): string => letter.repeat(64)
const HERE = hash("a")
const ELSEWHERE = hash("b")
const CODE = hash("c")
const user = (n: number): UserRef => ({
  accountId: `tenant-${n}`,
  userId: `user-${n}`,
})

let test: TestDatabase
const asOperator = <T>(work: (scope: OperatorScope) => Promise<T>) =>
  withOperator(OPERATOR, "test", work, test.db)
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
  for (const n of [1, 2])
    await asOperator((scope) =>
      createTenant(
        scope,
        {
          ...user(n),
          email: `p${n}@example.com`,
          firstName: "Ada",
          lastName: `${n}`,
        },
        NOW + n
      )
    )
})
afterAll(() => test.close())
beforeEach(() =>
  asOperator(async ({ db }) => {
    await db.delete(signInLinks)
    await db.delete(userAccess)
  })
)

const add = (letter: string, who = user(1), browserHash = HERE) =>
  asOperator((scope) =>
    addSignInLink(
      scope,
      {
        ...who,
        linkHash: hash(letter),
        browserHash,
        expiresTs: NOW + 15 * MINUTE,
      },
      NOW
    )
  )
const press = (letter: string, browserHash: string | null, now = NOW) =>
  asOperator((scope) =>
    pressSignInLink(
      scope,
      {
        linkHash: hash(letter),
        browserHash,
        code: { hash: CODE, expiresTs: now + 10 * MINUTE },
      },
      now
    )
  )
const type = (codeHash: string, browserHash = HERE, now = NOW) =>
  asOperator((scope) => takeSignInCode(scope, { browserHash, codeHash }, now))
const OVER = { kind: "over" }

describe("a link", () => {
  it("signs in once, in the browser that asked for it", async () => {
    await add("1")
    expect(await press("1", HERE)).toEqual({
      kind: "signed_in",
      user: user(1),
    })
    for (const browser of [HERE, ELSEWHERE, null])
      expect(await press("1", browser)).toEqual(OVER)
  })

  it("signs in one of two presses at the same moment", async () => {
    await add("1")
    const both = await Promise.all([press("1", HERE), press("1", HERE)])
    expect(both.map(({ kind }) => kind).sort()).toEqual(["over", "signed_in"])
  })

  it("is over when it is too old or was changed", async () => {
    await add("1")
    expect(await press("1", HERE, NOW + 15 * MINUTE)).toEqual(OVER)
    expect(await press("2", HERE)).toEqual(OVER)
  })

  it("calls off the other links of the same person, and nobody else's", async () => {
    await add("1")
    await add("2")
    await add("3", user(2), ELSEWHERE)
    await press("1", HERE)
    expect(await press("2", HERE)).toEqual(OVER)
    expect(await press("3", ELSEWHERE)).toEqual({
      kind: "signed_in",
      user: user(2),
    })
  })

  it("does nothing for somebody who was switched off after it was sent", async () => {
    await add("1")
    await add("2")
    await press("2", ELSEWHERE)
    await asOperator((scope) => setAccountState(scope, "tenant-1", "suspended"))
    expect(await press("1", HERE)).toEqual(OVER)
    expect(await type(CODE)).toBeNull()
    await asOperator((scope) => setAccountState(scope, "tenant-1", "active"))
  })

  it("is removed a day after it ended, with the next new one", async () => {
    await add("1")
    await asOperator((scope) =>
      addSignInLink(
        scope,
        {
          ...user(1),
          linkHash: hash("2"),
          browserHash: HERE,
          expiresTs: NOW + 3 * 24 * 60 * MINUTE,
        },
        NOW + 2 * 24 * 60 * MINUTE
      )
    )
    const left = await asOperator(({ db }) => db.select().from(signInLinks))
    expect(left.map(({ linkHash }) => linkHash)).toEqual([hash("2")])
  })
})

describe("a link that is pressed in another browser", () => {
  it("signs nobody in there, and its code does in the first one, once", async () => {
    await add("1")
    expect(await press("1", ELSEWHERE)).toEqual({ kind: "code" })
    expect(await press("1", HERE)).toEqual(OVER)
    expect(await type(CODE, ELSEWHERE)).toBeNull()
    expect(await type(CODE)).toEqual(user(1))
    expect(await type(CODE)).toBeNull()
  })

  it("gives its code a time of its own", async () => {
    await add("1")
    await press("1", null, NOW + 14 * MINUTE)
    expect(await type(CODE, HERE, NOW + 24 * MINUTE)).toBeNull()
    expect(await type(CODE, HERE, NOW + 23 * MINUTE)).toEqual(user(1))
  })

  it("is over after so many wrong codes, also for the right one", async () => {
    await add("1")
    await press("1", null)
    for (let n = 0; n < MOST_CODE_TRIES; n++)
      expect(await type(hash("f"))).toBeNull()
    expect(await type(CODE)).toBeNull()
  })

  it("still takes the right code with the last try", async () => {
    await add("1")
    await press("1", null)
    for (let n = 1; n < MOST_CODE_TRIES; n++) await type(hash("f"))
    expect(await type(CODE)).toEqual(user(1))
  })
})

describe("how far somebody has come", () => {
  const seen = async (n: number) =>
    (await asOperator((scope) => listUsers(scope, user(n).userId)))[0]

  it("begins with nothing, then the invitation, then the first and the newest time", async () => {
    expect(await seen(1)).toMatchObject({
      ...user(1),
      ...{ state: "active", createdTs: NOW + 1 },
      ...{ invitedTs: null, firstTs: null, lastTs: null },
    })
    await asOperator((scope) => noteInvited(scope, user(1), NOW))
    await add("1")
    await press("1", HERE, NOW + 1)
    await add("2")
    await press("2", HERE, NOW + 2)
    expect(await seen(1)).toMatchObject({
      ...{ invitedTs: NOW, firstTs: NOW + 1, lastTs: NOW + 2 },
    })
    expect((await asOperator(listUsers)).map(({ userId }) => userId)).toEqual([
      "user-2",
      "user-1",
    ])
  })

  it("ends every session and link from before, and none of another person", async () => {
    const counts = (n: number, sinceTs: number) =>
      memberOfSession({ ...user(n), sinceTs }, test.db)
    await add("1")
    await asOperator((scope) => endSessions(scope, user(1), NOW))
    expect(await counts(1, NOW - 1)).toBeNull()
    expect(await counts(1, NOW)).not.toBeNull()
    expect(await counts(2, NOW - 1)).not.toBeNull()
    expect(await press("1", HERE)).toEqual(OVER)
  })

  it("is known of the super user too", async () => {
    const owner = { accountId: "owner", userId: "owner" }
    const from = () =>
      withAccount({ ...owner, role: "owner" }, sessionsFrom, test.db)
    expect(await from()).toBe(0)
    await asOperator((scope) => endSessions(scope, owner, NOW))
    expect(await from()).toBe(NOW)
    expect(await asOperator((scope) => listUsers(scope, "owner"))).toEqual([])
  })

  it("shows a tenant its own line, and lets it change neither that nor a link", async () => {
    await add("1")
    await asOperator((scope) => noteInvited(scope, user(1), NOW))
    await asOperator((scope) => noteInvited(scope, user(2), NOW))
    const as = <T>(work: Parameters<typeof withAccount<T>>[1]) =>
      withAccount({ ...user(1), role: "member" }, work, test.db)
    expect(await as(({ db }) => db.select().from(userAccess))).toHaveLength(1)
    const codeOf = (work: Promise<unknown>) => work.then(() => null, sqlState)
    for (const refused of [
      as(({ db }) => db.update(userAccess).set({ sessionsFromTs: null })),
      as(({ db }) => db.update(signInLinks).set({ usedTs: null })),
      as(({ db }) => db.delete(signInLinks)),
    ])
      expect(await codeOf(refused)).toBe("42501")
  })
})
