/** The notes of turns that the capture ledger reads from a bot's log for studies. */
import type { StudyLine } from "@ktrader/core/records/study-log"
import { expect, it } from "vitest"

import { memoryStore } from "./blob"
import type { BotOwner } from "./bot-owner"
import { readStudyTurns, studyFileOf } from "./bot-study-log"

const OWNER: BotOwner = { userId: "owner", role: "owner" }
const DAY = Date.UTC(2026, 0, 5)
const HOUR = 3_600_000
const SPAN = { fromTs: DAY, toTs: DAY + 24 * HOUR }

const turn = (ts: number, over: object = {}) => ({
  ...{ kind: "turn", ts, runId: "mrun1", ticker: "KXMADEUP-1", outcome: null },
  ...{ reading: { sides: [] } },
  input: { entries: 0, heldQty: 0, openOrders: 0 },
  ...over,
})

it("gives each note of the span once to its reader, and skips what is damaged", async () => {
  const store = memoryStore()
  const save = (savedTs: number, lines: readonly object[]) =>
    store.write(
      studyFileOf(OWNER, savedTs),
      lines.map((line) => JSON.stringify(line)).join("\n") + "\n{half"
    )
  await save(DAY - 1, [turn(DAY - 2)])
  await save(DAY + 1_000, [
    turn(DAY - 1),
    turn(DAY),
    { kind: "order", ts: DAY + 1 },
    // Damaged: nobody could read what it saw.
    turn(DAY + 2, { input: null }),
    turn(DAY + 3, { reading: {} }),
  ])
  // Saved after the span, as its last notes are.
  await save(SPAN.toTs + 1_000, [turn(SPAN.toTs - 1), turn(SPAN.toTs)])
  const asked: string[] = []
  const load = store.read.bind(store)
  store.read = (name) => {
    asked.push(name)
    return load(name)
  }
  const read = () => readStudyTurns(store, OWNER, SPAN, ({ ts }) => ts)
  expect(await read()).toEqual({ turns: [DAY, SPAN.toTs - 1], lost: 0 })
  // The file from before the span can hold nothing of it.
  expect(asked).toHaveLength(2)

  const lost: StudyLine = { kind: "lost", ts: DAY + HOUR, lines: 7 }
  await save(DAY + HOUR, [lost, turn(DAY + HOUR - 1)])
  expect(await read()).toEqual({
    turns: [DAY, DAY + HOUR - 1, SPAN.toTs - 1],
    lost: 7,
  })
})
