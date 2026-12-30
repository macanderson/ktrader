/** A record that was saved before still has to be readable, and it stays as it is. */
import { summarize } from "@ktrader/core/sim/stats"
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

it("keeps the money of a run with its scores, and reads one from before them", async () => {
  const money = { start: 100_000_000, end: 140_000_000, days: 45 }
  const kScores = {
    profit: 62,
    safety: 48,
    days: 90,
    paths: 2_000,
    start: 100_000_000,
    low: 0,
    middle: 1_740_000_000,
    high: 2_000_000_000,
    profitable: 0.91,
    dead: 0.01,
    fall: 0.47,
  }
  for (const account of [money, { ...money, kScores }]) {
    const store = memoryStore()
    await store.write(recordName(owner, "windows"), STORED_RECORD)
    await recordEnd(store, owner, "windows", "run-2", {
      kind: "result",
      ts: 1_798_463_900_000,
      stats: summarize([]),
      verdict: "too_few",
      account,
    })
    const read = await readRecord(store, owner, "windows")
    if (read === "damaged") throw new Error("The record is damaged.")
    expect(read?.runs[1]?.end).toMatchObject({ account })
  }
})
