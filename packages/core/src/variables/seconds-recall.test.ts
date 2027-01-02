/** A reader that began late: from when on its numbers are right by themselves, and that handing it older readings mends the rest at once. */
import { describe, expect, it } from "vitest"

import type { MarketEvent } from "./events"
import { countsAfter, looksBack } from "./look-back"
import { columnOf, createRegistry } from "./registry"
import { createSeconds } from "./seconds"
import type { IndexReading, SecondRow, SecondsOptions } from "./seconds"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  neverCloses,
  NOON,
  TICKER,
} from "./testing"

const SECOND = 1_000
/** The longest span is known with readings missing, as one of a day is. */
const registry = createRegistry({
  ...ALL_SETTINGS,
  indexSpansSeconds: [60, 300],
})
const reading = registry.variables.filter(
  ({ inputs }) => inputs.index !== undefined
)
const only = reading.map(columnOf)
const isReading = (event: MarketEvent): event is IndexReading =>
  event.type === "index"

const own = { openTs: NOON + 200_000, closeTs: NOON + 380_000 }
const facts = madeUpFacts(NOON, own)
if (facts.type !== "facts") throw new Error("These are no facts.")
const FACTS = facts.facts
const readings = madeUpMarket({ seed: 5, seconds: 700 }).filter(isReading)
const END = NOON + 700 * SECOND
/** It begins in the middle of a second. The facts of the market are told to it first, as they are to a bot. */
const START = NOON + 350_450
const later = readings.filter(({ seenTs }) => seenTs > START)
const before = readings.filter(({ seenTs }) => seenTs <= START)

const create = (more: Partial<SecondsOptions> = {}) =>
  createSeconds({
    registry,
    tallies: () => [],
    closeOf: neverCloses,
    only,
    ...more,
  })
type Seconds = ReturnType<typeof create>
const play = (seconds: Seconds, events: readonly MarketEvent[]) =>
  events.flatMap((event) => seconds.hear(event))

const always = create()
const truth = [
  ...play(always, inOrder([facts, ...readings])),
  ...always.advance(END),
]
/** The numbers of each second, those of the second before when nothing changed. By `ticker second`. */
function bySecond(rows: readonly SecondRow[]) {
  const all = new Map<string, SecondRow["raw"]>()
  for (const of of [TICKER, "TESTI"]) {
    const own = rows.filter((row) => row.of === of)
    let at = 0
    for (let ts = NOON; ts < END; ts += SECOND) {
      while ((own[at + 1]?.ts ?? Infinity) <= ts) at += 1
      const row = own[at]
      if (row && row.ts <= ts) all.set(`${of} ${ts}`, row.raw)
    }
  }
  return all
}
const TRUTH = bySecond(truth)
/** Where the rows of a reader are not those of who heard it all: column and second. */
function differences(rows: readonly SecondRow[], from: number) {
  const theirs = bySecond(rows)
  const found: { column: string; ts: number; is: number | null }[] = []
  for (const kind of ["market", "index"] as const)
    for (let ts = from; ts < END; ts += SECOND) {
      const key = `${kind === "market" ? TICKER : "TESTI"} ${ts}`
      always.columns[kind].forEach((column, i) => {
        const is = theirs.get(key)?.[i] ?? null
        if (is !== (TRUTH.get(key)?.[i] ?? null)) found.push({ column, ts, is })
      })
    }
  return found
}
const first = Math.ceil(START / SECOND) * SECOND

describe("a reader that began late", () => {
  const late = create()
  const rows = [
    ...play(late, [{ ...facts, seenTs: START }, ...later]),
    ...late.advance(END),
  ]
  const wrong = differences(rows, first)

  it("is right from the moment on that its entries give, and not before", () => {
    const lost = before.at(-1)?.ts ?? 0
    const isHeard = (column: string, ts: number) => {
      const variable = reading.find((one) => columnOf(one) === column)
      const back = variable && looksBack(variable).index
      const edge = back ? countsAfter(back, ts, FACTS) : null
      return edge !== null && edge >= lost
    }
    expect(wrong.filter(({ column, ts }) => isHeard(column, ts))).toEqual([])
    // So every column has to wait for some time.
    expect(new Set(wrong.map(({ column }) => column)).size).toBe(only.length)
    // What is wrong and not null is why a bot has to wait.
    const warned = reading.filter((one) => looksBack(one).index?.withHoles)
    const numbers = wrong.filter(({ is }) => is !== null)
    expect(numbers.length).toBeGreaterThan(50)
    for (const { column } of numbers)
      expect(warned.map(columnOf)).toContain(column)
  })

  it.each([
    ["before it hears anything", 0],
    ["some seconds later", 7],
  ])(
    "has every number at once when it is handed the readings from before: %s",
    (_, heard) => {
      const some = create()
      const rows = play(some, [
        { ...facts, seenTs: START },
        ...later.slice(0, heard),
      ])
      const now = later[heard - 1]?.seenTs ?? START
      // Those that it has heard already are no news, and change nothing.
      const handed = readings.filter(({ seenTs }) => seenTs <= now)
      rows.push(...some.recallIndex(now, handed))
      rows.push(...play(some, later.slice(heard)), ...some.advance(END))
      const from = Math.ceil((now + 1) / SECOND) * SECOND
      expect(differences(rows, from)).toEqual([])
      expect(some.latest("TESTI")).toEqual(always.latest("TESTI"))
      // How late readings are is told by those that it heard itself.
      expect(some.arrivals().index.all).toBe(later.length)
    }
  )
})

describe("readings that are handed over", () => {
  it("change no second that ended before, also when no event has finished it yet", () => {
    const some = create()
    play(some, later.slice(0, 1))
    const now = START + 3 * SECOND
    const span = some.columns.index.indexOf("index_swing_60s_v1")
    const rows = some.recallIndex(
      now,
      readings.filter(({ seenTs }) => seenTs <= now)
    )
    expect(rows[0]?.raw.some((one) => one !== null)).toBe(true)
    expect(rows.map(({ raw }) => raw[span] ?? null)).toEqual(
      rows.map(() => null)
    )
    expect(some.advance(now + SECOND)[0]?.raw[span]).toEqual(expect.any(Number))
  })

  it("make an index known that says nothing any more, for as long as it would have been", () => {
    const [handed, heard] = [create(), create()]
    const some = before.slice(-400)
    handed.recallIndex(START, some)
    play(heard, some)
    heard.advance(START)
    for (const seconds of [handed, heard]) seconds.advance(START + 5_000)
    expect(handed.latest("TESTI")).toEqual(heard.latest("TESTI"))
    const after = START + 2_000_000
    expect(handed.advance(after)).toEqual(heard.advance(after))
  })

  it("must have arrived: a later one is refused, and none of them is taken", () => {
    const some = create()
    play(some, [{ ...facts, seenTs: START }])
    expect(() => some.recallIndex(START, readings)).toThrow("nobody has it yet")
    expect(some.latest("TESTI")).toBeNull()
  })
})
