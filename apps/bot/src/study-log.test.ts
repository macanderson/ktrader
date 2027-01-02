/**
 * What the bot saves for studies of fills, in these parts:
 *
 * 1. `StudyLog`: when it saves, and that it is never in the way
 * 2. what the trader tells it of a turn, and of a rule without turns
 * 3. a whole process on paper: what is in the store in the end
 */
import type {
  OrderNote,
  StudyLine,
  TurnNote,
} from "@ktrader/core/records/study-log"
import { lookOfNote } from "@ktrader/core/capture/looks"
import {
  memoryStore,
  readStudyLog,
  readStudyTurns,
  readTurns,
} from "@ktrader/db"
import type { DocumentStore, RunTurn } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  MOST_LINES,
  ORDERS_WAIT_MS,
  StudyLog,
  TURNS_WAIT_MS,
} from "./study-log"
import { bench, market, OPEN, OWNER, ruleWith } from "./testing/bench"
import { processWith, START, TICKER } from "./testing/bot-process"

const DAY = Date.UTC(2026, 0, 5)
const ALL = { fromTs: DAY, toTs: DAY + 86_400_000 }
const turn = (ts: number) => ({ kind: "turn", ts }) as TurnNote
const order = (ts: number) => ({ kind: "order", ts }) as OrderNote

/** A log on a store that a test can break, and its clock. */
function logging() {
  const clock = { now: DAY }
  const store = memoryStore()
  const swap = store.compareAndSwap.bind(store)
  const fault: { at: "before" | "after" | null } = { at: null }
  store.compareAndSwap = async (...about) => {
    if (fault.at === "before") throw new Error("No answer.")
    const etag = await swap(...about)
    if (fault.at === "after") throw new Error("No answer.")
    return etag
  }
  const log = new StudyLog({ store, viewer: OWNER, now: () => clock.now })
  const goOn = (ms: number): Promise<void> => log.flush((clock.now += ms))
  return { clock, store, fault, log, goOn }
}
const filesOf = async (store: DocumentStore) =>
  (await store.list("bot/")).documents.map(({ name }) => name)

describe("StudyLog", () => {
  it("puts turns together for five minutes, and orders for one, in a file of their own each time", async () => {
    const { store, log, goOn } = logging()
    log.add(turn(DAY))
    await goOn(TURNS_WAIT_MS - 1)
    expect(await filesOf(store)).toEqual([])
    await goOn(1)
    log.add(turn(DAY + 1))
    log.add(order(DAY + 2))
    await goOn(ORDERS_WAIT_MS)
    expect(await filesOf(store)).toEqual([
      "bot/owner/study/2026-01-05/00-05-00.000.jsonl",
      "bot/owner/study/2026-01-05/00-06-00.000.jsonl",
    ])
    await goOn(TURNS_WAIT_MS * 3)
    expect(await filesOf(store)).toHaveLength(2)
    const lines = [turn(DAY), turn(DAY + 1), order(DAY + 2)]
    expect(await readStudyLog(store, OWNER, ALL)).toEqual(lines)
    expect(
      await readStudyLog(store, OWNER, { ...ALL, fromTs: DAY + 2 })
    ).toEqual(lines.slice(2))
    // A bot from before this left nothing, and nothing is not an error.
    expect(await readStudyLog(store, { ...OWNER, botId: "b" }, ALL)).toEqual([])
  })

  it("saves no line twice and loses none when the store does not answer", async () => {
    const { store, fault, log, goOn } = logging()
    log.add(order(DAY))
    fault.at = "before"
    await goOn(ORDERS_WAIT_MS)
    log.add(order(DAY + 1))
    // It got there, and nobody heard so.
    fault.at = "after"
    await goOn(ORDERS_WAIT_MS)
    fault.at = null
    await goOn(ORDERS_WAIT_MS)
    await log.close()
    expect(await readStudyLog(store, OWNER, ALL)).toEqual([
      order(DAY),
      order(DAY + 1),
    ])
    // Each goes by the name of the try that got through: the second minute, and not the first.
    expect(await filesOf(store)).toEqual([
      "bot/owner/study/2026-01-05/00-02-00.000.jsonl",
      "bot/owner/study/2026-01-05/00-03-00.000.jsonl",
    ])
  })

  it("says how many lines it dropped while the store was away", async () => {
    const { store, log } = logging()
    for (let n = 0; n < MOST_LINES + 3; n++) log.add(turn(DAY + n))
    await log.close()
    const [lost, oldest] = await readStudyLog(store, OWNER, ALL)
    expect(lost).toEqual({ kind: "lost", ts: DAY, lines: 3 })
    expect(oldest).toEqual(turn(DAY + 3))
  })

  it("takes another name when a file of that moment is there, and leaves a damaged line out", async () => {
    const { store, log, goOn } = logging()
    const name = "bot/owner/study/2026-01-05/00-01-00.000.jsonl"
    await store.write(name, `{"kind":"turn"\n${JSON.stringify(turn(DAY))}\n`)
    log.add(order(DAY + 1))
    await goOn(ORDERS_WAIT_MS)
    await log.close()
    expect(await readStudyLog(store, OWNER, ALL)).toEqual([
      turn(DAY),
      order(DAY + 1),
    ])
  })
})

describe("what the trader tells of a decision", () => {
  const spec = market()
  /** Two minutes of a rule. In the second one neither side is worth its price. */
  const traded = async (rule: ReturnType<typeof ruleWith>) => {
    const desk = bench(OPEN + 30_000)
    const turns: RunTurn[] = []
    const notes: TurnNote[] = []
    const trader = desk.trader("a", {
      turns: (one) => turns.push(one),
      study: (note) => notes.push(note),
    })
    desk.list(spec)
    desk.setOdds(spec.ticker, 0.7)
    await desk.arm(rule)
    for (let step = 0; step < 240; step++) {
      const isDear = desk.now >= OPEN + 90_000
      desk.quote(spec.ticker, isDear ? 68 : 48, isDear ? 72 : 50)
      await desk.run(500)
    }
    return { turns, notes, trader, runId: (await desk.status())?.runId }
  }

  it("is the reason and the numbers it went by, for every turn that the ledger counts, with an order and without", async () => {
    const rule = ruleWith({
      ...{ every: 60, maxEntries: 13 },
      entry: { kind: "edge", minEdge: 1, odds: "model" },
      filters: { price: { min: 1, max: 99 } },
    })
    const { turns, notes, runId } = await traded(rule)
    expect(turns.map(({ outcome }) => outcome)).toEqual(["bought", "fair"])
    expect(
      notes.map(({ ticker, leg, outcome, reading }) => ({
        ...{ runId, leg, ticker, turn: reading.turn, outcome },
      }))
    ).toEqual(turns)
    const [, none] = notes
    expect(none).toMatchObject({
      ...{ kind: "turn", runId, outcome: "fair" },
      words: expect.stringContaining("No trade") as string,
      reading: {
        ...{ why: "no signal", side: null, needed: 100 },
        sides: [
          { side: "yes", odds: 0.7, price: 7_200, meets: false },
          { side: "no", price: 3_200, meets: false },
        ],
      },
      input: {
        ...{ bid: 6_800, ask: 7_200, bidQty: 10_000, askQty: 10_000 },
        ...{ quoteAgeMs: 500, model: 0.7, blended: 0.7, index: null },
        ...{ heldQty: 100, openOrders: 0, entries: 1, newsWindow: false },
        floorStrike: spec.floorStrike,
      },
    })
  })

  it("is one look a minute of a rule without turns, which the ledger does not count", async () => {
    const rule = ruleWith({
      entry: { kind: "price_move", move: 50, seconds: 30, stance: "follow" },
    })
    const { turns, notes } = await traded(rule)
    expect(turns).toEqual([])
    const minutes = notes.map(({ ts }) => Math.floor(ts / 60_000))
    expect(minutes.length).toBeGreaterThanOrEqual(2)
    expect(new Set(minutes).size).toBe(minutes.length)
    expect(notes.at(-1)).toMatchObject({
      ...{ outcome: null, words: null, ticker: spec.ticker },
      reading: { why: "no signal" },
      input: { past: { seconds: 30 }, bid: 6_800 },
    })
    // The capture ledger reads these looks in place of turns.
    expect(notes.map((note) => lookOfNote(note, rule))).toEqual(
      minutes.map((minute, at) => ({
        ...{ leg: null, ticker: spec.ticker, turn: minute * 60_000 },
        ...{ ts: notes[at]?.ts, outcome: "no_signal" },
      }))
    )
  })

  it("does not reach the trading when it fails", async () => {
    const desk = bench(OPEN + 30_000)
    const trader = desk.trader("a", {
      study: () => {
        throw new Error("Broken.")
      },
    })
    desk.list(spec)
    await desk.arm(ruleWith({ every: 60, maxEntries: 13 }))
    for (let step = 0; step < 120; step++) {
      desk.quote(spec.ticker, 48, 50)
      await desk.run(500)
    }
    expect(trader.state?.account.positions[spec.ticker]?.qty).toBeGreaterThan(0)
    expect((await desk.status())?.state).toBe("running")
  })
})

it("is in the store when a bot on paper has traded, and the turns of the ledger stay as they were", async () => {
  const bot = processWith({})
  await bot.arm()
  await bot.run(70_000)
  bot.signals.emit("SIGTERM")
  await bot.run(5_000)
  await bot.ended
  const span = { fromTs: START, toTs: bot.now() + 1 }
  const lines = await readStudyLog(bot.store, OWNER, span)
  const only = <K extends StudyLine["kind"]>(kind: K) =>
    lines.filter(
      (line): line is Extract<StudyLine, { kind: K }> => line.kind === kind
    )
  const runId = only("turn")[0]?.runId
  expect(runId).toBeTruthy()
  expect(only("turn")[0]).toMatchObject({ ticker: TICKER, outcome: null })
  // It waited until the bot handed over.
  const [waited] = only("order")
  expect(waited).toMatchObject({
    ...{ runId, mode: "paper", ticker: TICKER, status: "canceled" },
    ...{ before: { from: "book" }, accepted: { from: "book" } },
    paper: { delayMs: 250, queue: [{ by: "arrival" }] },
  })
  expect(waited?.times?.sentTs).toBe(waited?.ts)
  expect(await readTurns(bot.store, OWNER, span)).toEqual([])
  // The capture ledger reads the looks of a rule without turns from here.
  const looks = await readStudyTurns(bot.store, OWNER, span, (note) =>
    lookOfNote(note, ruleWith())
  )
  expect(looks.lost).toBe(0)
  expect(looks.turns).toHaveLength(only("turn").length)
  expect(looks.turns[0]).toMatchObject({ leg: null, ticker: TICKER })
})
