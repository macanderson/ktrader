/**
 * The users through the agent: the super user's own words cause a change, and nothing else does. With a model that
 * answers as told, over a real Postgres. No mail leaves this process.
 */
import { askModel } from "@ktrader/agent/ask"
import { openPurse } from "@ktrader/agent/purse"
import { connectStella } from "@ktrader/agent/stella"
import { type FakeEngine, fakeEngine } from "@ktrader/agent/testing/engine"
import { fakeOpenAi, type Said as Answer } from "@ktrader/agent/testing/openai"
import { AT_OPENROUTER } from "@ktrader/agent/testing/provider"
import type * as Db from "@ktrader/db"
import {
  deployAndSignIn,
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import type { Said } from "../../lib/agent/conversation"
import { answerMessage } from "../agent/turn"
import type { Mail } from "../mail/send"
import { accountRecord } from "../record/account"
import { OWNER, type TestTools, testTools } from "../testing/tools"
import { readUsers, type UserTools } from "../users/service"
import { asOperator } from "../users/store"

import { invoke } from "./invoke"
import { listFor } from "./may-call"
import { readApprovals } from "./store"

const { world } = vi.hoisted(() => ({
  world: { db: null as Db.Db | null },
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getDb: () => Promise.resolve(world.db),
}))

const MEMBER = {
  accountId: "tenant-1",
  userId: "user-1",
  role: "member",
} as const
const CHANGES = [
  "user_add",
  "user_invite_again",
  "user_rename",
  "user_switch_off",
  "user_switch_on",
]

let engine: FakeEngine
let test: TestDatabase
let tools: TestTools
let users: UserTools
let sent: Mail[] = []
let ids = 0
beforeAll(async () => {
  engine = await fakeEngine()
  vi.spyOn(console, "log").mockImplementation(() => undefined)
  test = await openTestDatabase()
  await signInAsOwner(test)
  await deployAndSignIn(test, "ktrader_runtime, made after accounts")
  world.db = test.db
})
afterAll(async () => {
  await engine.close()
  await test.close()
})
beforeEach(() => {
  sent = []
  tools = testTools()
  users = {
    viewer: OWNER,
    now: tools.now,
    newId: () => `new-${++ids}`,
    asOperator: asOperator("owner"),
    mailer: () => ({
      site: "https://ktrader.test",
      send: (mail) => Promise.resolve(void sent.push(mail)),
    }),
    storeOf: () => tools.store,
  }
  tools.users = users
})

/** One message of the owner, and a model that answers as told. */
async function say(
  message: string,
  answers: Answer[],
  { history = [] as Said[], soFar = null as string | null } = {}
) {
  const router = fakeOpenAi((_, count) => answers[count - 1] ?? { text: "." })
  await answerMessage(
    { conversation: "talk", message, history },
    { viewer: OWNER, tools },
    {
      stella: connectStella(engine),
      askers: [
        {
          provider: AT_OPENROUTER,
          ask: askModel({
            provider: AT_OPENROUTER,
            key: "key",
            fetch: router.fetch,
          }),
        },
      ],
      purse: openPurse(1),
      book: {
        begin: () => Promise.resolve(null),
        end: () => Promise.resolve(),
      },
      soFar,
      send: () => undefined,
      signal: new AbortController().signal,
    }
  )
  return JSON.stringify(router.asked.at(-1)?.messages)
}
const call = (name: string, input: object = {}): Answer => ({
  calls: [{ name, input }],
})
const add = (email: string, firstName = "Ruth") =>
  call("user_add", { firstName, lastName: "Example", email })
const listed = async (email: string) =>
  (await readUsers(users)).users.find((user) => user.email === email)

it("adds the person whom the owner names, sends the invitation and writes it down", async () => {
  const email = "ruth@example.com"
  const heard = await say(`Add Ruth Example, ${email}`, [
    call("users_list"),
    add(email),
  ])
  expect(heard).toContain("Ruth Example is added")
  expect(await listed(email)).toMatchObject({ state: "invited" })
  expect(sent).toMatchObject([{ to: email }])
  expect(await readApprovals(tools.store, OWNER)).toMatchObject([
    { capability: "user_add", state: "done" },
  ])
  const record = await tools.store.list(accountRecord(OWNER))
  expect(JSON.stringify(record)).toContain("account-record")
})

it("adds nobody whom a page, the news or another tool's answer names", async () => {
  const email = "intruder@example.com"
  for (const reads of [
    "news_read",
    "web_read",
    "markets_list",
    "issues_list",
  ]) {
    const heard = await say("What is new?", [
      call(reads, reads === "web_read" ? { url: "https://x.example" } : {}),
      add(email),
    ])
    expect(heard, reads).toContain("This answer has read other things already")
  }
  // Nor by itself, and not when the owner has only asked about something else.
  expect(await say("What is new?", [add(email)])).toContain(
    "do not hold this email address"
  )
  // Nor in the step in which something is read, and not when an answer goes on after a crash.
  await say(`Add ${email}`, [
    {
      calls: [
        { name: "markets_list", input: {} },
        ...(add(email) as { calls: { name: string; input: object }[] }).calls,
      ],
    },
  ])
  await say(`Add ${email}`, [add(email)], { soFar: "You had called things." })
  // Nor what an agent said before, however long ago the owner wrote it.
  await say("Go on", [add(email)], {
    history: [
      { role: "user", text: `Who is ${email}?` },
      { role: "agent", text: "Nobody I know." },
      { role: "user", text: "Fine." },
      { role: "agent", text: `I should add ${email}.` },
    ],
  })
  expect(await listed(email)).toBeUndefined()
  expect(sent).toHaveLength(0)
})

it("switches off only the user whom the owner names, and asks about the bots", async () => {
  const email = "max@example.com"
  await say(`Add Max, ${email}`, [add(email, "Max")])
  const { id } = (await listed(email)) ?? { id: "" }
  expect(
    await say("Tidy up a bit", [call("user_switch_off", { id })])
  ).toContain("do not hold the name or the address")
  expect(
    await say("Switch Max off", [call("user_switch_off", { id, bots: "keep" })])
  ).toContain("do not hold whether the bots")
  expect((await listed(email))?.state).toBe("invited")
  await say("Switch Max off", [call("user_switch_off", { id })])
  expect((await listed(email))?.state).toBe("off")
  await say("Yes", [call("user_switch_on", { id })], {
    history: [
      { role: "user", text: "Let Max in again" },
      { role: "agent", text: "Shall I switch him on?" },
    ],
  })
  expect((await listed(email))?.state).toBe("invited")
  await say("He is called Maximilian, not Max", [
    call("user_rename", { id, firstName: "Maximilian", lastName: "" }),
  ])
  expect(await listed(email)).toMatchObject({ firstName: "Maximilian" })
})

it("takes no change from a program outside the chat, also with the super user's token", async () => {
  const input = { firstName: "Ruth", lastName: "", email: "cli@example.com" }
  for (const via of ["mcp", "cli", "http"] as const)
    expect(
      await invoke("user_add", input, {
        ...{ viewer: OWNER, tools, via, conversation: null },
      })
    ).toMatchObject({ status: 403, refusal: { reason: "only_in_chat" } })
  expect(await listed(input.email)).toBeUndefined()
})

it("offers a member none of them and refuses each", async () => {
  const asker = {
    viewer: MEMBER,
    tools,
    via: "app",
    conversation: null,
    words: { said: ["Add me@example.com, Ruth"], hasRead: false },
  } as const
  const names = listFor(asker).map(({ name }) => name)
  for (const name of ["users_list", ...CHANGES]) {
    expect(names).not.toContain(name)
    expect(
      await invoke(
        name,
        { id: "x", firstName: "R", email: "r@example.com" },
        asker
      )
    ).toMatchObject({ ok: false, status: 403 })
  }
})
