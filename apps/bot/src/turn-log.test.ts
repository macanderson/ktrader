/**
 * What the bot keeps for the capture ledger, in these parts:
 *
 * 1. `TurnLog`: when it saves, and that it is never in the way
 * 2. what the trader tells it of a turn
 * 3. the worth on a line of the signal log
 */
import type { SignalLine } from "@ktrader/core"
import type { SavedDecision } from "@ktrader/core/records/decision-log"
import { memoryStore, readDecisions, readFrames, readTurns } from "@ktrader/db"
import type { DocumentStore, RunTurn } from "@ktrader/db"
import { afterEach, describe, expect, it } from "vitest"

import { bench, market, OPEN, OWNER, ruleWith } from "./testing/bench"
import { A, positionOf, stopAll } from "./testing/exchange-desk"
import {
  dollars,
  sent,
  settled,
  started,
  turn as turnAt,
} from "./testing/shared-account"
import { MOST_WAITING, TurnLog, TURNS_EVERY_MS } from "./turn-log"

afterEach(stopAll)

const HOUR = 3_600_000
const DAY = Date.UTC(2026, 0, 5)
const ALL = { fromTs: DAY, toTs: DAY + 24 * HOUR }

const kept = (turn: number, over: Partial<RunTurn> = {}): RunTurn => ({
  ...{ runId: "mrun1", leg: null, ticker: "KXMADEUP-W1-00", turn },
  outcome: "fair",
  ...over,
})
const open = (store: DocumentStore) => new TurnLog({ store, viewer: OWNER })
const read = (store: DocumentStore) => readTurns(store, OWNER, ALL)

describe("TurnLog", () => {
  it("saves at most once a minute, each turn to its own hour", async () => {
    const store = memoryStore()
    const log = open(store)
    const [first, second] = [kept(DAY + HOUR - 60_000), kept(DAY + HOUR)]
    log.add(first)
    await log.flush(1_000)
    log.add(second)
    await log.flush(2_000)
    expect(await read(store)).toEqual([first])
    await log.flush(1_000 + TURNS_EVERY_MS)
    expect(await read(store)).toEqual([first, second])
    const { documents } = await store.list("bot/")
    expect(documents).toHaveLength(2)
  })

  it("saves the rest at the end, beside what another process wrote", async () => {
    const store = memoryStore()
    const [before, after] = [open(store), open(store)]
    const turns = [0, 1, 2].map((n) => kept(DAY + n * 60_000))
    before.add(turns[0]!)
    await before.flush(0)
    after.add(turns[1]!)
    await after.close()
    before.add(turns[2]!)
    await before.close()
    expect(await read(store)).toEqual(turns)
  })

  it("takes the samples of the reaction time along with the turns, and saves them alone only after an hour", async () => {
    const store = memoryStore()
    let saves = 0
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = (...about) => {
      saves += 1
      return swap(...about)
    }
    const log = open(store)
    const frames = [1, 2, 3].map((n) => ({
      ...{ ts: DAY + n, lateMs: 0, waitMs: n, clockGapMs: 0 },
    }))
    log.addFrame(frames[0]!)
    await log.flush(DAY + 10)
    expect(saves).toBe(0)
    log.add(kept(DAY))
    await log.flush(DAY + 20)
    expect(saves).toBe(1)
    log.addFrame(frames[1]!)
    await log.flush(DAY + HOUR)
    expect(saves).toBe(1)
    await log.flush(DAY + HOUR + 2)
    expect(saves).toBe(2)
    log.addFrame(frames[2]!)
    await log.close()
    expect(await readFrames(store, OWNER, ALL)).toEqual(frames)
    expect(await read(store)).toEqual([kept(DAY)])
  })

  it("saves what a rule with a pace saw at an order within a minute, also when no turn is over", async () => {
    const store = memoryStore()
    const log = open(store)
    const decision = (ts: number) =>
      ({
        ...{ ts, runId: "r1", clientId: `r1-a-${ts}`, kind: "buy" },
        ...{ leg: null, reason: "A good price." },
      }) as SavedDecision
    log.addDecision(decision(DAY))
    await log.flush(DAY + 1)
    log.addDecision(decision(DAY + 2))
    await log.close()
    expect(await readDecisions(store, OWNER, ALL)).toEqual(
      [DAY, DAY + 2].map(decision)
    )
  })

  it("never rejects, keeps the turns until the store answers, and no more than fit", async () => {
    const store = memoryStore()
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = () => Promise.reject(new Error("away"))
    const log = open(store)
    for (let n = 0; n <= MOST_WAITING; n++)
      log.add(kept(DAY, { ticker: `KXMADEUP-W${n}-00` }))
    await log.flush(0)
    expect(await read(store)).toEqual([])
    store.compareAndSwap = swap
    await log.flush(TURNS_EVERY_MS)
    const found = await read(store)
    expect(found).toHaveLength(MOST_WAITING)
    expect(found[0]?.ticker).toBe("KXMADEUP-W1-00")
  })
})

describe("what the trader keeps", () => {
  it("tells each turn once with what it was counted as", async () => {
    const desk = bench(OPEN + 30_000)
    const turns: RunTurn[] = []
    desk.trader("a", { turns: (turn) => turns.push(turn) })
    const spec = market()
    desk.list(spec)
    await desk.arm(
      ruleWith({
        ...{ every: 60, cooldown: 60, maxEntries: 13 },
        filters: { price: { min: 40, max: 60 } },
      })
    )
    for (const ask of [50, 50, 80, 80]) {
      for (let passed = 0; passed < 30; passed++) {
        desk.quote(spec.ticker, ask - 1, ask)
        await desk.run(1_000)
      }
    }
    const status = await desk.status()
    expect(turns).toEqual([
      {
        ...{ runId: status?.runId, leg: null, ticker: spec.ticker },
        ...{ turn: OPEN + 60_000, outcome: "bought" },
      },
      {
        ...{ runId: status?.runId, leg: null, ticker: spec.ticker },
        ...{ turn: OPEN + 120_000, outcome: "price" },
      },
    ])
    expect(status?.counts?.run).toMatchObject({ bought: 1, price: 1 })
  })
})

describe("the worth on a signal line", () => {
  const worths = (lines: readonly SignalLine[]) =>
    lines.flatMap((line) => (line.kind === "signal" ? [line.worth] : []))

  it("is what the account was worth before the order, and follows a withdrawal", async () => {
    const { desk, trader } = await started(dollars(100))
    await turnAt(desk, 13, 86, 88)
    await desk.until(() => {
      expect(positionOf(trader, A)).toBeGreaterThan(0)
    })
    await settled(desk, trader)
    const { floor } = desk.exchange
    floor.deposit(dollars(5) - floor.cash)
    await turnAt(desk, 12, 86, 88)
    await desk.until(() => {
      expect(sent(desk)).toHaveLength(2)
    })
    await settled(desk, trader)
    const [before, after, ...others] = worths(await desk.signals())
    expect(others).toEqual([])
    expect(before).toBe(dollars(100))
    // $5 in cash, and what the first order bought at what it cost: about half of the $100.
    expect(after).toBeGreaterThan(dollars(50))
    expect(after).toBeLessThan(dollars(56))
  })
})
