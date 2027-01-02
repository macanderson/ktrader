/** Looking after the users, over a real Postgres and documents in memory. No mail leaves this process. */
import type { ListedBot } from "@ktrader/core/bots/list"
import type * as Db from "@ktrader/db"
import {
  changeBotControl,
  changeBotList,
  type DocumentStore,
  memoryStore,
  ownerOfBot,
  readBotControl,
  tenantStorage,
  type Viewer,
} from "@ktrader/db"
import { signInLinks } from "@ktrader/db/schema"
import { OWNER_ACCOUNT } from "@ktrader/db/schema-base"
import { addSignInLink, pressSignInLink } from "@ktrader/db/sign-in-links"
import {
  findUserByEmail,
  listUsers,
  memberOfSession,
} from "@ktrader/db/tenant-users"
import {
  deployAndSignIn,
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import type { UserChange } from "../../lib/users/api"
import type { Mail } from "../mail/send"

import {
  changeUsers,
  endSessionsOf,
  readUsers,
  saveOwnAddress,
  userTools,
  type UserTools,
} from "./service"
import { asOperator } from "./store"

const { world } = vi.hoisted(() => ({
  world: { db: null as Db.Db | null },
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getDb: () => Promise.resolve(world.db),
}))

const NOW = Date.UTC(2027, 0, 2, 12)
const OWNER: Viewer = { userId: "owner", role: "owner" }

let test: TestDatabase
let documents: DocumentStore
let tools: UserTools
let now = NOW
let ids = 0
let sent: Mail[] = []
let mails: "work" | "fail" | "none" = "work"

beforeAll(async () => {
  test = await openTestDatabase()
  await signInAsOwner(test)
  await deployAndSignIn(test, "ktrader_runtime, made after accounts")
  world.db = test.db
})
afterAll(() => test.close())
beforeEach(() => {
  documents = { ...memoryStore(), kind: "blob" }
  now += 86_400_000
  sent = []
  mails = "work"
  tools = {
    viewer: OWNER,
    now: () => now,
    newId: () => `id-${++ids}`,
    asOperator: asOperator("owner"),
    mailer: () =>
      mails === "none"
        ? null
        : {
            site: "https://ktrader.test",
            send: (mail) =>
              mails === "fail"
                ? Promise.reject(new Error("not taken"))
                : Promise.resolve(void sent.push(mail)),
          },
    storeOf: (tenant) => tenantStorage(tenant, { store: documents }).store,
  }
})

const change = (wanted: UserChange) => changeUsers(tools, wanted)
/** Adds somebody with an address of their own, and answers with how they are listed. */
async function added(firstName = "Ruth") {
  const email = `${firstName.toLowerCase()}-${++ids}@example.com`
  const done = await change({
    ...{ kind: "add", firstName, lastName: "Example", email },
  })
  expect(done).toMatchObject({ ok: true })
  return listed(email)
}
async function listed(email: string) {
  const { users } = await readUsers(tools)
  const user = users.find((one) => one.email === email)
  if (!user) throw new Error("Not on the list.")
  return user
}
/** The tenant of a user, as it is when they are signed in. Null once they are not. */
const session = async (id: string, sinceTs: number) => {
  const [row] = await tools.asOperator("look", (scope) => listUsers(scope, id))
  if (!row) throw new Error("No such user.")
  const ref = { accountId: row.accountId, userId: id }
  return memberOfSession({ ...ref, sinceTs }, test.db)
}

it("adds a user with a tenant of their own and sends the invitation", async () => {
  const user = await added()
  expect(user).toMatchObject({
    ...{ firstName: "Ruth", lastName: "Example", state: "invited" },
    ...{ addedTs: now, invitedTs: now, lastTs: null },
  })
  expect(sent).toMatchObject([{ to: user.email }])
  const found = await tools.asOperator("look", (scope) =>
    findUserByEmail(scope, user.email ?? "")
  )
  expect(found?.accountId).not.toBe(OWNER_ACCOUNT)
  expect(await session(user.id, now)).toMatchObject({ role: "member" })
})

it("adds a user although no mail goes out, and says so", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined)
  for (const way of ["none", "fail"] as const) {
    mails = way
    const email = `quiet-${way}@example.com`
    expect(
      await change({ kind: "add", firstName: "Quin", lastName: "", email })
    ).toMatchObject({
      ok: true,
      value: {
        said: expect.stringContaining("is added"),
        problem: expect.any(String),
      },
    })
    expect(await listed(email)).toMatchObject({
      state: "added",
      invitedTs: null,
    })
  }
  expect(JSON.stringify(quiet.mock.calls)).not.toContain("@example.com")
  quiet.mockRestore()
})

it("keeps every address to one person, however it is typed", async () => {
  const user = await added()
  const again = {
    kind: "add",
    firstName: "Other",
    lastName: "",
    email: ` ${user.email?.toUpperCase()} `,
  } as const
  expect(await change(again)).toMatchObject({
    refusal: { reason: "email_taken" },
  })
  const email = "twice@example.com"
  const both = await Promise.all([
    change({ kind: "add", firstName: "One", lastName: "", email }),
    change({ kind: "add", firstName: "Two", lastName: "", email }),
  ])
  expect(both.filter(({ ok }) => ok)).toHaveLength(1)
})

it("refuses what is no name and no address", async () => {
  const email = "fine@example.com"
  for (const firstName of ["", "  ", "a\nb", "<b>", "x@y", "n".repeat(61)])
    expect(
      await change({ kind: "add", firstName, lastName: "", email })
    ).toMatchObject({ refusal: { reason: "bad_name" } })
  for (const wrong of ["", "ruth", "a b@example.com", "a@b,c@example.com"])
    expect(
      await change({ kind: "add", firstName: "R", lastName: "", email: wrong })
    ).toMatchObject({ refusal: { reason: "bad_email" } })
  expect(sent).toHaveLength(0)
})

it("sends an invitation again, and not twice within a minute", async () => {
  const { id } = await added()
  expect(await change({ kind: "invite_again", id })).toMatchObject({
    status: 429,
  })
  now += 60_000
  expect(await change({ kind: "invite_again", id })).toMatchObject({ ok: true })
  expect(sent).toHaveLength(2)
})

it("corrects a name", async () => {
  const { id, email } = await added("Rut")
  const names = { firstName: " Ruth ", lastName: "Right" }
  expect(await change({ kind: "rename", id, ...names })).toMatchObject({
    value: { said: "The name is now Ruth Right." },
  })
  expect(await listed(email ?? "")).toMatchObject({
    ...{ firstName: "Ruth", lastName: "Right", email },
  })
})

it("switches a user off: the sessions end at once and the links with them", async () => {
  const user = await added()
  const since = now
  expect(await session(user.id, since)).not.toBeNull()
  now += 1_000
  expect(await change({ kind: "switch_off", id: user.id })).toMatchObject({
    ok: true,
  })
  expect(await session(user.id, since)).toBeNull()
  expect((await listed(user.email ?? "")).state).toBe("off")
  expect(
    await tools.asOperator("look", (scope) =>
      scope.db.select().from(signInLinks)
    )
  ).toEqual([])
  for (const kind of ["switch_off", "invite_again"] as const)
    expect(await change({ kind, id: user.id })).toMatchObject({
      refusal: { reason: "switched_off" },
    })
  expect(await change({ kind: "switch_on", id: user.id })).toMatchObject({
    ok: true,
  })
  // A session from before stays over: they sign in again.
  expect(await session(user.id, since)).toBeNull()
  expect(await session(user.id, now)).not.toBeNull()
  expect(await change({ kind: "switch_on", id: user.id })).toMatchObject({
    refusal: { reason: "switched_on" },
  })
})

/** Gives a user one bot that trades and one that does not. */
async function withBots(id: string) {
  const tenant = (await session(id, now)) as Viewer
  const store = tools.storeOf(tenant)
  const bot = (id: string): ListedBot => ({
    id,
    name: `Bot ${id}`,
    side: "paper",
    series: null,
    share: null,
    version: null,
    createdTs: now,
    archivedTs: null,
  })
  await changeBotList(store, tenant, (bots) => [
    ...bots,
    bot("bone01"),
    bot("btwo01"),
  ])
  const owner = ownerOfBot(tenant, { id: "bone01", side: "paper" })
  await changeBotControl(store, owner, now, () => ({ enabled: true }))
  return async () => (await readBotControl(store, owner)).control.enabled
}

it("asks what happens with the bots of somebody whose bots trade, before it does anything", async () => {
  const user = await added()
  const isTrading = await withBots(user.id)
  const answer = await change({ kind: "switch_off", id: user.id })
  expect(answer).toMatchObject({
    status: 409,
    refusal: { reason: "bots_trade" },
  })
  expect(!answer.ok && answer.refusal.error).toContain("Bot bone01")
  expect(!answer.ok && answer.refusal.error).not.toContain("Bot btwo01")
  expect(await session(user.id, now)).not.toBeNull()
  expect(
    await change({ kind: "switch_off", id: user.id, bots: "keep" })
  ).toMatchObject({ value: { said: expect.stringContaining("go on trading") } })
  expect(await isTrading()).toBe(true)
  await change({ kind: "switch_on", id: user.id })
  expect(
    await change({ kind: "switch_off", id: user.id, bots: "stop" })
  ).toMatchObject({
    value: { said: expect.stringContaining("Their bots stop."), problem: null },
  })
  expect(await isTrading()).toBe(false)
})

it("switches a user off although their bots cannot be read, and says what is not known", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const user = await added()
  tools = {
    ...tools,
    storeOf: () =>
      new Proxy({} as DocumentStore, {
        get: () => () => Promise.reject(new Error("no answer")),
      }),
  }
  expect(await change({ kind: "switch_off", id: user.id })).toMatchObject({
    refusal: { reason: "bots_trade" },
  })
  expect(
    await change({ kind: "switch_off", id: user.id, bots: "stop" })
  ).toMatchObject({ ok: true, value: { problem: expect.any(String) } })
  expect(await session(user.id, now)).toBeNull()
  quiet.mockRestore()
})

it("knows nobody by an id that is not theirs, and not the super user", async () => {
  for (const id of ["nobody", "owner", OWNER_ACCOUNT])
    for (const kind of ["invite_again", "switch_off", "switch_on"] as const)
      expect(await change({ kind, id })).toMatchObject({ status: 404 })
})

it("keeps the super user's own address, which nobody else can have", async () => {
  const user = await added()
  expect(await saveOwnAddress(tools, user.email ?? "")).toMatchObject({
    refusal: { reason: "email_taken" },
  })
  expect(await saveOwnAddress(tools, "me@")).toMatchObject({ status: 400 })
  expect(await saveOwnAddress(tools, " Me@example.com ")).toMatchObject({
    ok: true,
  })
  const list = await readUsers(tools)
  expect(list.ownEmail).toBe("me@example.com")
  expect(list.users.some(({ email }) => email === "me@example.com")).toBe(false)
  await saveOwnAddress(tools, "")
  expect((await readUsers(tools)).ownEmail).toBeNull()
})

it("ends a link that is on its way to the super user when their address changes or goes", async () => {
  await saveOwnAddress(tools, "wrong@example.com")
  const sha = (letter: string) => letter.repeat(64)
  const owner = { accountId: OWNER_ACCOUNT, userId: "owner" }
  const press = (linkHash: string) =>
    tools.asOperator("press", (scope) =>
      pressSignInLink(
        scope,
        {
          ...{ linkHash, browserHash: sha("b") },
          code: { hash: sha("c"), expiresTs: now + 1_000 },
        },
        now
      )
    )
  for (const [letter, next] of [
    ["1", "right@example.com"],
    ["2", ""],
  ] as const) {
    const link = { linkHash: sha(letter), browserHash: sha("b") }
    await tools.asOperator("add a link", (scope) =>
      addSignInLink(scope, { ...owner, ...link, expiresTs: now + 1_000 }, now)
    )
    await saveOwnAddress(tools, next)
    expect(await press(link.linkHash)).toEqual({ kind: "over" })
  }
})

it("signs one person out everywhere and nobody else", async () => {
  const [ruth, max] = [await added("Ruth"), await added("Max")]
  const since = now
  now += 1_000
  const viewer = (await session(ruth.id, since)) as Viewer
  await endSessionsOf(viewer, tools.asOperator, now)
  expect(await session(ruth.id, since)).toBeNull()
  expect(await session(max.id, since)).not.toBeNull()
})

it("is for the super user alone", () => {
  expect(() =>
    userTools({ accountId: "tenant-1", userId: "user-1", role: "member" })
  ).toThrow("Only the super user")
  expect(userTools(OWNER).viewer).toBe(OWNER)
})
