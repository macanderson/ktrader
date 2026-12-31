import { describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import type { BotOwner } from "./bot-owner"
import { mergeTurns, readTurns, turnHourOf, turnsKeptSince } from "./bot-turns"
import type { RunTurn } from "./bot-turns"

const OWNER: BotOwner = { userId: "owner", role: "owner" }
const HOUR = 3_600_000
const DAY = Date.UTC(2026, 0, 5)

const turn = (over: Partial<RunTurn> = {}): RunTurn => ({
  ...{ runId: "mrun1", leg: null, ticker: "KXMADEUP-W1-00", turn: DAY },
  outcome: "fair",
  ...over,
})
const NONE = { runs: {} }

describe("the kept turns", () => {
  it("come back as they were kept, by the hour, and only those of the time asked for", async () => {
    const store = memoryStore()
    const first = [turn(), turn({ leg: "a", turn: DAY + 60_000 })]
    const later = [turn({ turn: DAY + HOUR, outcome: "bought" })]
    await turnHourOf(OWNER, DAY).save(store, mergeTurns(NONE, first))
    await turnHourOf(OWNER, DAY + HOUR).save(store, mergeTurns(NONE, later))
    const all = { fromTs: DAY, toTs: DAY + 24 * HOUR }
    expect(await readTurns(store, OWNER, all)).toEqual([...first, ...later])
    expect(
      await readTurns(store, OWNER, { fromTs: DAY + 1, toTs: DAY + HOUR })
    ).toEqual(first.slice(1))
    expect(await readTurns(store, { ...OWNER, botId: "other" }, all)).toEqual(
      []
    )
  })

  it("say since when there are any", async () => {
    const store = memoryStore()
    expect(await turnsKeptSince(store, OWNER)).toBeNull()
    for (const at of [DAY + 5 * HOUR, DAY + 30 * HOUR])
      await turnHourOf(OWNER, at).save(store, mergeTurns(NONE, []))
    expect(await turnsKeptSince(store, OWNER)).toBe(DAY + 6 * HOUR)
  })

  it("of two that tell of one turn, keep the later word", () => {
    const kept = mergeTurns(NONE, [turn()])
    expect(mergeTurns(kept, [turn({ outcome: "limit" })])).toEqual(
      mergeTurns(NONE, [turn({ outcome: "limit" })])
    )
    // What was given stays as it was.
    expect(kept).toEqual(mergeTurns(NONE, [turn()]))
  })

  it("leaves out an outcome of a newer bot, and an hour that is damaged", async () => {
    const store = memoryStore()
    const { runs } = mergeTurns(NONE, [turn({ turn: DAY + 60_000 })])
    const markets = runs.mrun1?.[""]?.["KXMADEUP-W1-00"]
    if (!markets) throw new Error("It was kept.")
    markets[String(DAY / 1_000)] = "a new reason"
    await turnHourOf(OWNER, DAY).save(store, { runs })
    await store.write("bot/owner/turns/2026-01-05T01.json", "{")
    expect(
      await readTurns(store, OWNER, { fromTs: DAY, toTs: DAY + 2 * HOUR })
    ).toEqual([turn({ turn: DAY + 60_000 })])
  })
})
