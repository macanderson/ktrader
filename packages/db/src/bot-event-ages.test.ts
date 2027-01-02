/** The ages of events that the bot saved, as a reader gets them. */
import { AGE_MS } from "@ktrader/core/records/event-ages"
import { expect, it } from "vitest"

import { memoryStore } from "./blob"
import { eventAgesFileOf, readEventAges } from "./bot-event-ages"
import type { Viewer } from "./viewer"

const OWNER: Viewer = { userId: "owner", role: "owner" }
const HOUR = 3_600_000
const DAY = Date.UTC(2026, 0, 5)

const record = (hourTs: number) => ({
  watcher: "paper-1",
  hourTs,
  agesMs: AGE_MS,
  rows: [],
})

it("gives the records of the hours in the span, and passes over what is none", async () => {
  const store = memoryStore()
  const lines = [
    record(DAY - HOUR),
    record(DAY),
    { kind: "ages_lost", ts: DAY, lines: 3 },
    record(DAY + HOUR),
  ].map((line) => JSON.stringify(line))
  const name = eventAgesFileOf(OWNER, DAY + 1)
  expect(name).toBe("bot/owner/event-ages/2026-01-05/00-00-00.001.jsonl")
  await store.write(name, `${lines.join("\n")}\n{half`)
  const read = await readEventAges(store, OWNER, {
    fromTs: DAY,
    toTs: DAY + HOUR,
  })
  expect(read.map(({ hourTs }) => hourTs)).toEqual([DAY])
})
