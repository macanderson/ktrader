import { beforeEach, expect, it } from "vitest"

import type { TurnSent } from "../../lib/agent/conversation"
import { OWNER, type TestTools, testTools } from "../testing/tools"

import { endingOf, keepingAnswer } from "./kept-answer"
import { allRows } from "./session-list"
import { transcriptsOf } from "./transcripts"

let tools: TestTools
beforeEach(() => {
  tools = testTools()
})
const end = (ok: boolean, text = ""): TurnSent => ({
  ...{ type: "end", ok, text, costUsd: null, models: [] },
})
const QUESTION: TurnSent = { type: "question", text: "Which one?" }

/** Keeps an answer of these parts, and says what the list shows afterwards. */
async function keep(
  parts: TurnSent[],
  controller = new AbortController()
): Promise<{ shown: TurnSent[]; row: unknown }> {
  const shown: TurnSent[] = []
  await keepingAnswer(
    { conversation: "talk", id: "t1", message: "Look at it", history: [] },
    { viewer: OWNER, tools },
    { show: (event) => shown.push(event), signal: controller.signal },
    (send) => {
      for (const part of parts) send(part)
      return Promise.resolve()
    }
  )
  const { rows } = await allRows({ viewer: OWNER, tools })
  return { shown, row: rows.find(({ id }) => id === "talk") }
}

it("says how an answer ended, and nothing of it is guessed from words", () => {
  expect(endingOf([end(true, "Which one?")])).toEqual({ status: "done" })
  expect(endingOf([QUESTION, end(true)])).toEqual({
    ...{ status: "waiting", note: "Which one?" },
  })
  // A question whose answer then failed is a failure.
  expect(endingOf([QUESTION, end(false, "No credit.")])).toEqual({
    ...{ status: "failed", note: "No credit." },
  })
  expect(endingOf([{ type: "text", text: "Half" }]).status).toBe("failed")
})

it("keeps the message and the answer, and waits after a question", async () => {
  const { shown, row } = await keep([QUESTION, end(true, "Which one?")])
  expect(shown).toHaveLength(2)
  expect(row).toMatchObject({
    ...{ title: "Look at it", status: "waiting", note: "Which one?" },
  })
  const read = await transcriptsOf(tools.store, OWNER).read("talk", 10)
  expect(read).toMatchObject({
    turns: [{ id: "t1", message: "Look at it", events: shown }],
  })
})

it("counts an answer that somebody stopped as stopped", async () => {
  const controller = new AbortController()
  controller.abort()
  const { row } = await keep([end(false, "The request broke off.")], controller)
  expect(row).toMatchObject({ status: "stopped", note: null })
})

it("gives the answer even when nothing can be written down", async () => {
  tools.store.write = () => Promise.reject(new Error("full"))
  const shown: TurnSent[] = []
  await keepingAnswer(
    { conversation: "talk", id: "t1", message: "Look", history: [] },
    { viewer: OWNER, tools },
    {
      show: (event) => shown.push(event),
      signal: new AbortController().signal,
    },
    (send) => Promise.resolve(send(end(true, "Done.")))
  )
  expect(shown).toHaveLength(1)
})
