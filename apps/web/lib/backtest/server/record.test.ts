/** A record that was saved before still has to be readable, and it stays as it is. */
import type { Viewer } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { expect, it } from "vitest"

import { readRecord, recordEnd, recordName } from "./record"
import { STORED_RECORD } from "./testing"

const owner: Viewer = { userId: "owner", role: "owner" }

it("reads a record from storage, and keeps every letter of its rules", async () => {
  const store = memoryStore()
  const name = recordName(owner, "windows")
  await store.write(name, STORED_RECORD)
  const stored = JSON.parse(STORED_RECORD) as { runs: { rule: unknown }[] }
  expect(await readRecord(store, owner, "windows")).toEqual(stored)

  const end = {
    kind: "problem" as const,
    ts: 1_798_463_900_000,
    problem: "No.",
  }
  await recordEnd(store, owner, "windows", "run-2", end)
  const [first, second] = stored.runs
  const after = await store.read(name)
  expect(new TextDecoder().decode(after?.body)).toBe(
    JSON.stringify({ runs: [first, { ...second, end }] })
  )
})
