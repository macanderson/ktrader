import { generateKeyPairSync } from "node:crypto"

import { describe, expect, it } from "vitest"

import { askIndexList } from "./index-list"
import { ScriptLine } from "./testing/script-line"
import { StepClock } from "./testing/step-clock"
import type { Row } from "./wire"

const NOON = Date.UTC(2026, 11, 30, 12)
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2_048 })
const credentials = { keyId: "test-key", privateKey }

/*
 * The four messages as Kalshi's documentation shows them, read on 30 December 2026:
 * https://docs.kalshi.com/websockets/cfbenchmarks-value
 */
const SUBSCRIBE = {
  id: 1,
  cmd: "subscribe",
  params: { channels: ["cfbenchmarks_value"] },
}
const SUBSCRIBED = {
  id: 1,
  type: "subscribed",
  msg: { channel: "cfbenchmarks_value", sid: 1 },
}
const QUESTION = {
  id: 2,
  cmd: "update_subscription",
  params: { sid: 1, action: "indexlist" },
}
const ANSWER = {
  type: "cfbenchmarks_value_indexlist",
  sending_ts_ms: 1_669_149_841_234,
  id: 2,
  sid: 1,
  seq: 1,
  msg: { index_ids: ["BRTI", "ETHUSD_RTI"] },
}

/** Asks over a line that goes nowhere. `answer` stays undefined until there is one. */
function ask() {
  const line = new ScriptLine()
  const clock = new StepClock(NOON)
  const asked: { answer?: readonly string[] | null } = {}
  const done = askIndexList({
    credentials,
    dial: line.dial,
    timers: clock.timers,
    now: clock.now,
  }).then((ids) => {
    asked.answer = ids
    return ids
  })
  return { line, clock, asked, done }
}

/** The same, up to the question: Kalshi has opened the channel. */
function askedOn(subscribed: Row = SUBSCRIBED) {
  const question = ask()
  question.line.open()
  question.line.hear(subscribed)
  return question
}

describe("askIndexList", () => {
  it("asks the way the documentation shows it, and reads the documented answer", async () => {
    const { line, clock, done } = ask()
    line.open()
    expect(line.sent).toEqual([SUBSCRIBE])
    line.hear(SUBSCRIBED)
    expect(line.sent).toEqual([SUBSCRIBE, QUESTION])
    line.hear(ANSWER)
    expect(await done).toEqual(["BRTI", "ETHUSD_RTI"])
    // One line, closed after the answer, and nothing more is ever sent.
    clock.runUntil(NOON + 60_000)
    expect(line.dialed).toBe(1)
    expect(line.sent).toHaveLength(2)
  })

  it("takes the number that Kalshi gave the subscription, and an answer without a command's number", async () => {
    const { line, done } = askedOn({
      ...SUBSCRIBED,
      msg: { channel: "cfbenchmarks_value", sid: 7 },
    })
    expect(line.sent[1]).toEqual({
      ...QUESTION,
      params: { sid: 7, action: "indexlist" },
    })
    // The number of the command is optional in the documented answer.
    const { id: _, ...unnumbered } = ANSWER
    line.hear({ ...unnumbered, sid: 7 })
    expect(await done).toEqual(["BRTI", "ETHUSD_RTI"])
  })

  it("does not take a list that belongs to another subscription, or any other message, for the answer", async () => {
    const { line, done } = askedOn()
    line.hear({ ...ANSWER, id: 9, sid: 3, msg: { index_ids: ["OTHER"] } })
    line.hear({ type: "cfbenchmarks_value", sid: 1, seq: 1, msg: {} })
    line.hear({ no: "type" })
    line.hear(ANSWER)
    expect(await done).toEqual(["BRTI", "ETHUSD_RTI"])
  })

  it.each([
    [
      "Kalshi refuses the channel",
      { id: 1, type: "error", msg: { code: 9, msg: "Not allowed" } },
      null,
    ],
    [
      "it answers the subscription with something unknown",
      { id: 1, type: "welcome", msg: {} },
      null,
    ],
    [
      "it opens another channel than the one asked for",
      { ...SUBSCRIBED, msg: { channel: "ticker", sid: 1 } },
      null,
    ],
    [
      "it does not know the question",
      SUBSCRIBED,
      { id: 2, type: "error", msg: { code: 12, msg: "Unknown action" } },
    ],
    [
      "it answers the question with something unknown",
      SUBSCRIBED,
      { id: 2, type: "ok", sid: 1, seq: 1, msg: {} },
    ],
    [
      "the answer has no list",
      SUBSCRIBED,
      { ...ANSWER, msg: { index_ids: "BRTI" } },
    ],
    [
      "the list holds something that is no id",
      SUBSCRIBED,
      { ...ANSWER, msg: { index_ids: ["BRTI", 5] } },
    ],
    ["the answer is empty", SUBSCRIBED, { ...ANSWER, msg: undefined }],
  ])("does not know when %s", async (_case, first: Row, second: Row | null) => {
    const { line, done } = askedOn(first)
    if (second) line.hear(second)
    expect(await done).toBeNull()
  })

  it("does not know when the line cannot be opened or ends early, and does not try again", async () => {
    const refused = ask()
    refused.line.drop(401)
    expect(await refused.done).toBeNull()
    const lost = askedOn()
    lost.line.drop()
    expect(await lost.done).toBeNull()
    for (const { line, clock } of [refused, lost]) {
      clock.runUntil(NOON + 60_000)
      expect(line.dialed).toBe(1)
    }
  })

  it("does not know after ten seconds of silence, and hangs up", async () => {
    const silent = askedOn()
    silent.clock.runUntil(NOON + 9_999)
    await Promise.resolve()
    expect(silent.asked.answer).toBeUndefined()
    silent.clock.runUntil(NOON + 10_000)
    expect(await silent.done).toBeNull()
    // What comes now is too late: the line is closed.
    silent.line.hear(ANSWER)
    expect(silent.asked.answer).toBeNull()
  })

  it("does not know when no line can be made at all", async () => {
    const answer = await askIndexList({
      credentials,
      dial: () => {
        throw new Error("no network")
      },
      timers: new StepClock(NOON).timers,
    })
    expect(answer).toBeNull()
  })
})
