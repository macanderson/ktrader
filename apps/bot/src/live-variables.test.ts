/** The same numbers and odds as the table, what a rule buys by them, and nothing while nobody asks. */
import { score } from "@ktrader/core/models/score"
import type { Intent, MarketView } from "@ktrader/core/engine"
import { applyFill, flatPosition } from "@ktrader/core/risk/account"
import { NEW_RULE_STATE, stepRule } from "@ktrader/core/sim/rule-engine"
import { market, ruleWith, viewWith } from "@ktrader/core/sim/testing"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { DAY_MS } from "@ktrader/core/variables/past"
import { NOON, TICKER } from "@ktrader/core/variables/testing"
import { PRICE_ONE } from "@ktrader/core/units"
import { linesOf, rowsOf } from "@ktrader/live/variables/made-up-hour"
import type { Holes } from "@ktrader/live/variables/made-up-hour"
import { fillSecondTable } from "@ktrader/live/variables/second-table"
import type { TableRow } from "@ktrader/live/variables/second-table"
import { beforeAll, describe, expect, it } from "vitest"

import {
  dayBefore,
  emptyTallies,
  EVERY_COLUMN,
  heardBy,
  hourFrom,
  keptStore,
  MIDNIGHT,
  MOVING_MODEL,
  OTHER,
  registry,
  rig,
  save,
  SERIES,
  STREAMS_MODEL,
  tableRows,
} from "./testing/variables-hour"

const MINUTE = 60_000
const HOUR = 3_600
const DOWN = { from: NOON + 40 * MINUTE, to: NOON + 40 * MINUTE + 3_000 }
const HOLES: Holes = {
  askedAt: NOON + 10 * MINUTE,
  lost: [
    { channel: "orderbook_delta", at: NOON + 20 * MINUTE },
    { channel: "trade", at: NOON + 30 * MINUTE },
  ],
  down: [DOWN.from, DOWN.to],
}

/** How long the runner has to hear the index for every column, and for `MOVING_MODEL`. */
const WARM = { every: 130_000, moving: 10_000 }
/** Whether it has by `t`: since the start, and again since the connection was down. */
const isWarm = (t: number, ms: number): boolean =>
  t > (t > DOWN.from ? DOWN.to + 2_000 : NOON) + ms

/** What one look at `ticker` gave, by the second that had just ended. */
interface Look {
  t: number
  ticker: string
  second: number | null | undefined
  inputs: (number | null)[]
  every: number | null
  moving: number | null
}

describe("a made-up hour through LiveVariables and into the table", () => {
  const steps = linesOf(hourFrom(NOON, HOUR, 31), NOON, HOLES)
  let table: TableRow[]
  let heard: MarketEvent[]
  /** Looks just after each second ended, and at the very moment it ends. */
  let after: Look[]
  let exact: Look[]
  let runnersMade: number
  let rows: ReturnType<typeof tableRows>

  beforeAll(async () => {
    const before = [2, 1].flatMap((days) => {
      const from = NOON - days * DAY_MS
      return rowsOf(linesOf(hourFrom(from, 600, 10 * days), from))
    })
    const past = await fillSecondTable(before, {
      registry,
      from: MIDNIGHT - 2 * DAY_MS,
      until: MIDNIGHT,
      tallies: [],
      write: () => undefined,
    })
    table = []
    await fillSecondTable(rowsOf(steps), {
      registry,
      from: MIDNIGHT,
      until: MIDNIGHT + DAY_MS,
      tallies: past.tallies,
      write: (row) => void table.push(row),
    })
    rows = tableRows(table)
    heard = heardBy(steps)
    const store = await keptStore(past.tallies)
    const every = await save(store, EVERY_COLUMN)
    const moving = await save(store, MOVING_MODEL)

    const looks = async (offset: number): Promise<Look[]> => {
      const one = rig(store, NOON - 5_000)
      one.variables.want(every, SERIES, "TESTI")
      one.variables.want(moving, SERIES, "TESTI")
      await one.settle()
      const seen: Look[] = []
      let t = NOON
      const lookUpTo = (seenTs: number): void => {
        for (; t + offset < seenTs && t <= NOON + HOUR * 1_000; t += 1_000)
          for (const ticker of [TICKER, OTHER]) {
            const now = t + offset
            const all = one.variables.oddsOf(every, ticker, now, 0.5)
            const small = one.variables.oddsOf(moving, ticker, now, 0.5)
            seen.push({
              t,
              ticker,
              second: all.reading?.marketSecond,
              inputs: all.reading?.inputs ?? [],
              every: all.odds,
              moving: small.odds,
            })
          }
      }
      for (const event of heard) {
        lookUpTo(event.seenTs)
        one.variables.hear(event)
      }
      lookUpTo(Infinity)
      runnersMade = one.runners.length
      return seen
    }
    after = await looks(1)
    exact = await looks(0)
  }, 300_000)

  /** What the table has of the second that ends at `t`, in the order of the model's inputs. */
  const inTable = (ticker: string, t: number): (number | null)[] => {
    const at = rows(ticker, t)
    return EVERY_COLUMN.form.inputs.map(
      ({ column, of, part }) =>
        at[of]?.[part][at.columns[of].indexOf(column)] ?? null
    )
  }

  it("has the numbers of the table to the digit at every second", () => {
    expect(after).toHaveLength(2 * (HOUR + 1))
    const differing = after.find(
      ({ t, ticker, inputs }) =>
        (inputs.length > 0 || isWarm(t, WARM.every)) &&
        JSON.stringify(inputs) !== JSON.stringify(inTable(ticker, t))
    )
    expect(
      differing && [differing.t, differing.ticker, differing.inputs]
    ).toEqual(
      differing && [
        differing.t,
        differing.ticker,
        inTable(differing.ticker, differing.t),
      ]
    )
    // Not an empty proof: nearly every column was there at some second.
    const known = EVERY_COLUMN.form.inputs.filter((_, i) =>
      after.some(({ inputs }) => inputs[i] !== null)
    )
    expect(known).toHaveLength(EVERY_COLUMN.form.inputs.length)
    expect(runnersMade).toBe(1)
  })

  it("has the odds that score gives over the rows of the table", () => {
    const expected = (ticker: string, t: number) =>
      score(MOVING_MODEL, 0.5, rows(ticker, t)).odds
    const differing = after.filter(
      ({ t, ticker, moving }) =>
        (moving !== null || isWarm(t, WARM.moving)) &&
        moving !== expected(ticker, t)
    )
    expect(differing.slice(0, 3)).toEqual([])
    expect(new Set(after.map(({ moving }) => moving)).size).toBeGreaterThan(500)
    // With holes in the hour, some seconds have none.
    expect(after.some(({ moving }) => moving === null)).toBe(true)
  })

  it("reads the row of the second before at the very end of a second, as a study does", () => {
    const differing = exact.find(
      ({ t, ticker, inputs }) =>
        (inputs.length > 0 || isWarm(t, WARM.every)) &&
        t > NOON &&
        JSON.stringify(inputs) !== JSON.stringify(inTable(ticker, t - 1_000))
    )
    expect(differing?.t).toBeUndefined()
    const at = NOON + WARM.every
    expect(exact.find(({ t }) => t === at)?.second).toBe(at - 1_000)
    expect(after.find(({ t }) => t === at)?.second).toBe(at)
  })

  /** What a rule does over the hour with these odds at each second, each order filled whole. */
  function buys(odds: readonly (number | null)[]) {
    const rule = ruleWith({
      entry: { kind: "edge", minEdge: 5, odds: "model" },
      maxEntries: 1_000,
      exit: { after: 30 },
      filters: { secondsLeft: { min: 0, max: 10_000 } },
    })
    const spec = market({
      ticker: TICKER,
      openTs: NOON,
      closeTs: NOON + 2 * HOUR * 1_000,
    })
    let state = NEW_RULE_STATE
    let position = flatPosition(TICKER)
    const did: string[] = []
    odds.forEach((one, i) => {
      const model = one === null ? null : one / PRICE_ONE
      const view: MarketView = viewWith({
        ...{ ts: NOON + i * 1_000, spec, position },
        ...{ model, blended: model },
      })
      const step = stepRule(rule, state, view)
      state = step.state
      for (const intent of step.intents) {
        did.push(JSON.stringify([view.ts, intent]))
        if (intent.kind !== "place") continue
        const { book, price, qty } = intent.request
        position = applyFill(position, { book, price, qty, fee: 0 })
      }
    })
    return did
  }

  it("makes an edge rule buy the same from both paths, and nothing on a second without odds", () => {
    const mine = after.filter(({ ticker }) => ticker === TICKER)
    const theirs = mine.map(({ t, moving }) =>
      moving !== null || isWarm(t, WARM.moving)
        ? score(MOVING_MODEL, 0.5, rows(TICKER, t)).odds
        : null
    )
    const bought = buys(mine.map(({ moving }) => moving))
    expect(bought).toEqual(buys(theirs))
    expect(bought.length).toBeGreaterThan(5)
    const without = new Set(
      mine.filter(({ moving }) => moving === null).map(({ t }) => t)
    )
    expect(without.size).toBeGreaterThan(0)
    // A rule may sell on such a second, and may not buy.
    const boughtBlind = bought.filter((one) => {
      const [ts, intent] = JSON.parse(one) as [number, Intent]
      return (
        without.has(ts) && intent.kind === "place" && !intent.request.reduceOnly
      )
    })
    expect(boughtBlind).toEqual([])
  })
})

describe("nobody wants a model", () => {
  /** An event that counts who looks at it. */
  function watched() {
    const reads = { count: 0 }
    const event = new Proxy({} as MarketEvent, {
      get() {
        reads.count += 1
        return undefined
      },
    })
    return { event, reads }
  }

  async function counted() {
    const store = await keptStore(emptyTallies([dayBefore(2), dayBefore(1)]))
    const hash = await save(store, STREAMS_MODEL)
    const asked = { count: 0 }
    const one = rig(
      {
        ...store,
        read: (name) => {
          asked.count += 1
          return store.read(name)
        },
      },
      NOON
    )
    return { ...one, hash, asked }
  }

  it("makes no runner, starts no timer, reads nothing and does not look at an event", async () => {
    const { variables, asked, timers, runners, clock } = await counted()
    const { event, reads } = watched()
    for (let i = 0; i < 1_000; i++) variables.hear(event)
    clock.runUntil(NOON + MINUTE)
    variables.advance(clock.now())
    await variables.settled()
    expect([reads.count, asked.count, timers.started, runners.length]).toEqual([
      0, 0, 0, 0,
    ])
  })

  it("is the same again after the last drop, which stops the timer and forgets the runner", async () => {
    const { variables, hash, asked, timers, runners, settle, clock } =
      await counted()
    variables.want(hash, SERIES, "TESTI")
    variables.want(hash, SERIES, "TESTI")
    await settle()
    expect([timers.started, runners.length]).toEqual([1, 1])
    variables.drop(hash, SERIES)
    expect(timers.stopped).toBe(0)
    variables.drop(hash, SERIES)
    expect(timers.stopped).toBe(1)
    const before = asked.count
    const { event, reads } = watched()
    variables.hear(event)
    clock.runUntil(clock.now() + 10 * MINUTE)
    expect([reads.count, asked.count - before]).toEqual([0, 0])
    expect(variables.oddsOf(hash, TICKER, clock.now(), 0.5).odds).toBeNull()
    // Wanted again, it is read and made anew.
    variables.want(hash, SERIES, "TESTI")
    await settle()
    expect([timers.started, runners.length]).toEqual([2, 2])
  })
})
