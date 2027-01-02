import { describe, expect, it } from "vitest"
import type { MarketBars } from "../backtest"
import { barsFrom, CLOSE, OPEN } from "../sim/testing"
import type { Row } from "../sim/testing"
import { createRandom } from "../testing/random"
import { logit, sigmoid } from "./odds"
import {
  combine,
  learnFrom,
  PARTS,
  isTested,
  trustAt,
  trustOn,
  withEarlier,
} from "./trust"
import type { Learned, Trust } from "./trust"

const MINUTE = 60_000
const DAY = 86_400_000
/** Midnight UTC before `OPEN`. */
const MIDNIGHT = OPEN - (OPEN % DAY)

/** A window in which nothing moves: Kalshi asks 1¢ more than `bid`, and we say `ours` percent. */
const still = (
  openTs: number,
  bid: number,
  ours: number,
  result: MarketBars["result"] = "yes",
  bars = 15
): MarketBars =>
  barsFrom(
    Array.from({ length: bars }, (): Row => [bid, bid + 1]),
    {
      openTs,
      stepMs: (15 * MINUTE) / bars,
      odds: new Uint16Array(bars).fill(ours * 100),
      result,
    }
  )

const learnAll = (markets: readonly MarketBars[]): Learned | null =>
  learnFrom(null, markets).learned

const sharesOf = (trust: Trust): number[] => trust.map(({ share }) => share)

/** What the study wrote down: one step of a logistic regression from Kalshi's price, over all days before. */
function directly(events: readonly MarketBars[], day: number): Trust {
  return PARTS.map(([first, last]) => {
    let weight = 1 / 0.2 ** 2
    let luck = weight
    let pull = 0
    for (const one of events) {
      const age = day - Math.floor(one.openTs / DAY)
      if (age <= 0) continue
      const counts = 0.5 ** ((age - 1) / 40)
      let pulled = 0
      for (let minute = first; minute <= last; minute++) {
        const at = minute - 1
        const market = ((one.bid[at] ?? 0) + (one.ask[at] ?? 0)) / 20_000
        const gap = logit((one.odds[at] ?? 0) / 10_000) - logit(market)
        const cut = Math.max(-2, Math.min(2, gap))
        weight += counts * cut ** 2 * market * (1 - market)
        pulled += counts * cut * (Number(one.result === "yes") - market)
      }
      pull += pulled
      luck += pulled ** 2
    }
    return { share: pull / weight, error: Math.sqrt(luck) / weight }
  })
}

/** Windows in which the truth lies `share` of the way from Kalshi's price to our odds. */
function windowsWith(
  share: number,
  { seed, days, aDay }: { seed: number; days: number; aDay: number }
): MarketBars[] {
  const random = createRandom(seed)
  return Array.from({ length: days * aDay }, (_, i) => {
    const bid = 20 + Math.floor(60 * random.uniform())
    const market = (bid + 0.5) / 100
    const ours = sigmoid(logit(market) + 0.8 * random.normal())
    const truth = sigmoid(logit(market) + share * (logit(ours) - logit(market)))
    return still(
      MIDNIGHT + Math.floor(i / aDay) * DAY + (i % aDay) * 15 * MINUTE,
      bid,
      Math.round(ours * 10_000) / 100,
      random.uniform() < truth ? "yes" : "no"
    )
  })
}

describe("learning how far to trust our odds", () => {
  it("is one step of a regression over all days before, in which a day counts half after 40", () => {
    const windows = windowsWith(0.5, { seed: 3, days: 60, aDay: 4 })
    // A week without a single window in the middle.
    const events = windows.filter((_, i) => i < 80 || i >= 108)
    const day = MIDNIGHT / DAY + 60
    // Three days later nothing is new, only older.
    for (const later of [0, 3]) {
      const trust = trustAt(learnAll(events), (day + later) * DAY)
      directly(events, day + later).forEach(({ share, error }, i) => {
        expect(trust[i]?.share).toBeCloseTo(share, 12)
        expect(trust[i]?.error).toBeCloseTo(error, 12)
      })
    }
  })

  it("finds the share that is real, and knows how sure it can be", () => {
    const histories = 40
    const wrong = Array.from({ length: histories }, (_, i) => {
      const windows = windowsWith(0.3, { seed: i + 1, days: 20, aDay: 48 })
      const [first] = trustAt(learnAll(windows), MIDNIGHT + 20 * DAY)
      return ((first?.share ?? 9) - 0.3) / (first?.error ?? 0)
    })
    const mean = wrong.reduce((sum, z) => sum + z, 0) / histories
    const spread = Math.sqrt(
      wrong.reduce((sum, z) => sum + z ** 2, 0) / histories
    )
    expect(Math.abs(mean)).toBeLessThan(0.5)
    expect(spread).toBeGreaterThan(0.75)
    expect(spread).toBeLessThan(1.25)
  })

  it("learns to ignore odds that only guess", () => {
    const windows = windowsWith(0, { seed: 8, days: 60, aDay: 96 })
    for (const { share, error } of trustAt(
      learnAll(windows),
      MIDNIGHT + 60 * DAY
    ))
      expect(Math.abs(share)).toBeLessThan(3 * error)
  })

  it("waits two weeks before anything counts", () => {
    const known = learnAll(windowsWith(1, { seed: 1, days: 14, aDay: 10 }))
    const before = trustAt(known, MIDNIGHT + 14 * DAY - 1)
    expect(sharesOf(before)).toEqual([0, 0, 0, 0, 0])
    before.forEach(({ error }) => expect(error).toBeCloseTo(0.2, 12))
    for (const { share, error } of trustAt(known, MIDNIGHT + 14 * DAY)) {
      expect(share).toBeGreaterThan(0.1)
      expect(error).toBeLessThan(0.2)
    }
    expect(sharesOf(trustAt(null, OPEN))).toEqual([0, 0, 0, 0, 0])
    // Results have tested the odds from the moment that they say something.
    expect(isTested([])).toBe(false)
    expect(isTested(before)).toBe(false)
    expect(isTested(trustAt(known, MIDNIGHT + 14 * DAY))).toBe(true)
  })

  it("lets a result count from the next midnight on, not sooner", () => {
    const past = windowsWith(0.5, { seed: 2, days: 20, aDay: 4 })
    const known = learnAll(past)
    const today = MIDNIGHT + 20 * DAY
    const before = trustAt(known, today)
    const last = still(today + DAY - 15 * MINUTE, 50, 80)
    const more = learnFrom(known, [last]).learned
    expect(trustAt(more, today + DAY - 1)).toEqual(before)
    const next = sharesOf(trustAt(more, today + DAY))
    const without = sharesOf(trustAt(known, today + DAY))
    next.forEach((share, i) => expect(share).toBeGreaterThan(without[i] ?? 9))
  })

  it("dates a result by the close, so a contract over midnight says nothing before it", () => {
    const known = learnAll(windowsWith(0.5, { seed: 2, days: 20, aDay: 4 }))
    const midnight = MIDNIGHT + 21 * DAY
    // Open from 17:00 on one day to 17:00 on the next.
    const long: MarketBars = {
      ...still(midnight - 7 * 60 * MINUTE, 50, 80),
      closeTs: midnight + 17 * 60 * MINUTE,
    }
    const { learned, nights } = learnFrom(known, [
      long,
      still(midnight + 20 * 60 * MINUTE, 50, 50),
    ])
    // Nobody knew its result when that day began.
    expect(trustOn(nights, midnight)).toEqual(trustAt(known, midnight))
    expect(trustAt(learned, midnight + DAY - 1)).toEqual(
      trustAt(known, midnight)
    )
    // A window that closes on the stroke of midnight still belongs to the day before.
    const last = still(midnight - 15 * MINUTE, 50, 80)
    expect(learnAll([last])?.day).toBe(midnight / DAY - 1)
  })

  it("notes what was trusted on every day, and goes on where it stopped", () => {
    const windows = windowsWith(0.5, { seed: 4, days: 30, aDay: 6 })
    // Nothing happened on the 21st day.
    const events = windows.filter((_, i) => i < 120 || i >= 126)
    const all = learnFrom(null, events)
    expect(all.nights.map(({ ts }) => (ts - MIDNIGHT) / DAY)).toEqual(
      Array.from({ length: 30 }, (_, day) => day).filter((day) => day !== 20)
    )
    for (const { ts, trust } of all.nights) {
      const past = events.filter(({ openTs }) => openTs < ts)
      expect(trust).toEqual(trustAt(learnAll(past), ts))
      expect(trustOn(all.nights, ts)).toBe(trust)
      expect(trustOn(all.nights, ts + DAY - 1)).toBe(trust)
    }
    expect(trustOn(all.nights, MIDNIGHT - 1)).toEqual([])
    expect(trustOn(all.nights, MIDNIGHT + 20.5 * DAY)).toBe(
      all.nights[19]?.trust
    )

    // In two goes, the first one ending in the middle of a day, and out of order.
    const first = learnFrom(null, events.slice(0, 100).reverse())
    const second = learnFrom(first.learned, events.slice(100))
    expect(second.learned).toEqual(all.learned)
    expect([...first.nights, ...second.nights]).toEqual(all.nights)
  })

  it("can be told later what the days before had taught", () => {
    const windows = windowsWith(0.5, { seed: 5, days: 60, aDay: 6 })
    // A week without a window lies between the two stretches.
    const [old, recent] = [windows.slice(0, 180), windows.slice(222)]
    const all = learnAll([...old, ...recent])
    const [earlier, known] = [learnAll(old), learnAll(recent)]
    if (!all || !earlier || !known) throw new Error("nothing was learned")

    const both = withEarlier(known, earlier)
    expect([both.first, both.day]).toEqual([all.first, all.day])
    for (const days of [0, 1, 9]) {
      const ts = MIDNIGHT + (60 + days) * DAY
      trustAt(both, ts).forEach(({ share, error }, i) => {
        expect(share).toBeCloseTo(trustAt(all, ts)[i]?.share ?? 9, 12)
        expect(error).toBeCloseTo(trustAt(all, ts)[i]?.error ?? 9, 12)
      })
    }
    // Telling it again changes nothing, and neither do days it has seen itself.
    expect(withEarlier(both, earlier)).toBe(both)
    expect(withEarlier(known, all)).toBe(known)
  })

  it("changes nothing without a market, and leaves what it was given alone", () => {
    expect(learnFrom(null, [])).toEqual({ learned: null, nights: [] })
    const known = learnAll([still(OPEN, 50, 80)])
    const copy = JSON.stringify(known)
    expect(learnFrom(known, [])).toEqual({ learned: known, nights: [] })
    learnFrom(known, [still(OPEN + 15 * MINUTE, 50, 80)])
    learnFrom(known, [still(OPEN + DAY, 50, 80)])
    trustAt(known, OPEN + 30 * DAY)
    expect(JSON.stringify(known)).toBe(copy)
    expect(JSON.parse(copy)).toEqual(known)
  })
})

describe("what counts as one result", () => {
  const learnedFrom = (...event: MarketBars[]): Learned | null =>
    learnAll(event)

  it("is an event, however many price levels it has", () => {
    const one = still(OPEN, 50, 80)
    const four = learnedFrom(one, one, one, one)
    learnedFrom(one)?.today.forEach(({ weight, pull, luck }, i) => {
      expect(four?.today[i]?.weight).toBeCloseTo(weight, 12)
      expect(four?.today[i]?.pull).toBeCloseTo(pull, 12)
      expect(four?.today[i]?.luck).toBeCloseTo(luck, 12)
    })
    // One that nobody quotes does not count as half of it.
    const empty = barsFrom(
      Array.from({ length: 15 }, (): Row => [0, 1]),
      { openTs: OPEN, odds: one.odds }
    )
    expect(learnedFrom(empty, one)).toEqual(learnedFrom(one))
    // Two levels that say opposite things about the same hour cancel out.
    const other = still(OPEN, 49, 20, "no")
    const both = learnedFrom(one, { ...other, result: "yes" })
    both?.today.forEach(({ luck }) => expect(luck).toBeLessThan(0.001))
  })

  it("is a window, however fine its prices are", () => {
    const fine = learnedFrom(still(OPEN, 50, 80, "yes", 900))
    expect(fine).toEqual(learnedFrom(still(OPEN, 50, 80)))
    // Of an hour it takes a look every four minutes.
    const hour = {
      ...still(OPEN, 50, 80, "yes", 60),
      stepMs: MINUTE,
      closeTs: OPEN + 60 * MINUTE,
    }
    expect(learnedFrom(hour)).toEqual(learnedFrom(still(OPEN, 50, 80)))
  })

  it("looks at each part of the window at the right minutes", () => {
    const changed = (minute: number): number[] => {
      const window = still(OPEN, 50, 80)
      window.odds[minute - 1] = 0
      const full = learnedFrom(still(OPEN, 50, 80))
      return (learnedFrom(window)?.today ?? []).flatMap(({ weight }, i) =>
        weight === full?.today[i]?.weight ? [] : [i]
      )
    }
    const parts = Array.from({ length: 15 }, (_, i) => changed(i + 1))
    expect(parts).toEqual(
      // prettier-ignore
      [[0], [0], [0], [1], [1], [1], [2], [2], [2], [3], [3], [4], [4], [], []]
    )
  })

  it("leaves out moments without a real price or without odds of ours", () => {
    const rest = learnedFrom(still(OPEN, 50, 80))
    const withRow = (row: Row, ours = 80): Learned | null => {
      const window = barsFrom(
        Array.from({ length: 15 }, (_, i): Row => (i === 4 ? row : [50, 51])),
        { openTs: OPEN, odds: new Uint16Array(15).fill(8_000) }
      )
      window.odds[4] = ours * 100
      return learnedFrom(window)
    }
    const empty = withRow([50, 51], 0)
    expect(empty).not.toEqual(rest)
    for (const row of [
      [0, 51],
      [50, 0],
      [45, 56],
      [1.9, 3],
      [97, 98.1],
    ] as const)
      expect(withRow(row)).toEqual(empty)
    for (const row of [
      [46, 56],
      [2, 3],
      [97, 98],
    ] as const)
      expect(withRow(row)).not.toEqual(empty)
  })

  it("learns nothing from a market that was settled between yes and no", () => {
    const day = still(OPEN, 50, 80)
    const odd = still(OPEN + 15 * MINUTE, 50, 80, 4_000)
    expect(learnedFrom(day, odd)).toEqual(learnedFrom(day))
  })

  it("takes no gap for larger than it can be", () => {
    // From 50% that is up to 88%.
    expect(learnedFrom(still(OPEN, 49.5, 99))).toEqual(
      learnedFrom(still(OPEN, 49.5, 90))
    )
    expect(learnedFrom(still(OPEN, 49.5, 88))).not.toEqual(
      learnedFrom(still(OPEN, 49.5, 90))
    )
  })
})

describe("combining both odds", () => {
  const window = { openTs: OPEN, closeTs: CLOSE }
  const trust = [0.1, 0.2, 0.3, 0.4, -0.5].map((share) => ({
    share,
    error: 0.05,
  }))
  const at = (minutes: number, model = 0.8, market = 0.6) =>
    combine(trust, window, OPEN + minutes * MINUTE, model, market)

  it("goes the trusted share of the way, in log-odds", () => {
    const { odds, share } = at(5)
    expect(share).toBe(0.2)
    expect(logit(odds)).toBeCloseTo(0.8 * logit(0.6) + 0.2 * logit(0.8), 12)
    // Odds that misled so far count the other way.
    expect(at(12).odds).toBeLessThan(0.6)
  })

  it("uses the share of that part of the window", () => {
    const shares = Array.from({ length: 31 }, (_, i) => at(i / 2).share)
    expect(shares).toEqual(
      [
        [0],
        Array.from({ length: 6 }, () => 0.1),
        Array.from({ length: 6 }, () => 0.2),
        Array.from({ length: 6 }, () => 0.3),
        Array.from({ length: 4 }, () => 0.4),
        Array.from({ length: 4 }, () => -0.5),
        Array.from({ length: 4 }, () => 0),
      ].flat()
    )
  })

  it("says how far off that may be", () => {
    for (const minutes of [2, 5, 12]) {
      const change = (step: number): number =>
        combine(
          trust.map(({ share }) => ({ share: share + step, error: 0 })),
          window,
          OPEN + minutes * MINUTE,
          0.8,
          0.6
        ).odds
      const slope = (change(1e-4) - change(-1e-4)) / 2e-4
      expect(at(minutes).error).toBeCloseTo(0.05 * Math.abs(slope), 6)
    }
    expect(at(5, 0.6).error).toBe(0)
  })

  it("leaves Kalshi's price alone where nothing was learned", () => {
    const none = { odds: 0.61, share: 0, error: 0 }
    expect(at(0.2, 0.9, 0.61)).toEqual(none)
    expect(at(14, 0.9, 0.61)).toEqual(none)
    expect(at(16, 0.9, 0.61)).toEqual(none)
    expect(combine([], window, OPEN + 5 * MINUTE, 0.9, 0.61)).toEqual(none)
    expect(at(5, 0.9, 0.019).odds).toBe(0.019)
    expect(at(5, 0.1, 0.981).odds).toBe(0.981)
    expect(at(5, 0.1, 0.02).odds).toBeGreaterThan(0.02)
  })

  it("believes no more than the largest gap it learned from", () => {
    expect(at(5, 1, 0.5).odds).toBeCloseTo(sigmoid(0.2 * 2), 12)
    expect(at(5, 0, 0.5).odds).toBeCloseTo(sigmoid(-0.2 * 2), 12)
  })
})
