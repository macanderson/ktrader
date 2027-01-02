import { madeUpSignDays } from "@ktrader/core/testing/sign-days"
import {
  addSignDay,
  daySignRunLength,
  startDaySign,
} from "@ktrader/core/watch/day-sign"
import type { DaySignRule } from "@ktrader/core/watch/day-sign"
import {
  FALSE_ALARM_CHOICES,
  FALSE_ALARMS_KEY,
  watchChoiceOf,
} from "@ktrader/core/watch/false-alarms"
import { gapSignRuleProblem } from "@ktrader/core/watch/gap-sign"
import { memoryStore } from "@ktrader/db"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { LEAN_COUNTED_YEARS, leanFactorOf } from "./gap-sign-lean"
import { gapSignStanding } from "./gap-sign-standing"
import {
  ALARMS_KEPT,
  GAP_SIGNS,
  gapSignUnreadDays,
  gapSignsDocument,
  gapSignsOf,
  LINES_KEPT,
  readGapSigns,
  startSavedGapSign,
  takeGapDay,
  watchWaitsUntil,
} from "./gap-signs"
import { dayOfMarkets } from "./jobs/testing/scores"
import * as scores from "./jobs/testing/scores"
import {
  BEGIN,
  DAY,
  dayOf,
  MINUTE,
  placeAt,
  planOf,
  signAfter,
  steady,
  still,
} from "./testing/gap-days"
import { windowAt } from "./testing/fake-past"
import { watchYears } from "./watch-state"

describe("GAP_SIGNS", () => {
  it("has a sign for the 15-minute series of four coins, Bitcoin's first", () => {
    expect(GAP_SIGNS.map(({ dataset, coin }) => [dataset, coin])).toEqual([
      ["btc-15m", "BTC"],
      ["eth-15m", "ETH"],
      ["sol-15m", "SOL"],
      ["xrp-15m", "XRP"],
    ])
  })

  it("sets every sign as it was written down before its first real day", () => {
    // A change here is another sign: it needs a name of its own and a test of its own.
    for (const { rule } of GAP_SIGNS) {
      expect(gapSignRuleProblem(rule)).toBeNull()
      expect(rule.leastGaps).toBe(20)
      expect({ ...rule.sign, seed: 0, leanFactor: 1 }).toEqual({
        windowDays: 56,
        gapDays: 0,
        leastSame: 10,
        fillDays: 56,
        step: 0.001,
        side: "down",
        // Half of one false alarm a year over four signs, until the owner chooses another number.
        runLength: daySignRunLength(8, 1),
        leanFactor: 1,
        seed: 0,
      })
    }
    expect(GAP_SIGNS.map(({ rule }) => rule.sign.leanFactor)).toEqual([
      16, 1, 1, 2,
    ])
    expect(GAP_SIGNS.map(({ rule }) => rule.sign.seed)).toEqual([1, 2, 3, 4])
  })

  it("has not begun Bitcoin's, and begins the others on 30 December 2026", () => {
    const [bitcoin, ...others] = GAP_SIGNS
    expect(bitcoin?.rule.firstPlace).toBeNull()
    expect(others.map(({ rule }) => (rule.firstPlace ?? 0) * DAY)).toEqual([
      Date.UTC(2026, 11, 30),
      Date.UTC(2026, 11, 30),
      Date.UTC(2026, 11, 30),
    ])
  })

  it("waits with Bitcoin's 15-minute series, with no day for the end yet, and with no other series", () => {
    expect(
      watchWaitsUntil(BITCOIN_15M.series),
      "The wait ends only when the test of the strategy has run (WATCH_WAITS in gap-signs.ts). Then bring up to it: this test, the one above, and section 2 of docs/shepherd.md, which says that Bitcoin's sign has no first day."
    ).toBeNull()
    for (const { series } of UPDOWN_SERIES)
      if (series !== BITCOIN_15M.series)
        expect(watchWaitsUntil(series), series).toBe(0)
    // A series that nobody keeps, and a name that every object has.
    for (const series of ["no-such-series", "constructor", "__proto__"])
      expect(watchWaitsUntil(series), series).toBe(0)
  })

  it("never ends the wait with Bitcoin's series before the day after its test is due", () => {
    // The test of the strategy on Bitcoin's 15-minute weeks from 6 December 2026 is due
    // on 17 January 2027 (jobs/seal.ts). Whatever is written at WATCH_WAITS: no day
    // before the one after it, and never a row taken out, which reads as 0.
    const until = watchWaitsUntil(BITCOIN_15M.series)
    const problem =
      "WATCH_WAITS in gap-signs.ts may hold for Bitcoin's 15-minute series only null, or the midnight UTC after its test has run, in epoch milliseconds: 18 January 2027 at the earliest. The watch reads the weeks of that test as soon as a day stands there."
    expect(
      until === null || (until >= Date.UTC(2027, 0, 18) && until % DAY === 0),
      problem
    ).toBe(true)
  })

  it("is what gapSignsOf makes of the waits as they stand", () => {
    expect(GAP_SIGNS).toEqual(gapSignsOf())
    expect(GAP_SIGNS).toEqual(gapSignsOf(watchWaitsUntil))
  })
})

describe("gapSignsOf", () => {
  const BITCOIN = BITCOIN_15M.series
  const FIRST_DAY = Date.UTC(2026, 11, 30)
  const firstDays = (waitsUntil: (series: string) => number | null) =>
    gapSignsOf(waitsUntil).map(({ coin, rule }) => [
      coin,
      rule.firstPlace === null ? null : rule.firstPlace * DAY,
    ])

  it("begins a sign on the day on which the watch stops waiting with its series", () => {
    const until = Date.UTC(2027, 0, 20)
    expect(firstDays((series) => (series === BITCOIN ? until : 0))).toEqual([
      ["BTC", until],
      ["ETH", FIRST_DAY],
      ["SOL", FIRST_DAY],
      ["XRP", FIRST_DAY],
    ])
  })

  it("has not begun the sign of a series while its wait has no end", () => {
    expect(firstDays(() => null)).toEqual([
      ["BTC", null],
      ["ETH", null],
      ["SOL", null],
      ["XRP", null],
    ])
  })

  it("begins no sign before the first day of the signs, whenever a wait ended", () => {
    for (const until of [0, FIRST_DAY - DAY, FIRST_DAY])
      expect(firstDays(() => until)[0], until.toString()).toEqual([
        "BTC",
        FIRST_DAY,
      ])
  })

  it("begins on the first whole day after a wait that ends inside a day", () => {
    const noon = Date.UTC(2027, 0, 20, 12)
    expect(firstDays(() => noon)[0]).toEqual(["BTC", Date.UTC(2027, 0, 21)])
    expect(firstDays(() => noon + 12 * 3_600_000)[0]).toEqual([
      "BTC",
      Date.UTC(2027, 0, 21),
    ])
  })

  it("sets a sign the same, whenever it begins", () => {
    const later = gapSignsOf(() => Date.UTC(2027, 0, 20))
    expect(
      later.map(({ dataset, coin, rule }) => ({
        dataset,
        coin,
        rule: { ...rule, firstPlace: 0 },
      }))
    ).toEqual(
      GAP_SIGNS.map(({ dataset, coin, rule }) => ({
        dataset,
        coin,
        rule: { ...rule, firstPlace: 0 },
      }))
    )
  })
})

describe("the lean factor of a gap sign", () => {
  it("takes the next higher column between two run lengths, and the highest row for a coin that nobody measured", () => {
    const at = (coin: string) =>
      [0.5, 1, 1.5, 8, 9, 16, 60].map((years) => leanFactorOf(coin, years))
    expect(at("BTC")).toEqual([2, 2, 4, 16, 32, 64, 64])
    expect(at("XRP")).toEqual([1, 1, 1, 2, 2, 4, 4])
    expect(at("ETH")).toEqual([1, 1, 1, 1, 1, 1, 1])
    expect(at("SOL")).toEqual(at("ETH"))
    for (const coin of ["DOGE", "constructor"])
      expect(at(coin)).toEqual(at("BTC"))
  })

  it("was counted for every number of false alarms that the owner can choose", () => {
    for (const choice of FALSE_ALARM_CHOICES) {
      const goesBy = watchChoiceOf({ [FALSE_ALARMS_KEY]: choice })
      expect(
        watchYears({ ...goesBy, resultDetectors: 0 }, "gaps"),
        "Count the factors again for the longer run length (gap-sign-lean.ts)."
      ).toBeLessThanOrEqual(LEAN_COUNTED_YEARS)
    }
  })

  it("moves the line of the alarm and of the doubt, wherever a sign is taken or told", () => {
    const days = [
      ...steady(6),
      ...Array.from({ length: 6 }, (_, at) => dayOf(6 + at, 52)),
    ]
    const told = (sign: { runLength: number; leanFactor?: number }) => {
      const plan = planOf("eth-15m", 0, sign)
      const saved = signAfter(plan, days)
      const { falseAlarmOnceInDays, ...rest } = gapSignStanding(plan, saved, 99)
      return { saved, falseAlarmOnceInDays, rest }
    }
    const plain = told({ runLength: 400 })
    const split = told({ runLength: 40, leanFactor: 10 })
    expect(split.saved).toEqual(plain.saved)
    expect(split.rest).toEqual(plain.rest)
    // The promise is the run length, whatever the factor.
    expect(split.falseAlarmOnceInDays).toBe(40)
    expect(plain.saved.doubts?.length).toBeGreaterThan(0)
    expect(plain.rest.inDoubt).toBe(true)
    expect(told({ runLength: 40 }).saved.alarms.length).toBeGreaterThan(
      plain.saved.alarms.length
    )
  })
})

describe("what the Bot page says of a gap that halves at once", () => {
  // `WatchDetails` in apps/web/components/bot/watch.tsx says these things without a number. Made-up
  // days that stand for no market: the days of a real series lean on each other and ring less.
  const SERIES = 30
  const FROM = 300

  /** In how many series the sign rang within so many days of the fall. */
  function rangWithin(rule: DaySignRule, days: number): number {
    let count = 0
    for (let seed = 1; seed <= SERIES; seed++) {
      let sign = startDaySign()
      for (const day of madeUpSignDays(seed, FROM + days, (at) =>
        at >= FROM ? 0.5 : 1
      )) {
        const step = addSignDay({ ...rule, seed }, sign, day)
        sign = step.sign
        if (step.alarm && day.place > FROM) {
          count++
          break
        }
      }
    }
    return count
  }
  /** By coin, the signs as the owner's choice sets them. */
  const signsAt = (choice: string) => {
    const goesBy = watchChoiceOf({ [FALSE_ALARMS_KEY]: choice })
    const years = watchYears({ ...goesBy, resultDetectors: 0 }, "gaps")
    return gapSignsOf(() => 0, years).map(({ coin, rule }) => ({
      coin,
      rule: rule.sign,
    }))
  }

  it("cannot name three weeks: at the usual choice no sign keeps them, Bitcoin's least", () => {
    const soon = GAP_SIGNS.map(({ rule }) => rangWithin(rule.sign, 21))
    // 28 of 30 is what day-sign.test.ts asks of a run length of one year.
    for (const count of soon) expect(count).toBeLessThan(28)
    const [bitcoin = SERIES, ...others] = soon
    expect(bitcoin).toBeLessThan(Math.min(...others))
  })

  it("misses more with fewer false alarms, and Bitcoin's sign misses the most", () => {
    // From the fewest false alarms to the most.
    const byChoice = FALSE_ALARM_CHOICES.map((choice) =>
      signsAt(choice).map(({ rule }) => rangWithin(rule, 90))
    )
    for (const [bitcoin = SERIES, ...others] of byChoice)
      expect(bitcoin).toBeLessThanOrEqual(Math.min(...others))
    for (const at of signsAt("yearly").keys()) {
      const counts = byChoice.map((signs) => signs[at] ?? 0)
      expect(counts).toEqual(counts.toSorted((a, b) => a - b))
      expect(counts[0]).toBeLessThan(counts.at(-1) ?? 0)
    }
    const usual = byChoice[FALSE_ALARM_CHOICES.indexOf("yearly")] ?? []
    expect(usual[0]).toBeLessThan(Math.min(...usual.slice(1)))
  })
})

describe("takeGapDay", () => {
  const plan = planOf("eth-15m")

  it("writes down what the day measured and what the sign made of it", () => {
    const after = takeGapDay(
      plan,
      startSavedGapSign(),
      placeAt(0),
      dayOf(0, 70)
    )
    expect(after?.lines).toHaveLength(1)
    expect(after?.lines[0]).toMatchObject({
      place: placeAt(0),
      markets: 2,
      gaps: 26,
      move: 0.0015,
      kind: null,
      outcome: "filling",
      high: null,
      level: 0,
      share: 0,
      alarm: false,
    })
    expect(after?.lines[0]?.spread).toBeGreaterThan(0.4)
    expect(after?.state.lastPlace).toBe(placeAt(0))
    expect(after?.alarms).toEqual([])
  })

  it("says what kind of day it was once the kinds are fixed", () => {
    const quiet = { expectedMove: 0.001 }
    const wild = { expectedMove: 0.003 }
    const after = signAfter(plan, [
      dayOf(0, 70, quiet),
      dayOf(1, 70),
      dayOf(2, 70, wild),
      dayOf(3, 71, quiet),
      dayOf(4, 71, wild),
    ])
    expect(after.state.cuts).toEqual([0.0015, 0.003])
    expect(after.lines.map(({ kind, outcome }) => [kind, outcome])).toEqual([
      [null, "filling"],
      [null, "filling"],
      [null, "filling"],
      ["quiet", "counted"],
      ["wild", "counted"],
    ])
    expect(after.lines[3]?.high).toBeTypeOf("number")
  })

  it("reads a day as the history job saves it: every market that closes after its midnight and by the next", () => {
    // 96 windows of 15 minutes, the last of which closes at the next midnight.
    const markets = dayOfMarkets(0)
    const place = scores.BEGIN / DAY
    const after = takeGapDay(plan, startSavedGapSign(), place, markets)
    expect(after?.lines[0]).toMatchObject({ place, markets: 96, gaps: 96 * 13 })
  })

  it("leaves out a market that opened on another day", () => {
    const yesterday = still(BEGIN - 15 * MINUTE, 90)
    const tomorrow = still(BEGIN + DAY, 90)
    const alone = takeGapDay(
      plan,
      startSavedGapSign(),
      placeAt(0),
      dayOf(0, 70)
    )
    expect(
      takeGapDay(plan, startSavedGapSign(), placeAt(0), [
        yesterday,
        ...dayOf(0, 70),
        tomorrow,
      ])
    ).toEqual(alone)
  })

  it("reads the odds of the coin's fixed numbers, whatever the nightly numbers said", () => {
    const closes = [1, 2].map((at) => BEGIN + at * 15 * MINUTE)
    const plain = closes.map((ts) => windowAt(ts, ts === closes[0] ? 0.5 : 0.7))
    const withNightly = closes.map((ts) =>
      windowAt(ts, ts === closes[0] ? 0.5 : 0.7, 0.95)
    )
    const read = (markets: typeof plain) =>
      takeGapDay(plan, startSavedGapSign(), placeAt(0), markets)
    expect(read(plain)?.lines[0]?.gaps).toBe(26)
    expect(read(withNightly)).toEqual(read(plain))
  })

  it("takes a day without a market as a day that measured nothing", () => {
    const after = takeGapDay(plan, startSavedGapSign(), placeAt(0), [])
    expect(after?.lines[0]).toMatchObject({
      markets: 0,
      gaps: 0,
      spread: null,
      move: null,
      outcome: "filling",
    })
    expect(after?.state.fill).toEqual([])
    expect(after?.state.lastPlace).toBe(placeAt(0))
  })

  it("takes no day twice, and none before its last one", () => {
    const once = signAfter(plan, steady(3))
    expect(takeGapDay(plan, once, placeAt(2), dayOf(2, 90))).toBeNull()
    expect(takeGapDay(plan, once, placeAt(1), dayOf(1, 90))).toBeNull()
    expect(takeGapDay(plan, once, placeAt(3), dayOf(3, 72))).not.toBeNull()
  })

  it("takes no day for a sign that has not begun, or with a rule that cannot be used", () => {
    const fresh = startSavedGapSign()
    expect(
      takeGapDay(planOf("btc-15m", null), fresh, placeAt(0), dayOf(0, 70))
    ).toBeNull()
    expect(
      takeGapDay(
        planOf("eth-15m", 0, { fillDays: 2 }),
        fresh,
        placeAt(0),
        dayOf(0, 70)
      )
    ).toBeNull()
    // A time in place of a day.
    expect(takeGapDay(plan, fresh, BEGIN, dayOf(0, 70))).toBeNull()
    expect(fresh).toEqual(startSavedGapSign())
  })

  it("keeps the newest days for the page, and the sign itself whole", () => {
    const days = steady(LINES_KEPT + 15)
    const after = signAfter(plan, days)
    expect(after.lines).toHaveLength(LINES_KEPT)
    expect(after.lines[0]?.place).toBe(placeAt(15))
    expect(after.lines.at(-1)?.place).toBe(placeAt(LINES_KEPT + 14))
    expect(after.state.sign.readings).toBe(LINES_KEPT + 15)
  })

  it("writes down the days on which it rang, the newest of them", () => {
    // A sign that rings as soon as it has any evidence against it, on days that spread less and less.
    const jumpy = planOf("eth-15m", 0, { runLength: 1.01, windowDays: 3 })
    const days = Array.from({ length: ALARMS_KEPT + 160 }, (_, at) =>
      dayOf(at, 95 - 0.15 * at)
    )
    const after = signAfter(jumpy, days)
    const rang = after.lines.filter(({ alarm }) => alarm)
    expect(rang.length).toBeGreaterThan(10)
    expect(after.state.sign.alarms).toBeGreaterThan(ALARMS_KEPT)
    expect(after.alarms).toHaveLength(ALARMS_KEPT)
    expect(after.alarms.at(-1)).toBe(after.state.sign.lastAlarmPlace)
    expect(after.alarms.slice(-rang.length)).toEqual(
      rang.map(({ place }) => place)
    )
  })

  it("holds no number that a document cannot keep", async () => {
    // Two moves that no day can measure: their mean has no end.
    const broken = dayOf(1, 70, { expectedMove: 1.7e308 })
    const after = signAfter(plan, [dayOf(0, 70), broken, dayOf(2, 71)])
    expect(after.lines[1]).toMatchObject({ move: null, outcome: "filling" })
    // The day has no reading, so it fills nothing.
    expect(after.state.fill.map(({ place }) => place)).toEqual([
      placeAt(0),
      placeAt(2),
    ])
    const store = memoryStore()
    await gapSignsDocument.save(store, { signs: { "eth-15m": after } })
    expect((await readGapSigns(store))?.signs["eth-15m"]).toEqual(after)
  })
})

describe("gapSignUnreadDays", () => {
  const ETH = planOf("eth-15m")
  /** A day whose markets carry no odds of ours: no gap, and so no reading. */
  const unread = (day: number) => dayOf(day, 70, { odds: new Uint16Array(15) })
  const unreadAfter = (
    days: Parameters<typeof signAfter>[1],
    plan = ETH
  ): number => gapSignUnreadDays(plan, signAfter(plan, days))

  it("is 0 for a sign that has taken no day, and for one whose newest day had a reading", () => {
    expect(gapSignUnreadDays(ETH, startSavedGapSign())).toBe(0)
    // While the past fills, and once the sign scores.
    expect(unreadAfter(steady(2))).toBe(0)
    expect(unreadAfter(steady(6))).toBe(0)
    expect(unreadAfter([unread(0), [], ...steady(1, 2)])).toBe(0)
  })

  it("counts the newest days in a row without a reading while the past fills", () => {
    expect(unreadAfter([...steady(2), unread(2)])).toBe(1)
    expect(unreadAfter([...steady(2), unread(2), [], unread(4)])).toBe(3)
    // Every day so far.
    expect(unreadAfter([unread(0), unread(1), []])).toBe(3)
    // A sign that has not reached its first day keeps the days for its past.
    const later = planOf("eth-15m", 9)
    expect(unreadAfter([...steady(2), unread(2), unread(3)], later)).toBe(2)
    expect(unreadAfter([unread(0), ...steady(1, 1)], later)).toBe(0)
  })

  it("counts them once the sign scores, as the sign itself counts them refused", () => {
    const scored = signAfter(ETH, [...steady(5), unread(5), [], unread(7)])
    expect(scored.lines.map(({ outcome }) => outcome)).toEqual([
      "filling",
      "filling",
      "filling",
      "counted",
      "counted",
      "no_reading",
      "no_reading",
      "no_reading",
    ])
    expect(gapSignUnreadDays(ETH, scored)).toBe(3)
    expect(scored.state.sign.refused).toBe(3)
  })

  it("does not count a day with a reading and too few days of its kind: that passes by itself", () => {
    // Eight days of one kind are asked for, and the seven days hold fewer.
    const strict = planOf("eth-15m", 0, { leastSame: 8 })
    const fed = signAfter(strict, steady(7))
    expect(fed.lines.slice(3).map(({ outcome }) => outcome)).toEqual([
      "too_few_same",
      "too_few_same",
      "too_few_same",
      "too_few_same",
    ])
    expect(fed.state.sign.refused).toBe(4)
    expect(gapSignUnreadDays(strict, fed)).toBe(0)
  })

  it("reads a day as the sign did: fewer gaps than the rule asks for are no reading", () => {
    // One market gives 13 gaps, and the rule asks for 20.
    const thin = (day: number) => [still(BEGIN + day * DAY, 70)]
    const fed = signAfter(ETH, [...steady(2), thin(2), thin(3)])
    expect(fed.lines.map(({ gaps }) => gaps)).toEqual([26, 26, 13, 13])
    expect(gapSignUnreadDays(ETH, fed)).toBe(2)
    expect(fed.state.fill).toHaveLength(2)
  })
})

describe("watch/gap-signs.json", () => {
  const plan = planOf("eth-15m")

  it("gives back a sign as it was saved, wherever it stood", async () => {
    // While the past fills, on the first day that scores, and after it.
    for (const days of [2, 4, 30]) {
      const sign = signAfter(plan, steady(days))
      const store = memoryStore()
      await gapSignsDocument.save(store, { signs: { "eth-15m": sign } })
      const read = (await readGapSigns(store))?.signs["eth-15m"]
      expect(read).toEqual(sign)
      // And the sign goes on from it as if it had never been stored.
      const next = [placeAt(days), dayOf(days, 71)] as const
      expect(read && takeGapDay(plan, read, ...next)).toEqual(
        takeGapDay(plan, sign, ...next)
      )
    }
  })

  it("is null while there is none", async () => {
    expect(await readGapSigns(memoryStore())).toBeNull()
  })

  it("does not pass for a good one when it is damaged", async () => {
    const sign = signAfter(plan, steady(5))
    const damaged: unknown[] = [
      "not a document",
      {},
      { signs: { "eth-15m": {} } },
      { signs: { "eth-15m": { ...sign, lines: undefined } } },
      {
        signs: { "eth-15m": { ...sign, state: { ...sign.state, cuts: [1] } } },
      },
      {
        signs: {
          "eth-15m": {
            ...sign,
            lines: [{ ...sign.lines[0], outcome: "not_begun" }],
          },
        },
      },
    ]
    for (const one of damaged) {
      const store = memoryStore()
      await store.write("watch/gap-signs.json", JSON.stringify(one))
      expect(await readGapSigns(store)).toBeNull()
    }
  })

  it("refuses to save a sign that it could not read back", async () => {
    const sign = signAfter(plan, steady(5))
    const broken = { ...sign, state: { ...sign.state, lastPlace: 0.5 } }
    await expect(
      gapSignsDocument.save(memoryStore(), { signs: { "eth-15m": broken } })
    ).rejects.toThrow(/refused to save/)
  })
})
