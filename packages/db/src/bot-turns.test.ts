import type { SavedDecision } from "@ktrader/core/records/decision-log"
import { NEW_RULE_STATE } from "@ktrader/core/sim/rule-engine"
import { describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import type { BotOwner } from "./bot-owner"
import {
  mergeTurns,
  readDecisions,
  readFrames,
  readTurns,
  turnHourOf,
  turnsKeptSince,
} from "./bot-turns"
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

  it("have the samples of the reaction time beside them, and neither is in the way of the other", async () => {
    const store = memoryStore()
    const ALL = { fromTs: DAY, toTs: DAY + HOUR }
    const frame = (ts: number, waitMs: number) => ({
      ...{ ts, lateMs: 1, waitMs, clockGapMs: -4 },
    })
    const [first, second] = [frame(DAY + 5, 20), frame(DAY + 37_005, 0.4)]
    const once = mergeTurns(NONE, [turn()], [first])
    const both = mergeTurns(once, [turn({ leg: "a" })], [first, second])
    await turnHourOf(OWNER, DAY).save(store, both)
    expect(await readFrames(store, OWNER, ALL)).toEqual([
      first,
      { ...second, waitMs: 0 },
    ])
    expect(await readTurns(store, OWNER, ALL)).toHaveLength(2)
    expect(
      await readFrames(store, OWNER, { ...ALL, fromTs: DAY + 6 })
    ).toHaveLength(1)
    // A bot from before them writes none, and its hours read as before.
    expect(mergeTurns(NONE, [turn()])).not.toHaveProperty("frames")
    for (const frames of ["none", null, [1], { soon: [1, 2, 3], 5: [1, -2] }]) {
      await turnHourOf(OWNER, DAY).save(store, { ...both, frames })
      expect(await readFrames(store, OWNER, ALL)).toEqual([])
      expect(await readTurns(store, OWNER, ALL)).toHaveLength(2)
    }
  })
})

describe("what a rule with a pace saw at its orders", () => {
  const decision = (
    ts: number,
    over: Partial<SavedDecision> = {}
  ): SavedDecision => ({
    ...{ ts, runId: "r1", leg: null, clientId: "r1-a-1", kind: "buy" },
    ...{ reason: "A good price.", price: 5_000, qty: 100 },
    trigger: { type: "change", agoMs: 3 },
    view: { ts } as SavedDecision["view"],
    past: {},
    live: null,
    state: NEW_RULE_STATE,
    ...over,
  })

  it("comes back whole, beside the turns, and an order and its cancel are two", async () => {
    const store = memoryStore()
    const [bought, canceled] = [
      decision(DAY),
      decision(DAY + 5, { kind: "cancel", price: null, qty: null }),
    ]
    const document = turnHourOf(OWNER, DAY)
    const first = mergeTurns(NONE, [turn()], [], [canceled])
    const both = mergeTurns(first, [], [], [bought])
    await document.save(store, both)
    const all = { fromTs: DAY, toTs: DAY + HOUR }
    expect(await readDecisions(store, OWNER, all)).toEqual([bought, canceled])
    expect(await readTurns(store, OWNER, all)).toEqual([turn()])
    expect(
      await readDecisions(store, OWNER, { ...all, fromTs: DAY + 1 })
    ).toEqual([canceled])
  })

  it("costs no turn when it is damaged, and is not there for a bot that keeps none", async () => {
    const store = memoryStore()
    const all = { fromTs: DAY, toTs: DAY + HOUR }
    await turnHourOf(OWNER, DAY).save(store, mergeTurns(NONE, [turn()]))
    expect(await readDecisions(store, OWNER, all)).toEqual([])
    for (const decisions of ["none", { a: 5 }, { a: { ts: DAY } }]) {
      await turnHourOf(OWNER, DAY).save(store, {
        ...{ ...mergeTurns(NONE, [turn()]), decisions },
      })
      expect(await readDecisions(store, OWNER, all)).toEqual([])
      expect(await readTurns(store, OWNER, all)).toEqual([turn()])
    }
  })
})
