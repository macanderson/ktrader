/** What a bot asks of the seconds and the job does not: a part of the columns, no tallies, and tallies that come late. */
import { describe, expect, it } from "vitest"

import type { MarketEvent } from "./events"
import { columnOf, createRegistry } from "./registry"
import { createSeconds } from "./seconds"
import type { SecondRow, SecondsOptions } from "./seconds"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  madeUpMinutes,
  neverCloses,
  NOON,
  pastDay,
  TICKER,
  withLargeSizes,
} from "./testing"

const DAY = 86_400_000
const registry = createRegistry(ALL_SETTINGS)
const eventsOf = (seed: number, from = NOON): MarketEvent[] =>
  inOrder([
    madeUpFacts(from),
    ...madeUpMinutes(4, from),
    ...withLargeSizes(madeUpMarket({ seed, seconds: 240, from })),
  ])
const events = eventsOf(1)
const twoAgo = pastDay(registry, eventsOf(3, NOON - 2 * DAY))
const saved = [...twoAgo, ...pastDay(registry, eventsOf(2, NOON - DAY), twoAgo)]
const END = NOON + 1_000_000

function run(own: Partial<SecondsOptions> = {}, heard = events) {
  const seconds = createSeconds({
    registry,
    tallies: (asset) => saved.filter((one) => one.asset === asset),
    closeOf: neverCloses,
    ...own,
  })
  const rows = heard.flatMap((event) => seconds.hear(event))
  rows.push(...seconds.advance(END))
  return { seconds, rows }
}
const whole = run()

/** The rows of a run over all columns, as one over these alone has them: what did not change is no row. */
function partOf(
  { seconds, rows }: ReturnType<typeof run>,
  only: readonly string[]
): SecondRow[] {
  const last = new Map<string, string>()
  return rows.flatMap((row) => {
    const pick = (values: readonly (number | null)[]) =>
      values.filter((_, i) => only.includes(seconds.columns[row.kind][i] ?? ""))
    const part = { ...row, raw: pick(row.raw), value: pick(row.value) }
    const text = JSON.stringify([part.raw, part.value])
    const isSame =
      (last.get(row.of) ??
        JSON.stringify([
          part.raw.map(() => null),
          part.raw.map(() => null),
        ])) === text
    last.set(row.of, text)
    return isSame ? [] : [part]
  })
}

describe("only the columns that are named", () => {
  const columns = registry.variables.map(columnOf)

  it.each([
    // Volume bars are measured by the usual size of two columns that are not asked for.
    ["of trades", ["volume_bars_seconds_3_v1", "trade_lean_60s_v1"]],
    ["of the book", ["spread_v1", "bid_volume_pulled_per_s_5s_v1"]],
    // They need the facts, which name the index, and the clock.
    ["of the contract", columns.filter((one) => /strike|average/.test(one))],
    ["of an index", ["index_move_per_s_5s_v1", "index_swing_60s_v1"]],
    ["of a minute", ["minute_middle_v1", "high_so_far_v1"]],
    ["every third", columns.filter((_, i) => i % 3 === 0)],
  ])("have the same numbers and rows as with all: %s", (_, only) => {
    const part = run({ only })
    const { market, index } = part.seconds.columns
    expect(only.length).toBeGreaterThan(1)
    expect([...market, ...index].toSorted()).toEqual(only.toSorted())
    expect(part.rows).toEqual(partOf(whole, only))
    for (const kind of ["market", "index"] as const)
      part.seconds.columns[kind].forEach((column, i) => {
        const known = part.rows.some(
          (row) => row.kind === kind && row.raw[i] !== null
        )
        expect([column, known]).toEqual([column, true])
      })
  })

  it.each([
    ["facts", madeUpFacts(NOON)],
    ["a minute", madeUpMinutes(1, NOON - 60_000)[0]],
  ])(
    "know a market from its first event on, also when that is %s and no named column reads it",
    (_, first) => {
      if (!first) throw new Error("There is no first event.")
      const later: MarketEvent[] = [
        { type: "complete", tickers: null, seenTs: NOON - 1_000 },
        first,
        ...madeUpMarket({ seed: 4, seconds: 30, from: NOON + 20_000 }),
      ]
      const only = ["buy_orders_per_s_1s_v1"]
      const [all, part] = [run({}, later), run({ only }, later)]
      expect(part.rows).toEqual(partOf(all, only))
      expect(part.seconds.arrivals()).toEqual(all.seconds.arrivals())
      // Its trades are complete, so there were none: that is known long before its first book.
      expect(part.rows[0]).toMatchObject({ of: TICKER, raw: [0] })
      expect(part.rows[0]?.ts).toBeLessThan(NOON + 20_000)
    }
  )

  it("are all that is worked out: nobody pays for the others", () => {
    const only = ["spread_v1", "buy_orders_per_s_5s_v1"]
    const variables = registry.variables.map((one) =>
      only.includes(columnOf(one))
        ? one
        : {
            ...one,
            raw: () => {
              throw new Error(`Nobody asked for ${columnOf(one)}.`)
            },
          }
    )
    const part = run({ registry: { ...registry, variables }, only })
    expect(part.rows).toEqual(run({ only }).rows)
  })

  it("come in the order of the registry, whatever order they are named in", () => {
    const only = ["trade_lean_60s_v1", "spread_v1"]
    const { seconds } = run({ only })
    expect(seconds.columns).toEqual({
      market: ["spread_v1", "trade_lean_60s_v1"],
      index: [],
    })
  })

  it("have to be columns of the registry", () => {
    expect(() => run({ only: ["spread_v1", "spread_v9", "tide_v1"] })).toThrow(
      "The registry has no column spread_v9, tide_v1."
    )
  })
})

describe("without tallies of its own", () => {
  it("a reader has the same rows and arrivals, and is told when it asks for them", () => {
    const { seconds, rows } = run({ makesTallies: false })
    expect(rows).toEqual(whole.rows)
    expect(seconds.arrivals()).toEqual(whole.seconds.arrivals())
    expect(whole.seconds.tallies().length).toBeGreaterThan(0)
    expect(() => seconds.tallies()).toThrow("make no tallies")
  })

  it("a part of the columns never makes a day of the whole registry", () => {
    expect(() => run({ only: ["spread_v1"] }).seconds.tallies()).toThrow(
      "make no tallies"
    )
    expect(() => run({ only: ["spread_v1"], makesTallies: true })).toThrow(
      "cannot be saved for the whole registry"
    )
  })
})

describe("tallies that come late", () => {
  const LATE = NOON + 100_300
  /** Nothing is there at first. At `LATE` all of them come, and the reader is told. */
  function runLate(asset?: string, ask = true) {
    let known: typeof saved = []
    const seconds = createSeconds({
      registry,
      tallies: (of) => known.filter((one) => one.asset === of),
      closeOf: neverCloses,
    })
    const rows: SecondRow[] = []
    for (const event of events) {
      if (known.length === 0 && event.seenTs > LATE) {
        known = saved
        if (ask) rows.push(...seconds.renewPast(LATE, asset))
      }
      rows.push(...seconds.hear(event))
    }
    rows.push(...seconds.advance(END))
    return rows
  }
  const at = (rows: readonly SecondRow[], of: string, ts: number) => {
    const row = rows.findLast((one) => one.of === of && one.ts <= ts)
    return row && [row.raw, row.value]
  }
  const none = run({ tallies: () => [] }).rows

  it("count from the moment on that they are handed in, as if they had been there all along", () => {
    const rows = runLate()
    for (const of of [TICKER, "TESTI"])
      for (let ts = NOON + 1_000; ts < END; ts += 1_000)
        expect([ts, at(rows, of, ts)]).toEqual([
          ts,
          at(ts < LATE ? none : whole.rows, of, ts),
        ])
    expect(at(none, TICKER, LATE)).not.toEqual(at(whole.rows, TICKER, LATE))
  })

  it("change no second that ended before, also when no event has finished it yet", () => {
    let known: typeof saved = []
    const seconds = createSeconds({
      registry,
      tallies: (of) => known.filter((one) => one.asset === of),
      closeOf: neverCloses,
    })
    for (const event of events) if (event.seenTs <= LATE) seconds.hear(event)
    known = saved
    const ended = seconds.renewPast(LATE + 3_000)
    expect([...new Set(ended.map(({ ts }) => ts - NOON))]).toEqual([
      101_000, 102_000, 103_000,
    ])
    const spread = seconds.columns.market.indexOf("spread_v1")
    const spreads = (rows: readonly SecondRow[]) =>
      rows.filter(({ of }) => of === TICKER).map(({ value }) => value[spread])
    expect(spreads(ended)).toEqual([null, null, null])
    expect(spreads(seconds.advance(LATE + 4_000))).toEqual([expect.any(Number)])
  })

  it("count for the named asset alone, and for nobody who is not told", () => {
    const rows = runLate("TESTI")
    const ts = NOON + 200_000
    expect(at(rows, "TESTI", ts)).toEqual(at(whole.rows, "TESTI", ts))
    expect(at(rows, TICKER, ts)).toEqual(at(none, TICKER, ts))
    expect(at(runLate(undefined, false), TICKER, ts)).toEqual(
      at(none, TICKER, ts)
    )
  })

  it("reach a market that is silent by then, too", () => {
    let known: typeof saved = []
    const seconds = createSeconds({
      registry,
      tallies: (of) => known.filter((one) => one.asset === of),
      closeOf: neverCloses,
    })
    const quiet = events.filter(({ type }) => type !== "facts")
    for (const event of quiet) seconds.hear(event)
    seconds.advance(END)
    const before = seconds.latest(TICKER)
    known = saved
    expect(seconds.renewPast(END)).toEqual([])
    const [row] = seconds.advance(END + 1_001).filter(({ of }) => of === TICKER)
    const spread = seconds.columns.market.indexOf("spread_v1")
    expect(before?.value[spread]).toBeNull()
    expect(row?.value[spread]).toEqual(expect.any(Number))
    expect(row?.raw[spread]).toBe(before?.raw[spread])
  })
})

describe("a first second", () => {
  /** The facts of the market and its first bar were said before, and nobody says them again. */
  const startTs = NOON + 65_000
  it("leaves out the seconds before it, and the others are the same", () => {
    const [all, some] = [whole, run({ startTs })]
    expect(some.rows[0]?.ts).toBe(startTs)
    // In that second every number comes that the other one had said before.
    const after = (rows: readonly SecondRow[]) =>
      rows.filter(({ ts }) => ts > startTs)
    expect(after(some.rows)).toEqual(after(all.rows))
    expect(after(all.rows).length).toBeGreaterThan(200)
    expect(some.seconds.latest(TICKER)).toEqual(all.seconds.latest(TICKER))
    expect(some.seconds.arrivals()).toEqual(all.seconds.arrivals())
  })

  it("may lie between two seconds, or before the first event", () => {
    expect(run({ startTs: startTs + 1 }).rows[0]?.ts).toBe(startTs + 1_000)
    expect(run({ startTs: NOON - 5_000 }).rows).toEqual(whole.rows)
  })
})
