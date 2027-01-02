import type { CodingState } from "@ktrader/agent/sessions"
import { expect, it } from "vitest"

import type { TurnSent } from "../../lib/agent/conversation"
import { SESSION_STATUSES } from "../../lib/agent/sessions"

import {
  endingOf,
  GONE_AFTER_MS,
  isPutAway,
  noteOf,
  standingOfChat,
  standingOfCoding,
} from "./session-status"

const coding = (
  state: CodingState,
  more: { problem?: string; question?: string | null } = {}
) => standingOfCoding({ state, problem: null, updatedTs: 7, ...more })

it("takes the state of a coding session from its server", () => {
  expect(coding("working").status).toBe("working")
  expect(coding("queued").status).toBe("queued")
  expect(coding("done").status).toBe("done")
  expect(coding("stopped").status).toBe("stopped")
  expect(coding("failed", { problem: "No credit\n is left." })).toEqual({
    status: "failed",
    note: "No credit is left.",
    sinceTs: 7,
  })
})

it("waits only for a stored question, once the session rests", () => {
  const question = "Mint or blue?"
  expect(coding("done", { question })).toMatchObject({
    status: "waiting",
    note: question,
  })
  expect(coding("working", { question }).status).toBe("working")
  expect(coding("queued", { question }).status).toBe("queued")
  // A server that does not know questions yet.
  expect(coding("done").status).toBe("done")
  expect(coding("done", { question: null }).status).toBe("done")
})

const end = (ok: boolean, text = ""): TurnSent => ({
  ...{ type: "end", ok, text, costUsd: null, models: [] },
})
const QUESTION: TurnSent = { type: "question", text: "Which one?" }

it("says how an answer ended, and nothing of it is guessed from words", () => {
  const done = (...events: TurnSent[]) => endingOf({ state: "done", events })
  expect(done(end(true, "Which one?")).status).toBe("done")
  expect(done(QUESTION, end(true))).toEqual({
    status: "waiting",
    note: "Which one?",
  })
  // A question whose answer then failed is a failure.
  expect(
    endingOf({ state: "failed", events: [QUESTION, end(false, "No credit.")] })
  ).toEqual({ status: "failed", note: "No credit." })
  expect(endingOf({ state: "stopped", events: [QUESTION] }).status).toBe(
    "stopped"
  )
})

it("does not show an answer as at work for ever when nobody goes on with it", () => {
  const entry = { status: "working", note: null, updatedTs: 1_000 } as const
  const answer = { state: "running", events: [], aliveTs: 5_000 } as const
  const at = (now: number, of: Parameters<typeof standingOfChat>[1]) =>
    standingOfChat(entry, of, now)
  expect(at(5_000 + GONE_AFTER_MS - 1, { ...answer, events: [] }).status).toBe(
    "working"
  )
  expect(at(5_000 + GONE_AFTER_MS, { ...answer, events: [] })).toEqual({
    status: "failed",
    note: "The server stopped in the middle of this answer.",
    sinceTs: 5_000 + GONE_AFTER_MS,
  })
  // Nobody has begun with it.
  expect(at(1_000, null).status).toBe("working")
  expect(at(1_000 + GONE_AFTER_MS, null).status).toBe("failed")
})

it("brings an archived session back when it fails or asks after that", () => {
  for (const status of SESSION_STATUSES) {
    const comesBack = status === "waiting" || status === "failed"
    const at = (sinceTs: number) => ({ status, note: null, sinceTs })
    expect(isPutAway(null, at(5)), status).toBe(false)
    expect(isPutAway(10, at(5)), status).toBe(true)
    expect(isPutAway(10, at(11)), status).toBe(!comesBack)
  }
})

it("keeps a note to one short line", () => {
  expect(noteOf(" ")).toBeNull()
  expect(noteOf(null)).toBeNull()
  expect(noteOf("a".repeat(500))).toHaveLength(161)
})
