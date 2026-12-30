import type { ApprovalCard } from "@ktrader/capabilities/approval"
import { expect, it } from "vitest"

import { isTurnAsked, type TurnSent } from "./conversation"
import {
  ask,
  historyOf,
  parseThread,
  receive,
  type Thread,
  waitingIn,
  withCard,
} from "./thread"

const EMPTY: Thread = { id: "talk", items: [] }
const card: ApprovalCard = {
  id: "one",
  title: "Start the bot",
  summary: "Start the bot on paper.",
  details: [],
  via: "app",
  askedTs: 0,
  endsTs: 600_000,
  state: "waiting",
  byAgent: false,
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

it("keeps one card for a request, in its newest state", () => {
  const asked = after(EMPTY, { type: "approval", approval: card })
  expect(waitingIn(asked, 1)).toEqual(["one"])
  expect(waitingIn(asked, 600_000)).toEqual([])
  const done = withCard(asked, { ...card, state: "done" }, false)
  expect(done.items).toHaveLength(1)
  expect(waitingIn(done, 1)).toEqual([])
  expect(withCard(EMPTY, card, false)).toEqual(EMPTY)
})

it("sends a history that the server takes, however long the talk was", () => {
  let thread = EMPTY
  for (let turn = 0; turn < 60; turn++)
    thread = after(
      ask(thread, "x".repeat(3_000)),
      { type: "text", text: "y".repeat(20_000) },
      { type: "event", text: "The owner declined." }
    )
  expect(
    isTurnAsked({
      conversation: thread.id,
      message: "Go on",
      history: historyOf(thread),
      shown: [],
    })
  ).toBe(true)
  expect(JSON.stringify(historyOf(thread)).length).toBeLessThan(600_000)
})

it("starts anew when what was stored is not a conversation", () => {
  expect(parseThread(JSON.stringify(EMPTY))).toEqual(EMPTY)
  for (const text of [null, "", "{", "[]", '{"id":1}'])
    expect(parseThread(text)).toBeNull()
})
