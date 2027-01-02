import { describe, expect, it } from "vitest"

import { SESSIONS } from "./clock-variables"
import { secondsOfMovement } from "./contract-variables"
import type { MarketEvent, MarketFacts } from "./events"
import { columnOf, createRegistry } from "./registry"
import { createSeconds } from "./seconds"
import { checkSettings } from "./settings"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  MORE_SETTINGS,
  neverCloses,
  NOON,
  TICKER,
} from "./testing"
import { complete, ms, seen, trade, valuesOf } from "./testing.by-hand"

const registry = createRegistry(ALL_SETTINGS)

/** The index at every second from noon on. It opens at 90 s and closes at 180 s, and settles on the readings of 121 s to 180 s. */
const readings = (
  until: number,
  value: (second: number) => number | null
): MarketEvent[] =>
  Array.from({ length: until + 1 }, (_, i) => i).flatMap((i): MarketEvent[] => {
    const one = value(i)
    return one === null
      ? []
      : [{ type: "index", index: "TESTI", ts: ms(i), value: one, ...seen(i) }]
  })

const at = (
  second: number,
  own: Partial<MarketFacts>,
  more: readonly MarketEvent[] = []
) => valuesOf(registry, [madeUpFacts(NOON, own), ...more], second)

describe("what a contract says of itself", () => {
  it("its kind, strikes, length and place in its event", () => {
    expect(at(2, {})).toMatchObject({
      ...{ is_updown: 1, is_above: 0, is_range: 0 },
      ...{ floor_strike: 50_000, cap_strike: 50_100, tie_pays_yes: 1 },
      ...{ settles_on_average_of: 60, settled_decimals: 2 },
      ...{ contract_length: 90, strikes_in_event: 3, strike_rank: 2 },
      result_before: -1,
    })
    expect(
      at(2, { floorStrike: null, kind: "above", before: "yes", index: null })
    ).toMatchObject({
      ...{ is_updown: 0, is_above: 1, floor_strike: null, tie_pays_yes: null },
      ...{ strike_rank: 3, result_before: 1, settles_on_average_of: null },
    })
  })

  it("nothing while nobody knows it", () => {
    const own = { eventStrikes: null, before: null, listedTs: null }
    expect(at(100, { ...own, seriesSinceTs: null })).toMatchObject({
      ...{ strikes_in_event: null, strike_rank: null, result_before: null },
      ...{ listed_for: null, series_age: null },
    })
    expect(
      valuesOf(
        registry,
        readings(2, () => 1),
        2
      ).is_updown
    ).toBeNull()
  })

  it("its age, and the contracts since its open", () => {
    const trades = [
      complete,
      // The last is too fresh at second 100.
      trade(91, "yes", 5_000, 200),
      trade(95, "no", 5_000, 300),
      trade(99.8, "no", 5_000, 900),
    ]
    expect(at(100, {}, trades)).toMatchObject({
      listed_for: 3_700,
      series_age: (86_400 + 100) / 86_400,
      contracts_so_far: 5,
    })
    // Whoever has missed a trade since the open does not know the sum.
    const late = { ...complete, seenTs: ms(92) }
    expect(at(100, {}, [late, ...trades.slice(1)]).contracts_so_far).toBeNull()
  })

  it("remembers the contracts of trades that are long forgotten", () => {
    const long = { closeTs: NOON + 8_000_000 }
    const trades = [complete, trade(91, "yes", 5_000, 200)]
    const now = [...trades, trade(7_000, "no", 5_000, 300)]
    expect(ALL_SETTINGS.barReachSeconds).toBeLessThan(5_000)
    expect(at(7_002, long, now).contracts_so_far).toBe(5)
  })

  it("takes a change only from when it is as old as stated", () => {
    const later: MarketEvent = {
      ...madeUpFacts(NOON, { before: "yes" }),
      ...{ ts: ms(5), seenTs: ms(5) + 1 },
    }
    expect(at(5, {}, [later]).result_before).toBe(-1)
    expect(at(6, {}, [later]).result_before).toBe(1)
  })
})

describe("a gap in what the contracts say", () => {
  const OTHER = "KXTEST15M-30JAN021230-30"
  const gap = (tickers: readonly string[] | null): MarketEvent => ({
    ...{ type: "gap", stream: "facts", tickers, ...seen(100) },
  })
  /** The facts come again at second 110, as they were or changed. */
  const again = (own: Partial<MarketFacts> = {}): MarketEvent => ({
    ...madeUpFacts(NOON, own),
    ...{ ts: ms(110), ...seen(110) },
  })
  const index = readings(130, () => 50_010)

  it("leaves nothing known of them, nor of the index that they name, until they come again", () => {
    const known = { is_updown: 1, strike_rank: 2, edge_distance: 10 }
    const unknown = { is_updown: null, strike_rank: null, edge_distance: null }
    expect(at(100, {}, [...index, gap(null)])).toMatchObject(known)
    for (const tickers of [null, [TICKER]]) {
      expect(at(101, {}, [...index, gap(tickers)])).toMatchObject(unknown)
      // Those from before do not count again, however long it takes.
      const later = [...index, gap(tickers), again()]
      expect(at(110, {}, later)).toMatchObject(unknown)
      expect(at(111, {}, later)).toMatchObject(known)
    }
    expect(
      at(111, {}, [...index, gap(null), again({ eventStrikes: [50_000] })])
    ).toMatchObject({ ...known, strike_rank: 1 })
  })

  it("is about the named markets alone", () => {
    expect(at(101, {}, [...index, gap([OTHER])])).toMatchObject({
      is_updown: 1,
    })
  })

  it("gives the same rows to a bot with a timer and to a job without one", () => {
    const events = inOrder([
      madeUpFacts(),
      ...madeUpMarket({ seed: 21, seconds: 130 }),
      gap(null),
      again(),
    ])
    const runOf = (some: readonly MarketEvent[], withTimer: boolean) => {
      const seconds = createSeconds({
        registry,
        tallies: () => [],
        closeOf: neverCloses,
      })
      let before = NOON
      const rows = some.flatMap((event) => {
        const between = withTimer
          ? seconds.advance((before + event.seenTs) / 2)
          : []
        before = event.seenTs
        return [...between, ...seconds.hear(event)]
      })
      rows.push(...seconds.advance(NOON + 140_000))
      return { rows, seconds }
    }
    const job = runOf(events, false)
    expect(runOf(events, true).rows).toEqual(job.rows)
    const column = job.seconds.columns.market.indexOf("is_updown_v1")
    const known = job.rows.filter(({ of }) => of === TICKER)
    expect(
      known.flatMap(({ ts, raw }) =>
        raw[column] === null ? [(ts - NOON) / 1_000] : []
      )
      // At second 0 it is known that the market is there, and its facts are not as old as stated.
    ).toEqual([0, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110])
  })

  it("is nothing to a registry without them", () => {
    const before = createRegistry(MORE_SETTINGS)
    const rowsOf = (some: readonly MarketEvent[]) => {
      const seconds = createSeconds({
        registry: before,
        tallies: () => [],
        closeOf: neverCloses,
      })
      const rows = some.flatMap((event) => seconds.hear(event))
      return [...rows, ...seconds.advance(NOON + 140_000), seconds.tallies()]
    }
    const events = madeUpMarket({ seed: 22, seconds: 130 })
    expect(rowsOf(inOrder([...events, gap(null)]))).toEqual(rowsOf(events))
  })
})

describe("the index against the strike", () => {
  const above = { capStrike: null }

  it("is above zero where the contract would pay", () => {
    const some = readings(100, () => 50_020)
    expect(at(100, above, some)).toMatchObject({
      edge_distance: 20,
      edge_distance_bps: (20 * 10_000) / 50_020,
    })
    const below = { floorStrike: null, capStrike: 50_000 }
    expect(at(100, below, some).edge_distance).toBe(-20)
    // Of a range the nearer edge: inside, above and below.
    const range = { kind: "range", floorStrike: 50_000 } as const
    expect(at(100, { ...range, capStrike: 50_030 }, some).edge_distance).toBe(
      10
    )
    expect(at(100, { ...range, capStrike: 50_015 }, some).edge_distance).toBe(
      -5
    )
    const over = { ...range, floorStrike: 50_025, capStrike: 50_050 }
    expect(at(100, over, some).edge_distance).toBe(-5)
    expect(
      at(100, { floorStrike: null, capStrike: null }, some).edge_distance
    ).toBeNull()
    expect(
      at(100, { ...above, index: "OTHERI" }, some).edge_distance
    ).toBeNull()
  })

  it("is nothing outside the contract's own time", () => {
    const some = readings(190, () => 50_020)
    for (const second of [89, 181])
      expect(at(second, above, some)).toMatchObject({
        ...{ edge_distance: null, average_fixed_share: null },
        ...{ seconds_to_close: null, weekday: null, listed_for: null },
      })
    for (const second of [90, 180])
      expect(at(second, above, some).edge_distance).toBe(20)
  })

  it("knows how much of the average is fixed, and what the rest has to do", () => {
    // 20 readings at 50,060, of which two are missing, and 50,000 from then on.
    const some = readings(141, (i) =>
      i === 125 || i === 126 ? null : i <= 140 ? 50_060 : 50_000
    )
    const end = (18 * 50_060 + 42 * 50_000) / 60
    expect(at(120, above, some)).toMatchObject({
      ...{ average_fixed_share: 0, average_missing: 0 },
      ...{ average_so_far_bps: null },
      average_slack_bps: (60 * 10_000) / 50_060,
    })
    const now = at(142, { ...above, floorStrike: 50_010 }, some)
    expect(now.average_fixed_share).toBe(21 / 60)
    expect(now.average_missing).toBe(2)
    const soFar = (18 * 50_060 + 50_000) / 19
    expect(now.average_so_far_bps).toBeCloseTo(
      ((soFar - 50_010) * 10_000) / 50_000,
      9
    )
    // 39 readings carry what the average of 60 has to spare.
    expect(now.average_slack_bps).toBeCloseTo(
      ((end - 50_010) * 60 * 10_000) / (39 * 50_000),
      9
    )
  })

  it("moves less the more of the average is fixed", () => {
    // By hand: each reading to come shifts with every move before it.
    const byHand = (all: number, left: number): number => {
      let sum = 0
      for (let second = 1; second <= left; second++) {
        const after = Math.min(all, left - second + 1)
        sum += (after / all) ** 2
      }
      return sum
    }
    for (const left of [0, 1, 30, 59, 60, 61, 900])
      expect(secondsOfMovement(60, left)).toBeCloseTo(byHand(60, left), 9)
    expect(secondsOfMovement(1, 45)).toBe(45)
  })

  it("counts the distance in moves that the index usually makes until the close", () => {
    const some = readings(150, (i) => (i % 2 === 0 ? 50_000 : 50_050))
    const values = at(100, above, some)
    // Looked at every 15 s, at 69, 84 and 99 s, it goes down and up again. From second 99, the newest, 81 are left.
    const squares = (50 / 50_050) ** 2 + (50 / 50_000) ** 2
    const swing = Math.sqrt(squares / 30)
    const expected = swing * Math.sqrt(secondsOfMovement(60, 81))
    expect(values.swing_to_close_30s).toBeCloseTo(expected, 12)
    expect(values.edge_distance_moves_30s).toBeCloseTo(
      50 / (expected * 50_050),
      9
    )
    const still = at(
      100,
      above,
      readings(100, () => 50_020)
    )
    expect(still.swing_to_close_30s).toBe(0)
    expect(still.edge_distance_moves_30s).toBeNull()
  })

  it("knows the move of the window before", () => {
    const some = readings(100, (i) => (i < 90 ? 50_000 : 50_500))
    expect(at(90, above, some).index_move_window_before).toBeNull()
    expect(at(91, above, some).index_move_window_before).toBe(
      50_500 / 50_000 - 1
    )
    const long = { ...above, openTs: NOON + 60_000, closeTs: NOON + 9e7 }
    expect(at(91, long, some).index_move_window_before).toBeNull()
  })
})

describe("the clock", () => {
  /** One contract that is open all week. */
  const open = (ts: number) => {
    const seconds = createSeconds({
      registry,
      tallies: () => [],
      closeOf: neverCloses,
    })
    const own = { openTs: ts - 61_000, closeTs: ts + 839_000 }
    seconds.hear(madeUpFacts(ts - 10_000, own))
    seconds.advance(ts + 1)
    const row = seconds.latest(TICKER)
    return (name: string) =>
      row?.raw[seconds.columns.market.indexOf(`${name}_v1`)]
  }

  it("says where the contract is in its own time", () => {
    const value = open(NOON + 17_000)
    expect(value("seconds_since_open")).toBe(61)
    expect(value("seconds_to_close")).toBe(839)
    expect(value("minute_of_window")).toBe(1)
    expect(value("second_of_minute")).toBe(17)
  })

  it.each([
    // Winter time in New York is five hours behind UTC, summer time four.
    ["2030-01-02T14:29:59Z", 9, 3, 0, 29, 0, 0, 0],
    ["2030-01-02T14:30:00Z", 9, 3, 0, 29, 1, 0, 0],
    ["2030-01-02T21:00:00Z", 16, 3, 0, 29, 0, 0, 0],
    ["2030-01-01T15:00:00Z", 10, 2, 0, 30, 0, 1, 0],
    ["2030-01-03T18:00:00Z", 13, 4, 0, 28, 0, 0, 1],
    ["2030-07-01T03:00:00Z", 23, 0, 1, 0, 0, 0, 0],
    ["2030-07-06T16:00:00Z", 12, 6, 1, 25, 0, 0, 0],
  ] as const)(
    "%s",
    (time, hour, weekday, weekend, left, isOpen, holiday, short) => {
      const value = open(Date.parse(time))
      expect({
        hour: value("new_york_hour"),
        weekday: value("weekday"),
        weekend: value("is_weekend"),
        left: value("days_to_month_end"),
        isOpen: value("is_us_stocks_open"),
        holiday: value("is_us_stock_holiday"),
        short: value("is_us_stock_short_day"),
      }).toEqual({ hour, weekday, weekend, left, isOpen, holiday, short })
    }
  )

  it("names the sessions by the hour in UTC", () => {
    for (const hour of [0, 6, 7, 8, 13, 16, 20, 21, 23]) {
      const value = open(Date.UTC(2030, 0, 2, hour))
      for (const [place, [from, to]] of Object.entries(SESSIONS))
        expect(value(`is_${place}_session`)).toBe(
          hour >= from && hour < to ? 1 : 0
        )
    }
  })
})

describe("a registry without the age of the facts", () => {
  const before = createRegistry(MORE_SETTINGS)
  const events = madeUpMarket({ seed: 5, seconds: 120 })
  const runOf = (some: readonly MarketEvent[]) => {
    const seconds = createSeconds({
      registry: before,
      tallies: () => [],
      closeOf: neverCloses,
    })
    const rows = some.flatMap((event) => seconds.hear(event))
    rows.push(...seconds.advance(NOON + 400_000))
    return { rows, tallies: seconds.tallies(), arrivals: seconds.arrivals() }
  }

  it("has none of these variables and gives the same rows when it hears facts", () => {
    const names = before.variables.map(columnOf)
    expect(names).not.toContain("is_updown_v1")
    expect(names).not.toContain("weekday_v1")
    // In the same order, which is a part of the id. What needs no setting of its own stands behind these variables.
    expect(
      registry.variables.map(columnOf).filter((one) => names.includes(one))
    ).toEqual(names)
    const [first, ...rest] = events
    if (!first) throw new Error("No event.")
    expect(runOf([first, { ...madeUpFacts(), seenTs: NOON }, ...rest])).toEqual(
      runOf(events)
    )
  })
})

it("goes on while the market is silent, and counts no second of it for usual", () => {
  const seconds = createSeconds({
    registry,
    tallies: () => [],
    closeOf: neverCloses,
  })
  const long = { openTs: NOON, closeTs: NOON + 3_000_000 }
  seconds.hear(madeUpFacts(NOON, long))
  const rows = seconds.advance(NOON + 2_900_001)
  const column = seconds.columns.market.indexOf("seconds_to_close_v1")
  expect(rows.at(-1)?.raw[column]).toBe(100)
  // From the second in which the facts are old enough, one row a second.
  expect(rows).toHaveLength(2_900)
  expect(seconds.tallies().every(({ hours }) => !hours[12])).toBe(true)
})

it("refuses an age or a timetable that cannot be one", () => {
  const { ageSeconds } = ALL_SETTINGS
  const wrong = [
    { ...ALL_SETTINGS, ageSeconds: { ...ageSeconds, facts: -1 } },
    { ...ALL_SETTINGS, stockHours: { week: [], days: {} } },
  ]
  for (const one of wrong) expect(() => checkSettings(one)).toThrow()
})
