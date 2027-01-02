/** The list of sessions for agents, through the one way in. `session-list.test.ts` has the rest. */
import { beforeEach, expect, it } from "vitest"

import { sessionBookOf } from "../agent/session-book"
import { transcriptsOf } from "../agent/transcripts"
import { codingSession, testCoding } from "../testing/coding"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"
import { readApprovals } from "./store"

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  const transcripts = transcriptsOf(tools.store, OWNER)
  await transcripts.addMessage("talk1", [], {
    ...{ id: "t1", askedTs: NOW, message: "Draw Bitcoin" },
  })
  await transcripts.saveAnswer("talk1", "t1", {
    state: "done",
    aliveTs: NOW,
    events: [
      { type: "answer", again: false },
      { type: "text", text: "Here it is." },
      { type: "tool", id: "x", title: "Draw a chart", state: "done" },
    ],
  })
  const book = sessionBookOf(tools.store, OWNER)
  await book.began("talk1", "Draw Bitcoin", NOW)
  await book.ended("talk1", { status: "done" }, NOW)
})
const done = async (name: string, input: object): Promise<unknown> => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value
}

it("lists, archives, moves, branches and deletes, and writes each change down", async () => {
  tools.coding = testCoding([codingSession()]).server
  expect(await done("session_list", { limit: 1 })).toMatchObject({
    sessions: [{ id: "code1", kind: "coding" }],
    next: expect.any(String) as string,
    codingCost: { count: 1, costUsd: 0.25 },
  })
  const chat = { kind: "chat", id: "talk1" }
  await done("session_topic_set", { ...chat, topic: "app" })
  expect(await done("session_list", { kind: "chat" })).toMatchObject({
    sessions: [{ topic: "app" }],
  })
  await done("session_archive", chat)
  expect(await done("session_list", { kind: "chat" })).toMatchObject({
    sessions: [],
  })
  expect(
    await done("conversation_branch", { id: "talk1", turn: "t1" })
  ).toMatchObject({ done: expect.stringMatching(/^Began the/) as string })
  await done("session_delete", chat)
  expect(await done("session_list", { kind: "chat" })).toMatchObject({
    sessions: [{ title: "Draw Bitcoin", from: { isThere: false } }],
  })
  // What was done stays, with the name of what is gone.
  const changes = await readApprovals(tools.store, OWNER)
  expect(
    changes.find(({ capability }) => capability === "session_delete")
  ).toMatchObject({
    state: "done",
    details: [{ value: "Draw Bitcoin (talk1)" }, {}],
  })
})

it("reads a conversation in words", async () => {
  expect(await done("conversation_read", { id: "talk1" })).toMatchObject({
    title: "Draw Bitcoin",
    earlier: 0,
    messages: [
      {
        ...{ id: "t1", message: "Draw Bitcoin", answer: "Here it is." },
        tools: ["Draw a chart"],
      },
    ],
  })
})

it("lists coding sessions a page at a time, without the archived ones", async () => {
  const sessions = Array.from({ length: 5 }, (_, n) =>
    codingSession({ id: `code${n}`, updatedTs: NOW - n })
  )
  tools.coding = testCoding(sessions).server
  await done("session_archive", { kind: "coding", id: "code1" })
  const page = (await done("coding_list", { limit: 3 })) as {
    sessions: { id: string }[]
    next: string
  }
  expect(page.sessions.map(({ id }) => id)).toEqual(["code0", "code2", "code3"])
  expect(page).toMatchObject({ cost: { count: 5, costUsd: 1.25 } })
  expect(
    await done("coding_list", { limit: 3, cursor: page.next })
  ).toMatchObject({ sessions: [{ id: "code4" }], next: null })
  expect(await done("coding_list", { archived: true })).toMatchObject({
    sessions: [{ id: "code1", isArchived: true }],
  })
})
