import type { ApprovalCard } from "@ktrader/capabilities/approval"
import { expect, it } from "vitest"

import { isTurnAsked, type TurnSent } from "./conversation"
import {
  answersOf,
  arrive,
  ask,
  historyOf,
  parseThread,
  receive,
  type Thread,
  threadOf,
} from "./thread"

const EMPTY: Thread = { id: "talk", items: [] }
const card: ApprovalCard = {
  id: "one",
  title: "Start the bot",
  summary: "Start the bot on paper.",
  details: [],
  via: "app",
  askedTs: 0,
  state: "running",
  outcome: null,
}
const after = (thread: Thread, ...sent: TurnSent[]): Thread =>
  sent.reduce(receive, thread)
const end = {
  type: "end" as const,
  ok: true,
  costUsd: 0.01,
  models: ["a/b"],
}

it("puts the pieces of an answer together", () => {
  const { items } = after(
    ask(EMPTY, "Hello"),
    { type: "answer", again: false },
    { type: "text", text: "Hi " },
    { type: "text", text: "there" },
    { ...end, text: "Hi there" }
  )
  expect(items).toEqual([
    { kind: "user", text: "Hello" },
    { kind: "agent", text: "Hi there" },
    { kind: "cost", costUsd: 0.01, models: ["a/b"] },
  ])
})

it("drops the words of an attempt that broke off", () => {
  const { items } = after(
    EMPTY,
    { type: "answer", again: false },
    { type: "text", text: "Half" },
    { type: "answer", again: true },
    { type: "text", text: "Whole" }
  )
  expect(items).toEqual([{ kind: "agent", text: "Whole" }])
})

it("leaves no tool running and no empty answer when a turn ends badly", () => {
  const { items } = after(
    EMPTY,
    { type: "answer", again: false },
    { type: "tool", id: "t", title: "Read", state: "started" },
    { ...end, ok: false, text: "No answer.", models: [] }
  )
  expect(items).toEqual([
    { kind: "tool", id: "t", title: "Read", state: "failed" },
    { kind: "problem", text: "No answer." },
  ])
})

it("keeps one card for a change, in its newest state", () => {
  const { items } = after(
    EMPTY,
    { type: "approval", approval: card },
    { type: "approval", approval: { ...card, state: "done" } }
  )
  expect(items).toMatchObject([
    { kind: "approval", approval: { state: "done" } },
  ])
})

it("goes on with a conversation from before changes happened at once", () => {
  const stored = {
    id: "talk",
    items: [
      {
        kind: "approval",
        approval: {
          ...card,
          endsTs: 600_000,
          state: "waiting",
          byAgent: false,
        },
      },
      { kind: "event", text: "The owner declined." },
    ],
  }
  const thread = parseThread(JSON.stringify(stored))
  expect(thread?.items).toHaveLength(2)
  // An open tab of that version still names its cards.
  expect(
    isTurnAsked({
      conversation: "talk",
      message: "Go on",
      history: historyOf(thread ?? EMPTY),
      shown: ["one"],
    })
  ).toBe(true)
})

it("sends a history that the server takes, however long the talk was", () => {
  let thread = EMPTY
  for (let turn = 0; turn < 60; turn++)
    thread = after(ask(thread, "x".repeat(3_000)), {
      type: "text",
      text: "y".repeat(20_000),
    })
  expect(
    isTurnAsked({
      conversation: thread.id,
      message: "Go on",
      history: historyOf(thread),
    })
  ).toBe(true)
  expect(JSON.stringify(historyOf(thread)).length).toBeLessThan(600_000)
})

it("keeps what was picked for a conversation", () => {
  const thread = { ...EMPTY, picked: { model: "claude-opus-5-6" } }
  expect(parseThread(JSON.stringify(thread))).toEqual(thread)
})

it("starts anew when what was stored is not a conversation", () => {
  expect(parseThread(JSON.stringify(EMPTY))).toEqual(EMPTY)
  for (const text of [null, "", "{", "[]", '{"id":1}'])
    expect(parseThread(text)).toBeNull()
})

it("keeps the input of a step when its output comes, and a thought before its answer", () => {
  const step = { type: "tool", id: "1", title: "Read the journal" } as const
  const { items } = after(
    EMPTY,
    { type: "thinking", text: "Look " },
    { type: "thinking", text: "first." },
    { type: "text", text: "One moment." },
    { ...step, state: "started", input: "{}", isChange: true },
    { ...step, state: "done", output: "[]", ms: 5 }
  )
  expect(items).toEqual([
    { kind: "agent", text: "One moment.", thinking: "Look first." },
    {
      kind: "tool",
      id: "1",
      title: "Read the journal",
      state: "done",
      input: "{}",
      isChange: true,
      output: "[]",
      ms: 5,
    },
  ])
})

it("forgets the outputs of the oldest steps before the tab's storage is full", () => {
  const steps = Array.from({ length: 12 }, (_, index): TurnSent => ({
    type: "tool",
    id: `${index}`,
    title: "Read",
    state: "done",
    output: "x".repeat(40_000),
  }))
  // A call is always begun before it ends.
  const begun = steps.map((step) => ({ ...step, state: "started" }) as TurnSent)
  const { items } = after(EMPTY, ...begun, ...steps)
  expect(items).toHaveLength(12)
  expect(items[0]).not.toHaveProperty("output")
  expect(items.at(-1)).toHaveProperty("output")
  expect(JSON.stringify(items).length).toBeLessThan(310_000)
})

it("shows what the server kept as it was, and runs nothing", () => {
  const thread = threadOf({
    ...{ id: "talk", earlier: 2, place: { turn: 3, parts: 2 } },
    from: { id: "old", title: "Before", isThere: true },
    before: [
      { role: "user", text: "Hi" },
      { role: "event", text: "A chart was drawn." },
      { role: "agent", text: "Hello" },
    ],
    turns: [
      {
        ...{ id: "t1", askedTs: 1, message: "Draw it" },
        events: [
          { type: "answer", again: false },
          { type: "text", text: "Here." },
          { type: "tool", id: "x", title: "Draw a chart", state: "started" },
          { type: "question", text: "Another?" },
          { ...end, text: "Another?" },
        ],
      },
      {
        ...{ id: "t2", askedTs: 2, message: "No" },
        events: [
          { ...end, text: "Stopped.", ok: false, isStopped: true, models: [] },
        ],
      },
    ],
  })
  expect(thread).toMatchObject({
    ...{ from: { id: "old" }, earlier: 2, place: { turn: 3, parts: 2 } },
  })
  expect(thread).not.toHaveProperty("running")
  expect(thread.items.slice(3)).toMatchObject([
    { kind: "user", text: "Draw it", turn: "t1" },
    { kind: "agent", text: "Here." },
    { kind: "tool", state: "failed" },
    { kind: "question", text: "Another?" },
    { kind: "cost" },
    { kind: "user", text: "No", turn: "t2" },
  ])
  // A tab keeps all of it.
  expect(parseThread(JSON.stringify(thread))).toEqual(thread)
  expect(historyOf(thread).at(-2)).toEqual({ role: "agent", text: "Another?" })
})

it("knows each whole answer, and where a branch from it ends", () => {
  const items: Thread["items"] = [
    { kind: "user", text: "One" },
    { kind: "agent", text: "First." },
    { kind: "tool", id: "x", title: "Look", state: "done" },
    { kind: "agent", text: "Second." },
    { kind: "cost", costUsd: 1, models: [] },
    { kind: "user", text: "Two" },
    { kind: "problem", text: "It failed." },
    { kind: "user", text: "Three", turn: "t3" },
    { kind: "question", text: "Which?" },
  ]
  expect([...answersOf({ items })]).toEqual([
    [3, { text: "First.\n\nSecond.", after: { said: 3 } }],
    [8, { text: "Which?", after: { turn: "t3" } }],
  ])
})

it("takes each part once, also from two connections", () => {
  const at = (parts: number) => ({ turn: 0, parts })
  const parts = [
    { type: "asked", id: "m", text: "Hello" },
    { type: "text", text: "Hi" },
    { ...end, text: "Hi" },
  ] as const
  let thread: Thread = { ...EMPTY, pending: { id: "m", text: "Hello" } }
  for (const [index, part] of [...parts.entries(), ...parts.entries()])
    thread = arrive(thread, part, at(index + 1))
  expect(thread.items.map(({ kind }) => kind)).toEqual([
    "user",
    "agent",
    "cost",
  ])
  expect(thread).not.toHaveProperty("pending")
  expect(thread).not.toHaveProperty("running")
  expect(thread.place).toEqual(at(3))
})

it("tells the model of a change that an answer made and never spoke of", () => {
  const thread = after(EMPTY, {
    type: "approval",
    approval: { ...card, state: "done", outcome: "Started the bot." },
  })
  expect(historyOf(thread)).toEqual([
    { role: "event", text: "Start the bot: Started the bot." },
  ])
})

it("keeps the input of a change whose outcome nobody knows, also once it was stored", () => {
  const step = { type: "tool", id: "1", title: "Start the bot" } as const
  const thread = after(
    EMPTY,
    { type: "thinking", text: "It is off." },
    { ...step, state: "started", input: "{}", isChange: true },
    { ...step, state: "unknown" },
    { ...end, ok: false, text: "It could not go on." }
  )
  expect(thread.items.slice(0, 2)).toEqual([
    { kind: "agent", text: "", thinking: "It is off." },
    {
      kind: "tool",
      id: "1",
      title: "Start the bot",
      state: "unknown",
      input: "{}",
      isChange: true,
    },
  ])
  expect(parseThread(JSON.stringify(thread))).toEqual(thread)
})

it("goes on without what it does not know, as from a newer server", () => {
  const thread: Thread = { id: "talk", items: [] }
  expect(receive(thread, { type: "later" } as never)).toBe(thread)
})
