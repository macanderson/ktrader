import { StellaError } from "@ktrader/agent/stella"
import type { Viewer } from "@ktrader/db"
import { beforeEach, expect, it } from "vitest"

import type { TurnSent } from "../../lib/agent/conversation"
import type { SessionRow, SessionsAsked } from "../../lib/agent/sessions"
import type { Context } from "../capabilities/handler"
import { codingSession, testCoding } from "../testing/coding"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { keepingAnswer } from "./kept-answer"
import {
  archiveSession,
  branchConversation,
  deleteSession,
  keepConversation,
  listSessions,
  readCodingShown,
  readConversation,
  sendToCoding,
  setSessionTopic,
} from "./session-list"
import { GONE_AFTER_MS } from "./session-status"

const SOMEBODY: Viewer = { userId: "somebody", role: "owner" }
const ALL: SessionsAsked = {
  ...{ kind: "all", by: "time", archived: true, rows: {}, limit: 10 },
}

let tools: TestTools
let context: Context
beforeEach(() => {
  tools = testTools()
  context = { viewer: OWNER, tools }
})

const end = (more: Partial<Extract<TurnSent, { type: "end" }>> = {}) =>
  ({
    ...{ type: "end", ok: true, text: "", costUsd: 0.01, models: ["m"] },
    ...more,
  }) as TurnSent

/** One message and the answer to it, as the route keeps them. */
async function talk(
  conversation: string,
  id: string,
  message: string,
  events: TurnSent[] = [{ type: "text", text: `Re: ${message}` }, end()],
  of = context
): Promise<void> {
  await keepingAnswer(
    { conversation, id, message, history: [] },
    of,
    { show: () => undefined, signal: new AbortController().signal },
    (send) => {
      for (const event of events) send(event)
      return Promise.resolve()
    }
  )
}
async function rows(
  asked: Partial<SessionsAsked> = {},
  of = context
): Promise<SessionRow[]> {
  const { groups } = await listSessions({ ...ALL, ...asked }, of)
  return groups.flatMap((group) => group.rows)
}
const row = async (id: string, of = context) =>
  (await rows({}, of)).find((one) => one.id === id)
const words = async (id: string) => {
  const read = await readConversation(id, 30, context)
  return read.ok
    ? [
        ...read.value.before.map(({ text }) => text),
        ...read.value.turns.map(({ message }) => message),
      ]
    : read.refusal.reason
}
const problemOf = async (answer: Promise<{ ok: boolean }>) => {
  const told = (await answer) as { refusal?: { reason: string } }
  return told.refusal?.reason ?? null
}

it("lists conversations and coding sessions in one list, with their costs", async () => {
  tools.coding = testCoding([
    codingSession({ updatedTs: NOW - 1, costUsd: 2 }),
    codingSession({ id: "code2", updatedTs: NOW - 2, isCostReported: false }),
  ]).server
  await talk("talk1", "t1", "How are the bots doing?")
  const shown = await listSessions(ALL, context)
  expect(shown).toMatchObject({
    coding: { count: 2, costUsd: 2.25, isCostReported: false },
    archived: 0,
    problem: null,
  })
  expect(await rows()).toMatchObject([
    {
      ...{ kind: "chat", id: "talk1", title: "How are the bots doing?" },
      ...{ topic: "strategies", status: "done", coding: null },
    },
    { kind: "coding", id: "code1", topic: "app", coding: { costUsd: 2 } },
    { kind: "coding", id: "code2", coding: { isCostReported: false } },
  ])
  expect(await rows({ kind: "coding" })).toHaveLength(2)
})

it("shows the conversations also when the server for coding sessions is away", async () => {
  await talk("talk1", "t1", "Hello")
  tools.coding = {
    ...testCoding([]).server,
    list: () => Promise.reject(new StellaError("It is away.", 502)),
  }
  expect(await listSessions(ALL, context)).toMatchObject({
    groups: [{ rows: [{ id: "talk1" }] }],
    coding: null,
    problem: expect.stringContaining("did not answer") as string,
  })
})

it("says what an answer left behind", async () => {
  await talk("good", "t1", "One")
  await talk("bad", "t1", "Two", [end({ ok: false, text: "No credit." })])
  const question: TurnSent = { type: "question", text: "Mint or blue?" }
  await talk("asks", "t1", "Three", [question, end()])
  expect(await row("good")).toMatchObject({ status: "done", note: null })
  expect(await row("bad")).toMatchObject({
    status: "failed",
    note: "No credit.",
  })
  expect(await row("asks")).toMatchObject({
    status: "waiting",
    note: "Mint or blue?",
  })
  // The next message answers it.
  await talk("asks", "t2", "Mint.")
  expect(await row("asks")).toMatchObject({ status: "done", note: null })
})

it("is at work while an answer is written, and failed when its server died", async () => {
  let finish = (): void => undefined
  const work = keepingAnswer(
    { conversation: "talk1", id: "t1", message: "Hello", history: [] },
    context,
    { show: () => undefined, signal: new AbortController().signal },
    () => new Promise<void>((resolve) => (finish = resolve))
  )
  await expect.poll(async () => (await row("talk1"))?.status).toBe("working")
  expect(
    await problemOf(deleteSession({ kind: "chat", id: "talk1" }, context))
  ).toBe("working")
  expect(
    await problemOf(
      branchConversation("talk1", { turn: "t1" }, "talk2", context)
    )
  ).toBe("not_over")
  tools.clock.now += GONE_AFTER_MS
  expect(await row("talk1")).toMatchObject({ status: "failed" })
  finish()
  await work
})

it("calls an answer that the owner stopped neither done nor failed", async () => {
  const stop = new AbortController()
  await keepingAnswer(
    { conversation: "talk1", id: "t1", message: "Hello", history: [] },
    context,
    { show: () => undefined, signal: stop.signal },
    (send) => {
      send({ type: "text", text: "I am" })
      stop.abort()
      send(end({ ok: false, text: "The answer was stopped." }))
      return Promise.resolve()
    }
  )
  expect(await row("talk1")).toMatchObject({ status: "stopped", note: null })
})

it("answers also when nothing can be written down", async () => {
  const shown: TurnSent[] = []
  const broken = () => Promise.reject(new Error("The storage is away."))
  tools.store = { ...tools.store, read: broken, write: broken }
  await keepingAnswer(
    { conversation: "talk1", id: "t1", message: "Hello", history: [] },
    context,
    {
      show: (event) => shown.push(event),
      signal: new AbortController().signal,
    },
    (send) => Promise.resolve(send(end()))
  )
  expect(shown).toHaveLength(1)
})

it("keeps what was archived out of the list until it fails or is written to", async () => {
  const { server, sessions } = testCoding([codingSession({ state: "working" })])
  tools.coding = server
  await talk("talk1", "t1", "Hello")
  tools.clock.now += 1_000
  const chat = { kind: "chat", id: "talk1" } as const
  const code = { kind: "coding", id: "code1" } as const
  for (const name of [chat, code])
    expect(await archiveSession(name, true, context)).toMatchObject({
      ok: true,
    })
  expect(await rows({ archived: false })).toEqual([])
  expect((await listSessions(ALL, context)).archived).toBe(2)
  // Archiving stopped nothing. It goes on, ends well and stays away.
  expect(await row("code1")).toMatchObject({
    status: "working",
    isArchived: true,
  })
  sessions[0] = codingSession({ updatedTs: NOW + 5_000 })
  expect(await row("code1")).toMatchObject({ isArchived: true })
  sessions[0] = codingSession({ updatedTs: NOW + 5_000, question: "Blue?" })
  expect(await row("code1")).toMatchObject({
    status: "waiting",
    isArchived: false,
  })
  sessions[0] = codingSession()
  await sendToCoding("code1", "Go on.", context)
  expect(await row("code1")).toMatchObject({ isArchived: false })
  await talk("talk1", "t2", "Again")
  expect(await row("talk1")).toMatchObject({ isArchived: false })
  await archiveSession(chat, true, context)
  await archiveSession(chat, false, context)
  expect(await row("talk1")).toMatchObject({ isArchived: false })
})

it("keeps the topic that the owner chose", async () => {
  tools.coding = testCoding([codingSession()]).server
  expect(await row("code1")).toMatchObject({ topic: "app" })
  await setSessionTopic({ kind: "coding", id: "code1" }, "account", context)
  expect(await row("code1")).toMatchObject({ topic: "account" })
})

it("branches from an answer, with what was said up to it and nothing after", async () => {
  await talk("talk1", "t1", "One")
  await talk("talk1", "t2", "Two")
  await talk("talk1", "t3", "Three")
  const branch = () =>
    branchConversation("talk1", { turn: "t2" }, "talk2", context)
  expect(await branch()).toEqual({ ok: true, value: "talk2" })
  // Pressed twice, it is still one.
  expect(await branch()).toMatchObject({ ok: true })
  expect(await words("talk2")).toEqual(["One", "Two"])
  expect(await words("talk1")).toEqual(["One", "Two", "Three"])
  const read = await readConversation("talk2", 30, context)
  expect(read).toMatchObject({
    value: {
      from: { id: "talk1", title: "One", isThere: true },
      turns: [{}, { events: [{ type: "text", text: "Re: Two" }, {}] }],
    },
  })
  // They go separate ways.
  await talk("talk2", "t9", "Else")
  expect(await words("talk1")).toHaveLength(3)
  expect(
    await problemOf(
      branchConversation("talk1", { turn: "gone" }, "talk3", context)
    )
  ).toBe("no_answer")
  // The name of what it came from stays, without a way there.
  await deleteSession({ kind: "chat", id: "talk1" }, context)
  expect(await row("talk2")).toMatchObject({
    from: { title: "One", isThere: false },
  })
  expect(await words("talk2")).toEqual(["One", "Two", "Else"])
})

it("takes in a conversation that only the browser had, once", async () => {
  const said = [
    { role: "user" as const, text: "Hi" },
    { role: "agent" as const, text: "Hello" },
    { role: "user" as const, text: "And now?" },
    { role: "agent" as const, text: "Nothing" },
  ]
  await keepConversation("old", said, context)
  await keepConversation("old", said.slice(0, 1), context)
  expect(await words("old")).toEqual(["Hi", "Hello", "And now?", "Nothing"])
  expect(await row("old")).toMatchObject({ title: "Hi", status: "done" })
  await branchConversation("old", { said: 2 }, "new", context)
  expect(await words("new")).toEqual(["Hi", "Hello"])
  for (const wrong of [1, 9])
    expect(
      await problemOf(
        branchConversation("old", { said: wrong }, "other", context)
      )
    ).toBe("no_answer")
})

it("deletes a conversation with all that is stored of it", async () => {
  await talk("talk1", "t1", "One")
  await talk("talk10", "t1", "Ten")
  await deleteSession({ kind: "chat", id: "talk1" }, context)
  const { documents } = await tools.store.list("agent/")
  expect(documents.map(({ name }) => name)).toEqual([
    "agent/owner/chats/talk10.json",
    "agent/owner/chats/talk10/t1.json",
    "agent/owner/sessions.json",
  ])
  expect(
    await problemOf(deleteSession({ kind: "chat", id: "talk1" }, context))
  ).toBe("no_session")
})

it("deletes a coding session on its server, and its cost stays in the total", async () => {
  const { server, calls } = testCoding([
    codingSession({ state: "working", costUsd: 3 }),
  ])
  tools.coding = server
  const name = { kind: "coding", id: "code1" } as const
  expect(await deleteSession(name, context)).toMatchObject({ ok: true })
  expect(calls).toContain("remove code1")
  expect(await listSessions(ALL, context)).toMatchObject({
    groups: [],
    coding: { count: 1, costUsd: 3 },
  })
  expect(await problemOf(deleteSession(name, context))).toBe("coding")
})

it("refuses to delete on a server that cannot, and stops nothing there", async () => {
  const { server, calls } = testCoding([codingSession()], { isOld: true })
  tools.coding = server
  expect(
    await problemOf(deleteSession({ kind: "coding", id: "code1" }, context))
  ).toBe("old_server")
  expect(calls.filter((call) => !call.startsWith("read"))).toEqual([])
  expect(await row("code1")).toBeDefined()
})

it("reads the end of a coding session and what is older, on any server", async () => {
  const entries = Array.from({ length: 7 }, (_, n) => ({
    ...{ kind: "said" as const, text: `Word ${n}` },
  }))
  for (const isOld of [false, true]) {
    tools.coding = testCoding([codingSession()], { entries, isOld }).server
    const end = await readCodingShown("code1", { last: 3 }, context)
    expect(end).toMatchObject({
      value: { from: 4, next: 7, row: { id: "code1" } },
    })
    const older = await readCodingShown(
      "code1",
      { last: 3, before: 4 },
      context
    )
    expect(older).toMatchObject({
      value: { from: 1, entries: [{ text: "Word 1" }, {}, {}] },
    })
  }
})

it("never reaches the sessions of somebody else", async () => {
  await talk("talk1", "t1", "Secret")
  const other: Context = { viewer: SOMEBODY, tools }
  const name = { kind: "chat", id: "talk1" } as const
  expect(await rows({}, other)).toEqual([])
  for (const answer of [
    readConversation("talk1", 30, other),
    archiveSession(name, true, other),
    setSessionTopic(name, "app", other),
    deleteSession(name, other),
    branchConversation("talk1", { turn: "t1" }, "talk2", other),
  ])
    expect(await problemOf(answer)).toBe("no_session")
  expect(await words("talk1")).toEqual(["Secret"])
  // A document that lies in the wrong place is not shown either.
  const moved = await tools.store.read("agent/owner/sessions.json")
  await tools.store.write(
    "agent/somebody/sessions.json",
    moved?.body ?? new Uint8Array()
  )
  await expect(rows({}, other)).rejects.toThrow("belongs to somebody else")
})
