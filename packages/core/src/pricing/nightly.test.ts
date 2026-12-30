import { describe, expect, it } from "vitest"
import type { MarketBars } from "../backtest"
import { squaredMoves } from "../readings"
import { barsFrom, ruleWith } from "../sim/testing"
import golden from "./nightly-golden.json"
import {
  DAYS_BEHIND_A_NIGHT,
  learnNights,
  marketsWith,
  minuteMoves,
  modelOn,
  nightAt,
  numbersOf,
  onNightly,
} from "./nightly"
import type { MinuteMoves, ModelNight } from "./nightly"
import { BITCOIN_MODEL, modelOf } from "./volatility-coins"

const MINUTE = 60_000
const DAY = 1_440 * MINUTE
const START = Date.parse(golden.start)

/**
 * The made-up minutes of research/model/export_nights.py, digit for digit. The
 * moves come in regimes that last some hours: lively, very quiet, or standing still.
 */
function madeUp(days = golden.days): MinuteMoves {
  let state = golden.seed
  let level = 1
  const draw = (): number => {
    state = (1_664_525 * state + 1_013_904_223) % 4_294_967_296
    return state / 4_294_967_296
  }
  const moved = Array.from({ length: days * 1_440 }, (_, began) => {
    const [change, kind, shock, still] = [draw(), draw(), draw(), draw()]
    if (change < 0.002)
      level = kind < 0.05 ? 0 : kind < 0.15 ? 0.0005 : 0.25 + 3 * kind
    const hour = Math.floor(began / 60) % 24
    // The first day was a Thursday.
    const weekend = (Math.floor(began / 1_440) + 3) % 7 >= 5
    const busy = 1 + (hour >= 13 && hour < 21 ? 0.5 : 0) - (weekend ? 0.3 : 0)
    const size = (0.1 + shock) * (0.1 + shock) * 4
    return still < 0.03 ? 0 : 1e-8 * level * busy * size
  })
  return { from: START + MINUTE, moved }
}

const moves = madeUp()
const midnight = (day: number): number => START + day * DAY
/** Whether two lists hold the same numbers, up to the last digit that a night keeps. */
function expectSame(
  found: readonly number[] | undefined,
  wanted: readonly number[]
): void {
  expect(found).toHaveLength(wanted.length)
  wanted.forEach((value, i) => expect(found?.[i]).toBeCloseTo(value, 7))
}
/** The same minutes with one of them changed: the one that ended at `ts`. */
const withMove = (ts: number, moved: number): MinuteMoves => ({
  ...moves,
  moved: moves.moved.with((ts - moves.from) / MINUTE, moved),
})

describe("learnNights", () => {
  const nights = learnNights(BITCOIN_MODEL, moves, midnight(0), midnight(80))

  it("makes one night a day, from the first with enough days behind it to the last whose minutes have all ended", () => {
    expect(nights.map(({ ts }) => ts)).toEqual(
      [71, 72, 73, 74, 75, 76, 77, 78].map(midnight)
    )
  })

  it("learns the same numbers as the fit that the rule was tested with", () => {
    for (const { day, hours, minutes, horizons = [] } of golden.nights) {
      const night = nights.find(({ ts }) => ts === Date.parse(day))
      expectSame(night?.hours, hours)
      expectSame(night?.minutes, minutes)
      horizons.forEach((horizon, i) => {
        expect(night?.horizons[i]?.minutes).toBe(horizon.minutes)
        expectSame(night?.horizons[i]?.weights, horizon.weights)
      })
    }
  })

  it("fits the weights again on Fridays and keeps them for the six nights after", () => {
    const [friday, ...week] = nights
    const next = week.pop()
    expect(new Date(friday?.ts ?? 0).getUTCDay()).toBe(5)
    for (const night of week) {
      expect(night.horizons).toEqual(friday?.horizons)
      expect(night.hours).not.toEqual(friday?.hours)
    }
    expect(next?.horizons).not.toEqual(friday?.horizons)
  })

  it("knows nothing of what came after its midnight", () => {
    // The last minute of the 74th day ends at midnight sharp and belongs to it.
    const last = learnNights(
      BITCOIN_MODEL,
      withMove(midnight(75), 1e-5),
      midnight(71),
      midnight(78)
    )
    expect(last.slice(0, 4)).toEqual(nights.slice(0, 4))
    expect(last[4]).not.toEqual(nights[4])
    const after = learnNights(
      BITCOIN_MODEL,
      withMove(midnight(75) + MINUTE, 1e-5),
      midnight(71),
      midnight(78)
    )
    expect(after.slice(0, 5)).toEqual(nights.slice(0, 5))
    expect(after[5]).not.toEqual(nights[5])
  })

  it("needs so many days behind a night, whatever the day of the week", () => {
    const back = (night: number, days: number): MinuteMoves => {
      const first = (night - days) * 1_440
      return {
        from: midnight(night - days) + MINUTE,
        moved: moves.moved.slice(first, night * 1_440),
      }
    }
    for (const night of [77, 78])
      expect(
        learnNights(
          BITCOIN_MODEL,
          back(night, DAYS_BEHIND_A_NIGHT),
          midnight(night),
          midnight(night)
        )
      ).toEqual([nights[night - 71]])
    // A Thursday rests on the fit of the Friday before.
    const short = back(77, DAYS_BEHIND_A_NIGHT - 1)
    expect(
      learnNights(BITCOIN_MODEL, short, midnight(77), midnight(77))
    ).toEqual([])
  })

  it("learns nothing from a coin that stands still", () => {
    const still = { ...moves, moved: moves.moved.map(() => 0) }
    expect(
      learnNights(BITCOIN_MODEL, still, midnight(71), midnight(78))
    ).toEqual([])
  })
})

describe("minuteMoves", () => {
  const at = (minute: number): number => START + minute * MINUTE
  const spot = (minute: number, close: number) => ({ ts: at(minute), close })

  it("takes a minute as the index measured it, and fills a hole with the step between two prices", () => {
    const index = [
      { ...spot(1, 100), moved: 3e-8 },
      // The index has a price for the end of this minute and lacks a reading inside it.
      spot(2, 101),
      { ...spot(4, 102), moved: 5e-8 },
    ]
    const trades = [spot(1, 200), spot(2, 201), spot(3, 199), spot(4, 198)]
    expect(minuteMoves(index, trades, at(1), at(4))).toEqual({
      from: at(1),
      moved: [3e-8, squaredMoves([200, 201]), squaredMoves([201, 199]), 5e-8],
    })
  })

  it("lets a price hold until the next trade, also one from before the first minute", () => {
    const trades = [spot(-9, 200), spot(3, 202)]
    expect(minuteMoves([], trades, at(1), at(4)).moved).toEqual([
      0,
      0,
      squaredMoves([200, 202]),
      0,
    ])
  })

  it("counts a minute that nobody knows as one without a move", () => {
    expect(minuteMoves([], [spot(2, 200)], at(1), at(3)).moved).toEqual([
      0, 0, 0,
    ])
  })
})

const night = (ts: number): ModelNight => ({
  ts,
  hours: BITCOIN_MODEL.hours.map((hour) => hour * 1.1),
  minutes: BITCOIN_MODEL.minutes.map((minute) => minute * 0.9),
  horizons: BITCOIN_MODEL.horizons.map((horizon) => ({
    ...horizon,
    weights: horizon.weights.map((weight) => weight + 0.01),
  })),
})

describe("nightAt", () => {
  const nights = [0, 1, 3].map((day) => night(midnight(day)))

  it("has no night without nights, and none before the first", () => {
    expect(nightAt([], midnight(1))).toBeNull()
    expect(nightAt(nights, midnight(0) - 1)).toBeNull()
  })

  it("lets a night hold from the moment after its midnight", () => {
    // At midnight sharp the day that ends still holds.
    expect(nightAt(nights, midnight(0))).toBeNull()
    expect(nightAt(nights, midnight(0) + 1)).toBe(nights[0])
    expect(nightAt(nights, midnight(1))).toBe(nights[0])
    expect(nightAt(nights, midnight(1) + 1)).toBe(nights[1])
  })

  it("keeps the newest night when a later one is missing", () => {
    expect(nightAt(nights, midnight(2) + MINUTE)).toBe(nights[1])
    expect(nightAt(nights, midnight(30))).toBe(nights[2])
  })
})

describe("modelOn", () => {
  it("puts the night's numbers in place of the fixed ones and keeps the rest of the coin's", () => {
    const ether = modelOf("ETH")
    if (!ether) throw new Error("Ether has numbers.")
    const { hours, minutes, horizons } = night(START)
    expect(modelOn(ether, night(START))).toEqual({
      ...ether,
      hours,
      minutes,
      horizons,
    })
  })
})

describe("past markets with the odds of the nights", () => {
  const odds = (value: number): Uint16Array => new Uint16Array(15).fill(value)
  const usual: MarketBars = barsFrom(
    Array.from({ length: 15 }, () => [48, 50] as const),
    { odds: odds(6_000), expectedMove: 0.002, lastWindowSd: 1.5 }
  )
  const learned = { odds: odds(7_000), expectedMove: 0.003, lastWindowSd: 1.1 }
  const both: MarketBars = { ...usual, nightly: learned }
  const swapped: MarketBars = { ...usual, ...learned, numbers: "nightly" }

  it("have the three of the nights in place, and nothing else changed", () => {
    expect(onNightly(both)).toEqual(swapped)
    expect(marketsWith("nightly", [both])).toEqual([swapped])
  })

  it("are none for a market without them", () => {
    expect(onNightly(usual)).toBeNull()
    // It stays among the markets, because it was open. It only has no odds.
    expect(marketsWith("nightly", [both, usual])).toEqual([
      swapped,
      {
        ...usual,
        odds: odds(0),
        expectedMove: null,
        lastWindowSd: null,
        numbers: "nightly",
      },
    ])
  })

  it("stay as they are when they have the right ones", () => {
    const [once] = marketsWith("nightly", [both])
    expect(once && onNightly(once)).toBe(once)
    expect(once && marketsWith("nightly", [once])[0]).toBe(once)
    // A rule that asks for nothing gets the very markets that it was given.
    expect(marketsWith(undefined, [both, usual])).toEqual([both, usual])
    expect(marketsWith(undefined, [both])[0]).toBe(both)
  })

  it("never pass for the usual odds", () => {
    expect(marketsWith(undefined, [swapped])).toEqual([
      { ...usual, odds: odds(0), expectedMove: null, lastWindowSd: null },
    ])
  })

  it("are what a rule asks for with its entry", () => {
    const edge = { kind: "edge", minEdge: 1, odds: "blended" } as const
    const asks = (entry: Parameters<typeof ruleWith>[0]) =>
      numbersOf(ruleWith(entry))
    expect(asks({ entry: { ...edge, numbers: "nightly" } })).toBe("nightly")
    expect(asks({ entry: edge })).toBeUndefined()
    expect(asks({ entry: { kind: "always", side: "yes" } })).toBeUndefined()
  })
})
