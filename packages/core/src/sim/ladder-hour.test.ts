import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { fairValue } from "../pricing/fair-value"
import { bitcoinDays } from "../testing/bitcoin-days"
import { PRICE_ONE } from "../units"
import {
  contractsOf,
  hourName,
  ladderHours,
  withWindowStrikes,
  withWindowTails,
} from "./ladder-hour"

const MINUTE = 60_000
/** So many levels that the price stays between them in every hour. */
const LEVELS = 30
const [DAY] = bitcoinDays({ seed: 1, days: 1, levels: LEVELS })
if (!DAY) throw new Error("There is no made-up day.")
const { windows, hourly } = DAY
const known = withWindowStrikes(hourly, windows)

describe("withWindowStrikes", () => {
  it("gives every level the strike of the 15-minute window that closes with its hour", () => {
    expect(known).toHaveLength(24 * LEVELS)
    for (const level of known) {
      const window = windows.find(({ closeTs }) => closeTs === level.closeTs)
      expect(level.windowStrike).toBe(window?.floorStrike)
    }
  })

  it("takes no window of another coin, and leaves what is known alone", () => {
    const ether = windows.map((window) => ({ ...window, coin: "ETH" }))
    const none = withWindowStrikes(hourly, ether)
    expect(none.every((level, i) => level === hourly[i])).toBe(true)
    const again = withWindowStrikes(known, [])
    expect(again.every((level, i) => level === known[i])).toBe(true)
  })
})

describe("withWindowTails", () => {
  it("gives the odds that the window's tails give, to about one hundredth of a cent", () => {
    const closeTs = Date.UTC(2026, 9, 5, 12)
    const forecast = { ts: closeTs, closeTs, mean: 50_000, sd: 40 }
    let [farthest, seen] = [0, 0]
    // From a level that is hopeless to one that is nearly sure.
    for (let strike = 49_700; strike <= 50_300; strike += 0.25) {
      const level = {
        ...{
          ticker: "LEVEL",
          kind: "above" as const,
          closeTs,
          capStrike: null,
        },
        ...{ floorStrike: strike, floorInclusive: false },
      }
      const usual = fairValue(level, forecast)?.yes ?? NaN
      const wanted = (fairValue(level, forecast, "window")?.yes ?? NaN) * 10_000
      if (wanted < 1 || wanted > 9_999) continue
      const saved = Uint16Array.of(Math.round(usual * PRICE_ONE))
      const [found = NaN] = withWindowTails(saved)
      farthest = Math.max(farthest, Math.abs(found - wanted))
      seen++
    }
    expect(seen).toBeGreaterThan(1_000)
    expect(farthest).toBeLessThan(1.1)
  })

  it("makes a favorite surer, and leaves out what has no odds", () => {
    const [none, half, favorite, longShot, most] = withWindowTails(
      Uint16Array.of(0, 5_000, 9_900, 100, 9_999)
    )
    expect([none, half]).toEqual([0, 5_000])
    expect(favorite).toBe(9_916)
    expect(longShot).toBe(84)
    // Odds are never saved as 0 or 1, which stand for no odds and for certainty.
    expect(most).toBe(9_999)
  })
})

describe("ladderHours", () => {
  const hours = ladderHours(known, "nightly")
  const levelsOf = (closeTs: number): MarketBars[] =>
    known.filter((level) => level.closeTs === closeTs)

  it("makes one market of an hour: two levels at or below the window's strike, two above", () => {
    expect(hours).toHaveLength(24)
    for (const { kind, ticker, strikes } of hours) {
      expect(kind).toBe("ladder")
      expect(strikes.every((one) => hourName(one) === ticker)).toBe(true)
      const [first, second, third, fourth] = strikes.map(
        ({ floorStrike }) => floorStrike
      )
      if (!first || !second || !third || !fourth) throw new Error("Not four.")
      const at = strikes[0]?.windowStrike ?? NaN
      expect(second <= at && at < third).toBe(true)
      // The made-up levels are 100 dollars apart, so no level is left out between these.
      expect([second - first, third - second, fourth - third]).toEqual([
        100, 100, 100,
      ])
    }
    expect(new Set(hours.map(({ ticker }) => ticker)).size).toBe(24)
    expect(contractsOf(hours)).toHaveLength(24 * 4)
  })

  it("has the last quarter of the hour and what was known when it began", () => {
    for (const { openTs, closeTs, stepMs, strikes } of hours) {
      expect([closeTs - openTs, stepMs]).toEqual([15 * MINUTE, MINUTE])
      for (const strike of strikes) {
        const level = levelsOf(closeTs).find(
          ({ ticker }) => ticker === strike.ticker
        )
        if (!level?.nightly) throw new Error("The level is not a saved one.")
        expect(strike.openTs).toBe(openTs)
        for (const column of ["bid", "ask", "low", "high", "index"] as const)
          expect([...strike[column]]).toEqual([...level[column].slice(45)])
        // The nightly numbers, because the rule asks for them.
        expect([...strike.odds]).toEqual([
          ...withWindowTails(level.nightly.odds.slice(45)),
        ])
        expect([...strike.history]).toEqual([
          ...level.history,
          ...level.index.slice(0, 45),
        ])
        expect(strike.result).toBe(level.result)
      }
    }
  })

  it("keeps nothing of the memory of the saved day that its levels came from", () => {
    const held = hours.flatMap(({ strikes }) =>
      strikes.flatMap((strike) =>
        Object.values(strike).filter((column) => ArrayBuffer.isView(column))
      )
    )
    // Four strikes an hour with eight columns each.
    expect(held).toHaveLength(24 * 4 * 8)
    for (const { buffer, byteLength } of held)
      expect(buffer.byteLength).toBe(byteLength)
  })

  it("leaves out an hour whose window is not known, or that has levels on one side only", () => {
    const [first, second] = hours
    if (!first || !second) throw new Error("There are too few hours.")
    expect(ladderHours(levelsOf(first.closeTs), "nightly")).toEqual([first])
    const unknown = hourly.filter(({ closeTs }) => closeTs === first.closeTs)
    expect(ladderHours(unknown, "nightly")).toEqual([])
    const above = levelsOf(first.closeTs).filter(
      ({ floorStrike, windowStrike = 0 }) => floorStrike > windowStrike
    )
    expect(above.length).toBeGreaterThan(1)
    expect(ladderHours(above, "nightly")).toEqual([])
    // One level that knows the strike is enough for the hour.
    const [one, ...rest] = levelsOf(second.closeTs)
    if (!one) throw new Error("There is no level.")
    const others = rest.map(({ windowStrike: _, ...level }) => level)
    expect(
      ladderHours([one, ...others], "nightly").map(({ strikes }) =>
        strikes.map(({ ticker }) => ticker)
      )
    ).toEqual([second.strikes.map(({ ticker }) => ticker)])
  })

  it("leaves out a level that opened after the last quarter began", () => {
    const [first] = hours
    if (!first) throw new Error("There is no hour.")
    const [, late] = first.strikes
    const listed = levelsOf(first.closeTs).map((level) =>
      level.ticker === late?.ticker
        ? { ...level, openTs: first.openTs + MINUTE }
        : level
    )
    const [found] = ladderHours(listed, "nightly")
    expect(found?.strikes.map(({ ticker }) => ticker)).not.toContain(
      late?.ticker
    )
    expect(found?.strikes).toHaveLength(4)
  })

  it("has no odds where the rule asks for numbers that the days do not have", () => {
    const fixed = known.map(({ nightly: _, ...level }) => level)
    const strikes = contractsOf(ladderHours(fixed, "nightly"))
    expect(strikes).toHaveLength(24 * 4)
    expect(strikes.every(({ odds }) => odds.every((one) => one === 0))).toBe(
      true
    )
  })
})
